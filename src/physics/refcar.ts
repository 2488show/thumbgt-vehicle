/**
 * 实验 E8：参考真车（丰田 GR86）对照测量，无画面。
 *   npx vite build --ssr src/physics/refcar.ts --outDir .tmp/refcar && node .tmp/refcar/refcar.js
 * 在 pedals 预设（辅助 0，纯轮胎物理，ABS 开）下测三项，和 Car and Driver 的实测对照：
 *   0–60 mph、70–0 mph 刹车距离、300 英尺直径圆的稳态最大侧向 g。
 * 不改物理代码，不把参考车放进游戏车库：只在本脚本的进程里临时登记。
 * 想看过程加参数 trace。
 */
import * as THREE from 'three';
import { GRAVITY, PHYSICS_DT } from '../core/constants';
import { CAR_SPEC_BY_ID } from '../core/cars';
import { GR86_REF } from '../core/refcars';
import { buildControlPoints } from '../core/circuits';
import { DRIVERS, DRIVER_BY_ID, TEAMS, TEAM_BY_ID } from '../core/teams';
import { TrackSpline } from '../core/track/TrackSpline';
import { clamp, clamp01, wrapAngle } from '../core/math';
import type { Assists, CarEntryConfig, CarState, DriverInput, RaceState, SessionConfig, TrackDefinition, World } from '../core/types';
import { carYaw, createDefaultInput, createEnvironment } from '../core/world';
import { VehiclePhysics } from './VehiclePhysics';
import { buildTune } from './tuning';

const args = (globalThis as { process?: { argv: string[] } }).process?.argv.slice(2) ?? [];
const trace = args.includes('trace');
const log = (s: string): void => console.log(s);

// ── 临时登记参考车：只在本进程里，把第一支车队的车型指向它。游戏的 CAR_SPECS 和车队表在别的进程里不受影响。
CAR_SPEC_BY_ID[GR86_REF.id] = GR86_REF;
TEAMS[0].carId = GR86_REF.id;

/** 和 roadtests 同一块试验场：两条 2.4 km 直道，380 m 宽的沥青，护栏在 230 m 外。 */
type RawPoint = [number, number, number, { barrierL: number; barrierR: number; width?: number }];
const padPoints = (): RawPoint[] => {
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
const PAD_DEF: TrackDefinition = {
  id: 'pad',
  name: 'Test Pad',
  grandPrixName: 'Test',
  country: 'XX',
  location: 'Nowhere',
  defaultWidth: 380,
  controlPoints: buildControlPoints(padPoints()),
  sectorEndCps: [8, 16],
  pitLane: { entryCp: 22, exitCp: 1, side: 1 },
  drsZones: [],
  corners: [{ cp: 8 }, { cp: 19 }],
  poleSide: 1,
  defaultLaps: 3,
  referenceLapTime: 100,
  environment: { theme: 'permanent', timeOfDay: 14, weather: 'dry', vibe: 'test' },
  description: 'test',
};

/**
 * 稳态圆周用的圆形跑道：中心线就是 R = 45.72 m（300 英尺直径）的圆，圆心在原点，沿 s 前进的方向是逆时针（向左转）。
 * 为什么不在直道试验场上画圆：车沿圆跑半圈就是逆着赛道方向开，引擎会当成“倒着走卡住了”把车复位。圆形跑道上永远是顺着开。
 * 路面宽 30 m，路面本身只是让车一直在“赛道上”，真正的圆由测量脚本里的转向控制器保证。
 */
const SKID_R = (300 * 0.3048) / 2;
const circlePoints = (): RawPoint[] => {
  const o = { barrierL: 40, barrierR: 40, width: 30 };
  const pts: RawPoint[] = [];
  const n = 48;
  for (let k = 0; k < n; k++) {
    const th = (2 * Math.PI * k) / n;
    pts.push([-SKID_R * Math.cos(th), 0, SKID_R * Math.sin(th), o]);
  }
  return pts;
};
const CIRCLE_DEF: TrackDefinition = {
  ...PAD_DEF,
  id: 'skid-circle',
  name: 'Skidpad 300 ft',
  defaultWidth: 30,
  controlPoints: buildControlPoints(circlePoints()),
  sectorEndCps: [16, 32],
  pitLane: { entryCp: 46, exitCp: 1, side: 1 },
  corners: [],
  referenceLapTime: 20,
};

/** 辅助 0：纯轮胎物理，ABS 开（真车刹车测试都带 ABS），自动挡位（代替车手换挡，换挡点由引擎的自动挡按扭矩曲线定）。 */
const PEDALS: Assists = { tractionControl: 'off', abs: true, autoGears: true, steeringAssist: false, brakingAssist: false, racingLine: 'off' };

interface Ses {
  world: World;
  physics: VehiclePhysics;
  cars: CarState[];
  inputs: DriverInput[];
  track: TrackSpline;
}

const session = (def: TrackDefinition = PAD_DEF): Ses => {
  const track = new TrackSpline(def);
  const config: SessionConfig = { mode: 'quick-race', sessionType: 'practice', circuitId: def.id, laps: 10, playerDriverId: DRIVERS[0].id, aiDifficulty: 0.8, aiCount: 0, weather: 'dry', timeOfDay: -1, assists: PEDALS, startingCompound: 'medium', gridOrder: 'performance', randomEvents: false };
  const team = TEAMS[0];
  const d = DRIVERS.find((x) => x.teamId === team.id)!;
  const entries: CarEntryConfig[] = [{ carId: 0, driverId: d.id, teamId: team.id, isPlayer: true, compound: 'medium', gridPosition: 1 }];
  const physics = new VehiclePhysics();
  const cars = physics.createSession({ trackDef: def, track, teams: TEAMS, drivers: DRIVERS, teamById: TEAM_BY_ID, driverById: DRIVER_BY_ID, config }, entries);
  physics.setAssists(0, PEDALS);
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

type Internals = { cars: unknown[]; placeAt: (car: unknown, s: number, lateral: number, resetLap: boolean) => void };
/** 放到赛道 at 米处；lateral ≠ 0 时再横移到中心线 lateral 米处（+ 在左），和 roadtests 的做法相同。 */
const place = (s: Ses, at: number, lateral = 0): void => {
  s.physics.resetCar(0, s.track.wrapS(at));
  if (lateral !== 0) {
    const ph = s.physics as unknown as Internals;
    ph.placeAt(ph.cars[0], s.track.wrapS(at), lateral, false);
    s.cars[0].engine.gear = 1;
  }
  for (let k = 0; k < 4; k++) s.cars[0].wheels[k].temp = 80;
};

const _t = new THREE.Vector3();
/** 沿中心线直行：瞄前方 look 米处的点。返回路轮角（rad）。 */
const aimStraight = (car: CarState, track: TrackSpline): number => {
  const v = Math.max(car.speed, 4);
  const look = 8 + 0.45 * v;
  track.trackToWorld(car.track.s + look, 0, _t);
  const err = wrapAngle(Math.atan2(_t.x - car.position.x, _t.z - car.position.z) - carYaw(car));
  return Math.atan((2 * 2.5 * Math.sin(err)) / look);
};

const MPH = 0.44704;
const FT = 0.3048;
const START = -250;

/** 起步：离合半联动把转速拉到起步转速再松开（同 roadtests 的做法），之后全油门、直行、自动换挡。 */
const accel = (): { t60: number; t100: number; v400: number; t400: number; gears: string } => {
  const spec = GR86_REF;
  const t = buildTune(spec);
  const s = session();
  const car = s.cars[0];
  const inp = s.inputs[0];
  place(s, START);
  s.physics.holdCar(0, true);
  const hold = clamp01((t.ENGINE.launchRpm - t.ENGINE.idle) / (t.ENGINE.limiter + 400 - t.ENGINE.idle));
  for (let k = 0; k < 180; k++) {
    inp.throttle = hold;
    stepAll(s);
  }
  s.physics.holdCar(0, false);
  let t60 = -1;
  let t100 = -1;
  let t400 = -1;
  let v400 = 0;
  const x0 = car.track.progress;
  let lastGear = car.engine.gear;
  const shifts: string[] = [];
  for (let k = 0; k < 120 * 40; k++) {
    inp.throttle = 1;
    inp.brake = 0;
    inp.steer = clamp(aimStraight(car, s.track) / 0.44, -1, 1);
    stepAll(s);
    const tt = (k + 1) / 120;
    if (t60 < 0 && car.speed >= 60 * MPH) t60 = tt;
    if (t100 < 0 && car.speed * 3.6 >= 100) t100 = tt;
    if (t400 < 0 && car.track.progress - x0 >= 402.3) {
      t400 = tt;
      v400 = car.speed;
    }
    if (car.engine.gear !== lastGear) {
      shifts.push(`${lastGear}→${car.engine.gear}@${(car.speed / MPH).toFixed(0)}mph`);
      lastGear = car.engine.gear;
    }
    if (trace && k % 60 === 0 && tt < 8) log(`  ${tt.toFixed(2)}s ${(car.speed / MPH).toFixed(1)}mph g${car.engine.gear} ${car.engine.rpm.toFixed(0)}rpm a${(car.localAccel.z / GRAVITY).toFixed(2)}g`);
    if (t60 >= 0 && t100 >= 0 && t400 >= 0) break;
  }
  return { t60, t100, v400, t400, gears: shifts.slice(0, 4).join(' ') };
};

/** 刹车：加速到 72 mph 以上，松油门全踩刹车（ABS 开），距离从车速掉到 70 mph 的那一刻起算到停。 */
const brake = (): { dist: number; peak: number; lock: boolean } => {
  const s = session();
  const car = s.cars[0];
  const inp = s.inputs[0];
  place(s, START);
  const from = 70 * MPH;
  for (let k = 0; k < 120 * 60 && car.speed < from + 1; k++) {
    inp.throttle = 1;
    inp.steer = clamp(aimStraight(car, s.track) / 0.44, -1, 1);
    stepAll(s);
  }
  inp.throttle = 0;
  let x0 = -1;
  let peak = 0;
  let lock = false;
  for (let k = 0; k < 120 * 20; k++) {
    inp.brake = 1;
    inp.steer = clamp(aimStraight(car, s.track) / 0.44, -1, 1);
    stepAll(s);
    if (x0 < 0 && car.speed <= from) x0 = car.track.progress;
    if (x0 >= 0) {
      peak = Math.max(peak, -car.localAccel.z / GRAVITY);
      if (car.wheels.some((w) => w.locked)) lock = true;
    }
    if (car.speed < 0.3) return { dist: car.track.progress - x0, peak, lock };
  }
  return { dist: NaN, peak, lock };
};

/**
 * 稳态圆周：固定半径 R（Car and Driver 用 300 英尺直径 → R = 45.72 m），车沿圆慢慢加速，直到半径保持不住。
 *  - 转向：纯跟踪（瞄圆上前方的点），只管把车拉在圆上，不事先知道需要多大的舵角；
 *  - 速度：目标车速每秒涨 0.15 m/s，油门 P 控制（辅助 0，TC 关）；
 *  - 取数：车离圆周不超过 ±0.5 m（约 1% 半径）的 2 秒窗口里，v²/(R·g) 的平均值，取最大的那一窗（杂志算法：由圈速折算 v²/R）；
 *    同时记 localAccel.x 的平均作交叉检查；
 *  - “保持不住”：离圆周超过 3 m 持续 1 秒，或车身侧滑角 > 35°（转向过度甩尾）。
 */
const skidpad = (R: number): { g: number; gAccel: number; v: number; end: string; beta: number } => {
  const s = session(CIRCLE_DEF);
  const car = s.cars[0];
  const inp = s.inputs[0];
  place(s, 0);
  stepAll(s);
  // 圆心在原点（见 CIRCLE_DEF）。
  const cx = 0;
  const cz = 0;
  let target = 6;
  let best = 0;
  let bestAcc = 0;
  let bestV = 0;
  let bestBeta = 0;
  let sumG = 0;
  let sumA = 0;
  let sumV = 0;
  let n = 0;
  let ok = true; // 当前窗口是否一直在圆上
  let offTime = 0;
  let end = '超时';
  for (let k = 0; k < 120 * 400; k++) {
    target += 0.15 / 120;
    // 车相对圆心的极角、半径误差
    const dx = car.position.x - cx;
    const dz = car.position.z - cz;
    const rad = Math.hypot(dx, dz);
    const ang = Math.atan2(dx, dz); // 与车辆航向同一约定：从 +z 向 +x 为正
    // 起步在极角 −90°（车在圆心的 −x 方向、朝 +z），向左转 = 极角增大
    const look = 6 + 0.3 * car.speed;
    const aheadAng = ang + look / R;
    const tx = cx + R * Math.sin(aheadAng);
    const tz = cz + R * Math.cos(aheadAng);
    const err = wrapAngle(Math.atan2(tx - car.position.x, tz - car.position.z) - carYaw(car));
    const delta = Math.atan((2 * GR86_REF.wheelbase * Math.sin(err)) / Math.hypot(tx - car.position.x, tz - car.position.z));
    inp.steer = clamp(delta / 0.44, -1, 1);
    const dv = target - car.speedAbs;
    inp.throttle = clamp01(0.2 + dv * 0.6);
    inp.brake = 0;
    stepAll(s);
    const eR = rad - R;
    if (Math.abs(eR) > 3) offTime += 1 / 120;
    else offTime = 0;
    if (offTime > 1) {
      end = '推头：半径保持不住（转向不足）';
      break;
    }
    const yaw = carYaw(car);
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const vl = car.velocity.x * fz - car.velocity.z * fx;
    const vf = car.velocity.x * fx + car.velocity.z * fz;
    const beta = Math.atan2(vl, Math.max(Math.abs(vf), 0.5));
    if (Math.abs(beta) > 0.61) {
      end = '甩尾：侧滑角超过 35°（转向过度）';
      break;
    }
    if (k > 240) {
      if (Math.abs(eR) > 0.5) ok = false;
      sumG += (car.speedAbs * car.speedAbs) / R / GRAVITY;
      sumA += Math.abs(car.localAccel.x) / GRAVITY;
      sumV += car.speedAbs;
      n++;
      if (n === 240) {
        if (ok && sumG / n > best) {
          best = sumG / n;
          bestAcc = sumA / n;
          bestV = sumV / n;
          bestBeta = beta;
        }
        if (trace) log(`  ${(sumV / n / MPH).toFixed(1)}mph v²/R ${(sumG / n).toFixed(3)}g  ay ${(sumA / n).toFixed(3)}g  R误差 ${eR.toFixed(2)} m  β ${((beta * 180) / Math.PI).toFixed(1)}° ${ok ? '' : '(偏离圆)'}`);
        sumG = 0;
        sumA = 0;
        sumV = 0;
        n = 0;
        ok = true;
      }
    }
  }
  return { g: best, gAccel: bestAcc, v: bestV, end, beta: bestBeta };
};

// ───────────────────────────── 实测值（Car and Driver，GR86 6MT）─────────────────────────────
// 来源见 docs/引擎-真车对照.md。BRZ 同一次测试数值略有差异，这里取 GR86 自己的。
const REAL = {
  t60: 5.4, // s
  brakeFt: 156, // 70–0 mph，英尺
  skidG: 0.98,
};

const spec = GR86_REF;
const tune = buildTune(spec);
log(`参考车：${spec.name}，试验质量 ${spec.mass + spec.fuel} kg，前轴配重 ${(spec.frontWeight * 100).toFixed(0)}%，轴距 ${spec.wheelbase} m，驱动 ${spec.layout}`);
log(`  总传动比（1 挡）${tune.ratios[0].toFixed(2)}，红线 ${spec.engine.limiter} rpm，辅助：pedals（TC 关、ABS 开、自动挡位）`);
log('');

const a = accel();
const b = brake();
const R = SKID_R;
const p = skidpad(R);

log('--- 原始读数 ---');
log(`加速：0–60 mph ${a.t60.toFixed(2)} s；0–100 km/h ${a.t100.toFixed(2)} s；1/4 英里 ${a.t400.toFixed(2)} s @ ${(a.v400 / MPH).toFixed(0)} mph；换挡 ${a.gears}`);
log(`刹车：70→0 mph ${b.dist.toFixed(1)} m = ${(b.dist / FT).toFixed(0)} ft，峰值减速 ${b.peak.toFixed(2)} g，抱死 ${b.lock}`);
log(`圆周：R = ${R.toFixed(2)} m，最大稳态 v²/(R·g) = ${p.g.toFixed(3)} g（车速 ${(p.v / MPH).toFixed(1)} mph = ${(p.v * 3.6).toFixed(0)} km/h；车体侧向加速度计 ${p.gAccel.toFixed(3)} g），侧滑角 ${((p.beta * 180) / Math.PI).toFixed(1)}°，结束原因：${p.end}`);
log('');

const dev = (sim: number, real: number): string => `${(((sim - real) / real) * 100).toFixed(1)}%`;
log('--- 对照表（参考真车 丰田 GR86 6MT，Car and Driver 实测 vs 本引擎 pedals 预设）---');
log('| 项目 | 实测值 | 仿真值 | 偏差% |');
log('| --- | --- | --- | --- |');
log(`| 0–60 mph | ${REAL.t60.toFixed(1)} s | ${a.t60.toFixed(2)} s | ${dev(a.t60, REAL.t60)} |`);
log(`| 70–0 mph 刹车距离 | ${REAL.brakeFt} ft（${(REAL.brakeFt * FT).toFixed(1)} m） | ${(b.dist / FT).toFixed(0)} ft（${b.dist.toFixed(1)} m） | ${dev(b.dist / FT, REAL.brakeFt)} |`);
log(`| 稳态圆周侧向 g（300 ft 直径） | ${REAL.skidG.toFixed(2)} g | ${p.g.toFixed(2)} g | ${dev(p.g, REAL.skidG)} |`);
