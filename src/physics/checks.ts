/**
 * 物理自动检查（带判据，失败则退出码非 0）。不被游戏引用。
 *   npm run check                      跑全部
 *   npm run check -- accel brake       只跑指定项（accel brake skidpad determinism stability）
 *   npm run check -- measure           只打印测量值，不判定（调判据时用）
 *
 * 与 roadtests.ts 的区别：roadtests 只打印、给人看；这里每项都有“测量值 / 判据区间 / 通过或失败”。
 * 判据的做法：先跑出当前值，再取容差（见 EXPECT 表上方注释）；容差的意义是“发现无意的物理改动”，不是“证明和真车一致”。
 * 场地与放车工具和 roadtests.ts 同一套思路，但这里自带一份，避免 import roadtests 时触发它的顶层路测。
 */
import * as THREE from 'three';
import { GRAVITY, PHYSICS_DT } from '../core/constants';
import { CAR_SPECS } from '../core/cars';
import { buildControlPoints } from '../core/circuits';
import { CONTROL_PRESETS } from '../core/controls';
import { clamp, clamp01, wrapAngle } from '../core/math';
import { DRIVERS, DRIVER_BY_ID, TEAMS, TEAM_BY_ID } from '../core/teams';
import { TrackSpline } from '../core/track/TrackSpline';
import type { Assists, CarEntryConfig, CarState, DriverInput, RaceState, SessionConfig, TrackDefinition, World } from '../core/types';
import { carYaw, createDefaultInput, createEnvironment } from '../core/world';
import { VehiclePhysics } from './VehiclePhysics';
import { buildTune } from './tuning';

const args = (globalThis as { process?: { argv: string[] } }).process?.argv.slice(2) ?? [];
const measureOnly = args.includes('measure');
const names = args.filter((a) => a !== 'measure');
const want = (name: string): boolean => names.length === 0 || names.includes(name);
const log = (s: string): void => console.log(s);

/* ───────────────────────────── 场地与工具 ───────────────────────────── */

type RawPoint = [number, number, number, { width?: number; barrierL?: number; barrierR?: number }];
const buildDef = (id: string, pts: RawPoint[], width: number): TrackDefinition => ({
  id,
  name: id,
  grandPrixName: 'Check',
  country: 'XX',
  location: 'Nowhere',
  defaultWidth: width,
  controlPoints: buildControlPoints(pts),
  sectorEndCps: [Math.floor(pts.length / 3), Math.floor((2 * pts.length) / 3)],
  pitLane: { entryCp: pts.length - 2, exitCp: 1, side: 1 },
  drsZones: [],
  corners: [{ cp: Math.floor(pts.length / 3) }],
  poleSide: 1,
  defaultLaps: 3,
  referenceLapTime: 100,
  environment: { theme: 'permanent', timeOfDay: 14, weather: 'dry', vibe: 'test' },
  description: 'check',
});

/** 直线加速/刹车场地：两条 2.4 km 直道接 200 m 半圆（与 roadtests 的 PAD_DEF 同形状）。 */
const straightPoints = (): RawPoint[] => {
  const o = { barrierL: 230, barrierR: 230 };
  const pts: RawPoint[] = [];
  for (let z = 0; z <= 2300; z += 500) pts.push([0, 0, z, o]);
  for (let k = 1; k <= 5; k++) {
    const th = (Math.PI * k) / 6;
    pts.push([200 - 200 * Math.cos(th), 0, 2400 + 200 * Math.sin(th), o]);
  }
  for (let z = 2400; z >= -300; z -= 450) pts.push([400, 0, z, o]);
  for (let k = 1; k <= 5; k++) {
    const th = Math.PI + (Math.PI * k) / 6;
    pts.push([200 - 200 * Math.cos(th), 0, -300 + 200 * Math.sin(th), o]);
  }
  pts.push([0, 0, -300, o]);
  return pts;
};
const STRAIGHT_DEF = buildDef('check-straight', straightPoints(), 380);

/** 稳态圆周场地：中心线是半径 R 的正圆（32 个控制点，Catmull-Rom 闭合曲线与正圆的偏差远小于 1 cm 量级的判据，见文档）。 */
const SKIDPAD_R = 40;
const circlePoints = (R: number): RawPoint[] => {
  const pts: RawPoint[] = [];
  const n = 32;
  // 从 (R,0,0)... 起点放在 z=0、x=0，逆时针前进（车头朝 +z），圆心在 x = R。
  for (let k = 0; k < n; k++) {
    const th = (2 * Math.PI * k) / n;
    pts.push([R - R * Math.cos(th), 0, R * Math.sin(th), { barrierL: 12, barrierR: 12, width: 24 }]);
  }
  return pts;
};
const CIRCLE_DEF = buildDef('check-skidpad', circlePoints(SKIDPAD_R), 24);

/** 纯轮胎物理的踏板预设（与 roadtests 的 PEDALS 相同：无任何辅助，只留 ABS 和自动挡）。 */
const PEDALS: Assists = { tractionControl: 'off', abs: true, autoGears: true, steeringAssist: false, brakingAssist: false, racingLine: 'off' };
/** 游戏里的两个玩家预设，原样使用。 */
const PEDALS_GAME: Assists = CONTROL_PRESETS.pedals;
const THUMB: Assists = CONTROL_PRESETS.thumb;

interface Ses {
  world: World;
  physics: VehiclePhysics;
  cars: CarState[];
  inputs: DriverInput[];
  track: TrackSpline;
}

const session = (def: TrackDefinition, specId: string, assists: Assists): Ses => {
  const track = new TrackSpline(def);
  const config: SessionConfig = { mode: 'quick-race', sessionType: 'practice', circuitId: def.id, laps: 10, playerDriverId: DRIVERS[0].id, aiDifficulty: 0.8, aiCount: 0, weather: 'dry', timeOfDay: -1, assists, startingCompound: 'medium', gridOrder: 'performance', randomEvents: false };
  const team = TEAMS.find((t) => t.carId === specId) ?? TEAMS[0];
  const d = DRIVERS.find((x) => x.teamId === team.id)!;
  const entries: CarEntryConfig[] = [{ carId: 0, driverId: d.id, teamId: team.id, isPlayer: true, compound: 'medium', gridPosition: 1 }];
  const physics = new VehiclePhysics();
  const cars = physics.createSession({ trackDef: def, track, teams: TEAMS, drivers: DRIVERS, teamById: TEAM_BY_ID, driverById: DRIVER_BY_ID, config }, entries);
  physics.setAssists(0, assists);
  const race: RaceState = { sessionType: 'practice', phase: 'racing', time: 0, lightsOn: 0, totalLaps: 10, leaderLap: 0, entries: [], entryByCar: [], splitCount: 1, results: null };
  const world: World = { mode: 'live', config, trackDef: def, track, cars, race, env: createEnvironment(14), playerCarId: 0, time: 0, realTime: 0, paused: false, racingLine: null, teams: TEAMS, drivers: DRIVERS, teamById: TEAM_BY_ID, driverById: DRIVER_BY_ID };
  return { world, physics, cars, inputs: cars.map(() => createDefaultInput()), track };
};

const stepAll = (s: Ses): void => {
  s.physics.setInput(0, s.inputs[0]);
  s.physics.step(s.world, PHYSICS_DT);
  s.inputs[0].gearUp = false;
  s.inputs[0].gearDown = false;
};

const place = (s: Ses, at: number): void => {
  s.physics.resetCar(0, s.track.wrapS(at));
  for (let k = 0; k < 4; k++) s.cars[0].wheels[k].temp = 80;
};

const _t = new THREE.Vector3();
/** 朝中心线前方 look 米处转向，返回前轮角（rad）。 */
const aimAt = (car: CarState, track: TrackSpline, look: number): number => {
  track.trackToWorld(car.track.s + look, 0, _t);
  const err = wrapAngle(Math.atan2(_t.x - car.position.x, _t.z - car.position.z) - carYaw(car));
  return Math.atan((2 * 2.5 * Math.sin(err)) / look);
};
const MAX_LOCK = 0.44;
const START = -250;

/* ───────────────────────────── 判定框架 ───────────────────────────── */

let failures = 0;
let rows = 0;
/** 一行：项目、测量值、判据区间、通过/失败。 */
const check = (item: string, value: number, lo: number, hi: number, unit: string, digits = 2): void => {
  rows++;
  const ok = Number.isFinite(value) && value >= lo && value <= hi;
  if (!ok && !measureOnly) failures++;
  const status = measureOnly ? '测量' : ok ? '通过' : '失败';
  log(`${status} | ${item} | ${value.toFixed(digits)} ${unit} | 判据 [${lo.toFixed(digits)}, ${hi.toFixed(digits)}]`);
};
const checkBool = (item: string, ok: boolean, detail: string): void => {
  rows++;
  if (!ok && !measureOnly) failures++;
  log(`${measureOnly ? '测量' : ok ? '通过' : '失败'} | ${item} | ${detail}`);
};

/**
 * 判据表：{车: [0-100 秒, 100→0 距离 m, 100→0 平均减速度 g, skidpad 最大稳态侧向 g]} 的“当前值”。
 * 判据区间 = 当前值 ±容差：0-100、刹车距离、平均减速度 ±5%；skidpad ±5%（控制器有随机无关、确定的路径，重复性很好，5% 是留给今后正常的小调参）。
 * 这些是“防回退”的判据（regression guard），不是“与真车一致”的证明；与真车对照见别的文档。
 * 值由 `npm run check -- measure` 跑出（2026-12-20，Node 22）。
 */
const EXPECT: Record<string, { t100: number; d100: number; g100: number; skid: number }> = {
  shanque: { t100: 5.983, d100: 32.64, g100: 1.201, skid: 1.022 },
  zhiyuan: { t100: 6.242, d100: 34.07, g100: 1.152, skid: 0.939 },
  jifeng: { t100: 4.892, d100: 31.75, g100: 1.231, skid: 1.036 },
  fengniao: { t100: 4.5, d100: 30.69, g100: 1.281, skid: 1.069 },
  xuexian: { t100: 3.542, d100: 31.37, g100: 1.253, skid: 1.035 },
  chisun: { t100: 3.833, d100: 29.13, g100: 1.346, skid: 1.095 },
};
const TOL = 0.05;
const band = (v: number): [number, number] => [v * (1 - TOL), v * (1 + TOL)];

/* ───────────────────────────── 1. 0–100 km/h ───────────────────────────── */

const accel0to100 = (specId: string): number => {
  const spec = CAR_SPECS.find((c) => c.id === specId)!;
  const t = buildTune(spec);
  const s = session(STRAIGHT_DEF, specId, PEDALS);
  const car = s.cars[0];
  const inp = s.inputs[0];
  place(s, START);
  s.physics.holdCar(0, true);
  // 与 roadtests 的 accel 相同的起步：先在手刹住的情况下把转速拉到起步转速，再松开。
  const hold = clamp01((t.ENGINE.launchRpm - t.ENGINE.idle) / (t.ENGINE.limiter + 400 - t.ENGINE.idle));
  for (let k = 0; k < 180; k++) {
    inp.throttle = hold;
    stepAll(s);
  }
  s.physics.holdCar(0, false);
  for (let k = 0; k < 120 * 30; k++) {
    inp.throttle = 1;
    inp.brake = 0;
    inp.steer = clamp(aimAt(car, s.track, 8 + 0.45 * Math.max(car.speed, 4)) / MAX_LOCK, -1, 1);
    stepAll(s);
    if (car.speed * 3.6 >= 100) return (k + 1) / 120;
  }
  return NaN;
};

/* ───────────────────────────── 2. 100→0 刹车 ───────────────────────────── */

const brake100to0 = (specId: string): { dist: number; time: number; avgG: number } => {
  const s = session(STRAIGHT_DEF, specId, PEDALS);
  const car = s.cars[0];
  const inp = s.inputs[0];
  place(s, START);
  let reached = false;
  for (let k = 0; k < 120 * 60; k++) {
    inp.throttle = 1;
    inp.steer = clamp(aimAt(car, s.track, 8 + 0.45 * Math.max(car.speed, 4)) / MAX_LOCK, -1, 1);
    stepAll(s);
    if (car.speed * 3.6 >= 102) {
      reached = true;
      break;
    }
  }
  if (!reached) return { dist: NaN, time: NaN, avgG: NaN };
  inp.throttle = 0;
  let x0 = -1;
  let k0 = 0;
  let v0 = 0;
  for (let k = 0; k < 120 * 20; k++) {
    inp.brake = 1;
    inp.steer = clamp(aimAt(car, s.track, 8 + 0.45 * Math.max(car.speed, 4)) / MAX_LOCK, -1, 1);
    stepAll(s);
    if (x0 < 0 && car.speed * 3.6 <= 100) {
      x0 = car.track.progress;
      k0 = k;
      v0 = car.speed;
    }
    if (x0 >= 0 && car.speed < 0.3) {
      const dist = car.track.progress - x0;
      return { dist, time: (k - k0) / 120, avgG: v0 * v0 / (2 * dist) / GRAVITY };
    }
  }
  return { dist: NaN, time: NaN, avgG: NaN };
};

/* ───────────────────────────── 3. 稳态圆周 ───────────────────────────── */

interface SkidResult {
  g: number;
  /** 同一窗口里用 v·ω（车速×横摆角速度）算出的侧向 g，作为加速度计读数的独立交叉验证。 */
  gYaw: number;
  kmh: number;
  radius: number;
  end: string;
}

/**
 * 真正的稳态圆周：车沿 R=40 m 的圆（中心线）跑，控制器朝中心线前方转向保持在圆上，目标车速从 6 m/s 起每秒加 0.25 m/s（缓慢，近似准稳态）。
 * 每满 1 s 取一个窗口：窗口内偏离中心线始终 ≤1 m，则这个窗口的平均侧向加速度算“稳定段”。
 * 一旦偏离超过 1 m（或打转），试验结束；报告最大稳定窗口的侧向 g。
 * 侧向 g 用车体系侧向加速度 |localAccel.x| / g 的 1 s 平均。
 */
const skidpad = (specId: string, assists: Assists): SkidResult => {
  const s = session(CIRCLE_DEF, specId, assists);
  const car = s.cars[0];
  const inp = s.inputs[0];
  place(s, 0);
  let target = 5;
  let best = 0;
  let bestYaw = 0;
  let accYaw = 0;
  let bestV = 0;
  let acc = 0;
  let n = 0;
  let windowMax = 0;
  let end = '超时';
  let radius = 0;
  for (let k = 0; k < 120 * 140; k++) {
    target += 0.25 / 120;
    const dv = target - car.speedAbs;
    inp.throttle = clamp01(0.2 + dv * 0.6);
    inp.brake = dv < -3 ? 0.3 : 0;
    // 前视 6 m + 0.15 v：圆弧上预瞄点在圆上，纯追踪的稳态半径等于圆半径
    inp.steer = clamp(aimAt(car, s.track, 6 + 0.15 * car.speedAbs) / MAX_LOCK, -1, 1);
    stepAll(s);
    if (k < 120 * 3) continue; // 起步 3 s 不计
    const lat = Math.abs(car.track.lateral);
    windowMax = Math.max(windowMax, lat);
    if (lat > 1) {
      end = `偏离圆 ${lat.toFixed(1)} m`;
      break;
    }
    if (!Number.isFinite(car.speed)) {
      end = '数值发散';
      break;
    }
    acc += Math.abs(car.localAccel.x);
    accYaw += car.speedAbs * Math.abs(car.angularVelocity.y);
    n++;
    if (n === 120) {
      const g = acc / n / GRAVITY;
      if (windowMax <= 1 && g > best) {
        best = g;
        bestV = car.speedAbs;
        bestYaw = accYaw / n / GRAVITY;
        const yawRate = Math.abs(car.angularVelocity.y);
        radius = yawRate > 0.01 ? car.speedAbs / yawRate : 0;
      }
      acc = 0;
      accYaw = 0;
      n = 0;
      windowMax = 0;
    }
  }
  return { g: best, gYaw: bestYaw, kmh: bestV * 3.6, radius, end };
};

/* ───────────────────────────── 4. 确定性 ───────────────────────────── */

const f64 = new Float64Array(1);
const u32 = new Uint32Array(f64.buffer);
/** FNV-1a 32 位，逐个 double 的两个 32 位半字。 */
const hashState = (car: CarState): string => {
  let h = 0x811c9dc5;
  const mix = (x: number): void => {
    f64[0] = x;
    for (let i = 0; i < 2; i++) {
      h ^= u32[i];
      h = Math.imul(h, 0x01000193) >>> 0;
    }
  };
  const p = car.position;
  const q = car.quaternion;
  const v = car.velocity;
  const w = car.angularVelocity;
  mix(p.x); mix(p.y); mix(p.z);
  mix(q.x); mix(q.y); mix(q.z); mix(q.w);
  mix(v.x); mix(v.y); mix(v.z);
  mix(w.x); mix(w.y); mix(w.z);
  for (const wh of car.wheels) mix(wh.spinRate);
  mix(car.engine.rpm);
  return h.toString(16).padStart(8, '0');
};

/** 整数线性同余伪随机，只用于构造“与状态无关”的逐帧输入，两次运行取同一个种子。 */
const makeRng = (seed: number): (() => number) => {
  let x = seed >>> 0;
  return () => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    return x / 4294967296;
  };
};

/** 逐帧输入：转向、油门、刹车每隔 0.2~1 s 换一个目标并平滑过去；与车的状态无关，只是 k 的函数。 */
const makeInputs = (frames: number, seed: number): Float32Array => {
  const rng = makeRng(seed);
  const out = new Float32Array(frames * 3);
  let st = 0;
  let th = 0;
  let br = 0;
  let tst = 0;
  let tth = 0.8;
  let tbr = 0;
  let hold = 0;
  for (let k = 0; k < frames; k++) {
    if (hold-- <= 0) {
      hold = 24 + Math.floor(rng() * 96);
      tst = (rng() * 2 - 1) * 0.9;
      const r = rng();
      tth = r < 0.55 ? 1 : r < 0.8 ? rng() * 0.6 : 0;
      tbr = r >= 0.8 && r < 0.92 ? 0.4 + rng() * 0.6 : 0;
    }
    st += (tst - st) * 0.08;
    th += (tth - th) * 0.15;
    br += (tbr - br) * 0.3;
    out[3 * k] = st;
    out[3 * k + 1] = th;
    out[3 * k + 2] = br;
  }
  return out;
};

const runHashes = (specId: string, assists: Assists, seconds: number): string[] => {
  const s = session(STRAIGHT_DEF, specId, assists);
  const inp = s.inputs[0];
  place(s, START);
  const frames = seconds * 120;
  const seq = makeInputs(frames, 12345);
  const out: string[] = [];
  for (let k = 0; k < frames; k++) {
    inp.steer = seq[3 * k];
    inp.throttle = seq[3 * k + 1];
    inp.brake = seq[3 * k + 2];
    stepAll(s);
    if ((k + 1) % 120 === 0) out.push(hashState(s.cars[0]));
  }
  return out;
};

/* ───────────────────────────── 5. 稳定性 ───────────────────────────── */

const finiteCar = (car: CarState): boolean => {
  const vals = [car.position.x, car.position.y, car.position.z, car.quaternion.x, car.quaternion.y, car.quaternion.z, car.quaternion.w, car.velocity.x, car.velocity.y, car.velocity.z, car.angularVelocity.x, car.angularVelocity.y, car.angularVelocity.z, car.engine.rpm, car.speed];
  for (const w of car.wheels) vals.push(w.spinRate, w.slip, w.load, w.suspensionTravel, w.temp);
  return vals.every(Number.isFinite);
};

const stability = (specId: string, assists: Assists, seconds: number): { ok: boolean; at: number } => {
  const s = session(STRAIGHT_DEF, specId, assists);
  const inp = s.inputs[0];
  place(s, START);
  const frames = seconds * 120;
  const seq = makeInputs(frames, 777);
  for (let k = 0; k < frames; k++) {
    inp.steer = seq[3 * k];
    inp.throttle = seq[3 * k + 1];
    inp.brake = seq[3 * k + 2];
    stepAll(s);
    if (!finiteCar(s.cars[0])) return { ok: false, at: (k + 1) / 120 };
  }
  return { ok: true, at: -1 };
};

/* ───────────────────────────── 运行 ───────────────────────────── */

const t0 = Date.now();
const lap = (label: string, since: number): number => {
  log(`  （${label} 用时 ${((Date.now() - since) / 1000).toFixed(1)} s）`);
  return Date.now();
};
let tk = t0;
const measured: Record<string, { t100?: number; d100?: number; g100?: number; skid?: number }> = {};
const rec = (id: string): { t100?: number; d100?: number; g100?: number; skid?: number } => (measured[id] ??= {});
const expectOf = (id: string): { t100: number; d100: number; g100: number; skid: number } | undefined => EXPECT[id];
const checkAgainst = (item: string, v: number, exp: number | undefined, unit: string): void => {
  if (exp === undefined) {
    checkBool(item, false, `${v.toFixed(2)} ${unit} | 判据表里没有这台车`);
  } else {
    const [lo, hi] = band(exp);
    check(item, v, lo, hi, unit);
  }
};

if (want('accel')) {
  log('=== 检查 1：0–100 km/h（沥青，pedals 无辅助，满油门，与 roadtests 相同的起步） ===');
  for (const spec of CAR_SPECS) {
    const v = accel0to100(spec.id);
    rec(spec.id).t100 = v;
    checkAgainst(`${spec.name} 0-100`, v, expectOf(spec.id)?.t100, 's');
  }
  tk = lap('0-100', tk);
}

if (want('brake')) {
  log('=== 检查 2：100→0 km/h 刹车（沥青，ABS，满刹） ===');
  for (const spec of CAR_SPECS) {
    const b = brake100to0(spec.id);
    rec(spec.id).d100 = b.dist;
    rec(spec.id).g100 = b.avgG;
    checkAgainst(`${spec.name} 100→0 距离`, b.dist, expectOf(spec.id)?.d100, 'm');
    checkAgainst(`${spec.name} 100→0 平均减速度`, b.avgG, expectOf(spec.id)?.g100, 'g');
  }
  tk = lap('刹车', tk);
}

if (want('skidpad')) {
  log(`=== 检查 3：稳态圆周 skidpad（R=${SKIDPAD_R} m 圆，pedals 无辅助，目标速度每秒 +0.25 m/s，偏离圆心线 >1 m 即结束） ===`);
  for (const spec of CAR_SPECS) {
    const r = skidpad(spec.id, PEDALS);
    rec(spec.id).skid = r.g;
    log(`    ${spec.name}: 最大稳定窗口 ${r.g.toFixed(3)} g @ ${r.kmh.toFixed(1)} km/h，实际半径 ${r.radius.toFixed(1)} m，结束原因：${r.end}`);
    checkAgainst(`${spec.name} skidpad 稳态侧向`, r.g, expectOf(spec.id)?.skid, 'g');
    // 交叉验证：车体侧向加速度读数与 v·ω（车速×横摆角速度）在 7% 内一致，说明测的确实是稳态圆周而不是瞬态/滑移的假象
    check(`${spec.name} skidpad 交叉验证 (v·ω)/加速度计`, r.gYaw / Math.max(r.g, 1e-9), 0.93, 1.07, '比值', 3);
  }
  tk = lap('skidpad', tk);
}

if (want('determinism')) {
  log('=== 检查 4：确定性（同车同输入跑 60 s 两次，每秒对完整状态做哈希；同一 JS 引擎同一版本内） ===');
  const modes: [string, Assists][] = [['pedals', PEDALS_GAME], ['thumb', THUMB]];
  for (const spec of CAR_SPECS) {
    for (const [label, assists] of modes) {
      const a = runHashes(spec.id, assists, 60);
      const b = runHashes(spec.id, assists, 60);
      let bad = -1;
      for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) {
          bad = i + 1;
          break;
        }
      }
      checkBool(`${spec.name} ${label} 确定性`, bad < 0 && a.length === 60, bad < 0 ? `60 个哈希全部一致（末帧 ${a[a.length - 1]}）` : `第 ${bad} 秒起不一致`);
    }
  }
  tk = lap('确定性', tk);
}

if (want('stability')) {
  log('=== 检查 5：稳定性（所有车、pedals 与 thumb 预设，随机逐帧输入 40 s，状态无 NaN/Infinity） ===');
  const modes: [string, Assists][] = [['pedals', PEDALS_GAME], ['thumb', THUMB]];
  for (const spec of CAR_SPECS) {
    for (const [label, assists] of modes) {
      const r = stability(spec.id, assists, 40);
      checkBool(`${spec.name} ${label} 稳定`, r.ok, r.ok ? '40 s 内全部有限' : `第 ${r.at.toFixed(2)} s 出现 NaN/Infinity`);
    }
  }
  tk = lap('稳定性', tk);
}

if (measureOnly) {
  log('=== 判据表草稿（粘贴进 EXPECT） ===');
  for (const [id, m] of Object.entries(measured)) {
    log(`  ${id}: { t100: ${m.t100?.toFixed(3)}, d100: ${m.d100?.toFixed(2)}, g100: ${m.g100?.toFixed(3)}, skid: ${m.skid?.toFixed(3)} },`);
  }
}
log(`=== 汇总：${rows} 项，失败 ${failures} 项，总用时 ${((Date.now() - t0) / 1000).toFixed(1)} s ===`);
(globalThis as { process?: { exit: (c: number) => void } }).process?.exit(failures > 0 ? 1 : 0);
