/**
 * E6 对照脚本（无画面）：Rapier 射线车 vs 本引擎（辅助 0，纯轮胎物理），同一台车（疾风 20T）、同一块平地、同一段逐帧输入。
 *
 *   npx vite build --ssr src/lab/baseline/compare.ts --outDir .tmp/e6 && ln -sfn $PWD/node_modules .tmp/e6/node_modules
 *   node .tmp/e6/compare.js            # 跑全部，写 .tmp/e6.json，打印摘要
 *   node .tmp/e6/compare.js calibrate  # 重新校准 Rapier 的 frictionSlip（让稳态最大侧向 g 和引擎一致）
 *
 * 三个场景：
 *  A. 稳态最大侧向 g：定速（油门闭环）下方向盘从 0 缓慢打到满舵，取 1 s 平均侧向 g 的最大值。用来校准 frictionSlip。
 *  B. 开环漂移输入（同一段逐帧输入，E6 的本意）：直行 → 入弯满舵 + 拉手刹 0.35 s → 反打 -0.30 保持、油门 0.85 → 5.5 s 松手。
 *  C. 闭环漂移（同一个驾驶员算法，各自读自己车的状态）：甩尾后用反打 + 油门把侧偏角稳在目标值，驾驶参数各取最好的一组。
 */
import { CAR_SPEC_BY_ID } from '../../core/cars';
import { createEngineRunner } from './engineRunner';
import { DEFAULT_FRICTION_SLIP, createRapierCar, type RapierCarOptions } from './rapierCar';
import type { CarSnap, LabInput, LabRunner } from '../types';

const DEG = 180 / Math.PI;
const round = (v: number, d = 2): number => +v.toFixed(d);
const DT = 1 / 120;
const SPEED0 = 25; // 90 km/h
// 起点放在试验场直道中线左边 100 m：向左漂的时候左边还有 290 m 沥青，不会出界。
const START = { pos: [-100, 0, 300] as [number, number, number], yaw: 0, speed: SPEED0 };

type Driver = (t: number, s: CarSnap) => LabInput;

/* ───────────────────────────── 场景输入 ───────────────────────────── */

const KICK_T = 1.0; // 入弯时刻
const HB_LEN = 0.35; // 手刹拉多久
const RELEASE_T = 5.5; // 松手时刻
const END_T = 9.0;

const holdSpeed = (v0: number, s: CarSnap): number => Math.min(1, Math.max(0, 0.35 + (v0 - s.speed) * 0.5));
const neutral: LabInput = { steer: 0, throttle: 0, brake: 0, handbrake: 0 };

interface Kick {
  steer: number; // 入弯打多少方向盘（+ 向左）
  hb: number; // 手刹拉多久 s
}
const DEFAULT_KICK: Kick = { steer: 0.7, hb: 0.2 };

/** B：开环输入。与车无关，只是时间的函数。counter = 反打量，thr = 保持阶段的油门。 */
const openLoop =
  (kick: Kick, counter: number, thr: number): Driver =>
  (t, s) => {
    if (t < KICK_T) return { steer: 0, throttle: holdSpeed(SPEED0, s), brake: 0 };
    if (t < KICK_T + kick.hb) return { steer: kick.steer, throttle: 0.9, brake: 0, handbrake: 1 };
    if (t < RELEASE_T) return { steer: counter, throttle: thr, brake: 0 };
    return neutral;
  };

/**
 * C：闭环驾驶员。目标：向左漂，侧偏角（roadtests 的定义，左漂为负）稳在 -target。
 *  方向盘 = 前轴速度方向（让前轮顺着前轴的行进方向 = 反打）+ ks×(侧偏角误差) + kd×(侧偏角变化率)；油门随侧偏角不足/过量增减。
 *  两台车用同一份代码，只读各自 snap()，没有任何一方独有的信息。
 */
const closedLoop =
  (kick: Kick, target: number, ks: number, kd: number): Driver =>
  (t, s) => {
    if (t < KICK_T) return { steer: 0, throttle: holdSpeed(SPEED0, s), brake: 0 };
    if (t < KICK_T + kick.hb) return { steer: kick.steer, throttle: 0.9, brake: 0, handbrake: 1 };
    if (t >= RELEASE_T) return neutral;
    const vF = Math.max(Math.abs(s.speed), 3);
    const beta = s.sideslip;
    const vLat = vF * Math.tan(beta);
    const betaFront = Math.atan2(vLat + 1.3 * s.yawRate, vF); // 前轴速度相对车头的角度
    const betaDot = (s.latG * 9.81) / vF - s.yawRate; // 侧偏角变化率的近似
    const delta = betaFront + ks * (beta - -target) + kd * betaDot;
    const steer = Math.min(1, Math.max(-1, delta / 0.44));
    const thr = Math.min(1, Math.max(0.15, 0.65 + 2.0 * (target - Math.abs(beta))));
    return { steer, throttle: thr, brake: 0 };
  };

/* ───────────────────────────── 跑一个场景 ───────────────────────────── */

interface Frames {
  t: number[];
  speed: number[];
  sideslipDeg: number[];
  yawRate: number[];
  latG: number[];
  x: number[];
  z: number[];
}

const runScenario = (car: LabRunner, drv: Driver, endT = END_T): Frames => {
  car.reset(START);
  const f: Frames = { t: [], speed: [], sideslipDeg: [], yawRate: [], latG: [], x: [], z: [] };
  const s0 = car.snap();
  const x0 = s0.pos[0];
  const z0 = s0.pos[2];
  const n = Math.round(endT / DT);
  for (let k = 0; k < n; k++) {
    const s = car.snap();
    car.step(drv(k * DT, s), DT);
    const a = car.snap();
    f.t.push(+((k + 1) * DT).toFixed(4));
    f.speed.push(+a.speed.toFixed(3));
    f.sideslipDeg.push(+(a.sideslip * DEG).toFixed(3));
    f.yawRate.push(+a.yawRate.toFixed(4));
    f.latG.push(+a.latG.toFixed(4));
    f.x.push(+(a.pos[0] - x0).toFixed(3));
    f.z.push(+(a.pos[2] - z0).toFixed(3));
  }
  return f;
};

interface DriftStats {
  maxAngleDeg: number; // 松手前最大 |侧偏角|
  holdSec: number; // |侧偏角|>15° 最长的一段连续时间（只数松手之前；E6 的判据）
  holdBandSec: number; // 15°≤|侧偏角|≤60° 最长的一段连续时间（可控漂移；超过 60° 算失控打转，不算保持）
  spun: boolean; // 松手前 |侧偏角| 曾超过 70°
  speedAtRelease: number;
  speedLoss: number; // 入弯前到松手时损失的车速 m/s
  headingChangeDeg: number; // 松手前累计转过的车头角度
  recoverSec: number | null; // 松手后 |侧偏角| 回到 5° 以内所需秒数（null = 到结束都没回正）
  endSpeed: number;
  endAngleDeg: number; // 结束时的 |侧偏角|
}

const driftStats = (f: Frames): DriftStats => {
  const n = f.t.length;
  const iRel = f.t.findIndex((x) => x >= RELEASE_T);
  let best = 0;
  let run = 0;
  let bestBand = 0;
  let runBand = 0;
  let maxA = 0;
  let spun = false;
  let heading = 0;
  for (let k = 0; k < iRel; k++) {
    const a = Math.abs(f.sideslipDeg[k]);
    maxA = Math.max(maxA, a);
    if (a > 70) spun = true;
    heading += f.yawRate[k] * DT;
    run = a > 15 ? run + DT : 0;
    best = Math.max(best, run);
    runBand = a >= 15 && a <= 60 ? runBand + DT : 0;
    bestBand = Math.max(bestBand, runBand);
  }
  let rec: number | null = null;
  for (let k = iRel; k < n; k++) {
    if (Math.abs(f.sideslipDeg[k]) < 5) {
      rec = f.t[k] - RELEASE_T;
      break;
    }
  }
  const i0 = f.t.findIndex((x) => x >= KICK_T) - 1;
  return {
    maxAngleDeg: round(maxA, 1),
    holdSec: round(best),
    holdBandSec: round(bestBand),
    spun,
    speedAtRelease: round(f.speed[iRel - 1]),
    speedLoss: round(f.speed[Math.max(0, i0)] - f.speed[iRel - 1]),
    headingChangeDeg: round(heading * DEG, 0),
    recoverSec: rec === null ? null : round(rec),
    endSpeed: round(f.speed[n - 1]),
    endAngleDeg: round(Math.abs(f.sideslipDeg[n - 1]), 1),
  };
};

/* ───────────────────────────── 稳态最大侧向 g ───────────────────────────── */

/** 定速 v 下方向盘 0→满舵 12 s 线性打开（慢到近似稳态），返回 1 s 滑动平均侧向 g 的最大值和当时的方向盘。 */
const steadyLatG = (car: LabRunner, v: number): { g: number; steer: number; beta: number } => {
  car.reset({ pos: START.pos, yaw: 0, speed: v });
  const T = 12;
  const n = Math.round(T / DT);
  const win = 120;
  const buf: number[] = [];
  let sum = 0;
  let best = { g: 0, steer: 0, beta: 0 };
  for (let k = 0; k < n; k++) {
    const s = car.snap();
    const steer = Math.min(1, (k * DT) / T);
    const thr = Math.min(1, Math.max(0, 0.35 + (v - s.speed) * 0.6));
    car.step({ steer, throttle: thr, brake: 0 }, DT);
    const a = car.snap();
    buf.push(Math.abs(a.latG));
    sum += Math.abs(a.latG);
    if (buf.length > win) sum -= buf[buf.length - 1 - win];
    if (buf.length >= win && sum / win > best.g) best = { g: sum / win, steer, beta: Math.abs(a.sideslip * DEG) };
  }
  return best;
};

const SWEEP_SPEEDS = [15, 25];

const meanSteady = async (mk: () => Promise<LabRunner> | LabRunner): Promise<number> => {
  const car = await mk();
  const g = SWEEP_SPEEDS.map((v) => steadyLatG(car, v).g);
  car.dispose();
  return g.reduce((a, b) => a + b, 0) / g.length;
};

/* ───────────────────────────── 主流程 ───────────────────────────── */

const args = (globalThis as { process?: { argv: string[] } }).process?.argv.slice(2) ?? [];

const main = async (): Promise<void> => {
  const spec = CAR_SPEC_BY_ID.jifeng;
  const engineMean = await meanSteady(() => createEngineRunner());

  if (args.includes('calibrate')) {
    let lo = 0.5;
    let hi = 2.0;
    for (let it = 0; it < 14; it++) {
      const mid = (lo + hi) / 2;
      const g = await meanSteady(() => createRapierCar({ frictionSlip: mid }));
      if (g < engineMean) lo = mid;
      else hi = mid;
    }
    const best = (lo + hi) / 2;
    console.log(`引擎车稳态最大侧向 g（${SWEEP_SPEEDS.join('/')} m/s 平均）= ${engineMean.toFixed(3)}`);
    console.log(`校准结果：frictionSlip = ${best.toFixed(3)}（当前写在 rapierCar.ts 的 DEFAULT_FRICTION_SLIP = ${DEFAULT_FRICTION_SLIP}）`);
    return;
  }

  const rapierMk = (trick: number, name: string) => (): Promise<LabRunner> => createRapierCar({ name, driftTrick: trick } as RapierCarOptions);

  const out: Record<string, unknown> = {
    meta: {
      实验: 'E6 对照业界常用做法',
      车: spec.name,
      质量kg: spec.mass + spec.fuel,
      起始车速ms: SPEED0,
      步长s: DT,
      入弯时刻s: KICK_T,
      松手时刻s: RELEASE_T,
      结束s: END_T,
      rapierFrictionSlip: DEFAULT_FRICTION_SLIP,
      说明: '侧偏角用 roadtests 的定义：atan2(车头系侧向速度（向左为正）, |前向速度|)，左漂为负。曲线单位：速度 m/s，侧偏角 °，横摆角速度 rad/s，侧向 g（+ 向左）。',
    },
  };

  /* ── 社区漂移技巧的强度：在闭环网格上各取一个系数，选保持最久的，不人为压低 Rapier ── */
  const kicks: Kick[] = [
    { steer: 0.5, hb: 0.1 },
    { steer: 0.7, hb: 0.2 },
    { steer: 1, hb: 0.2 },
    { steer: 1, hb: 0.35 },
  ];
  const targets = [15, 25, 35].map((d) => d / DEG);
  const gains = [0.6, 1.2, 2.0];
  const kds = [0, 0.3];
  const better = (a: DriftStats, b: DriftStats | null): boolean => !b || a.holdBandSec > b.holdBandSec || (a.holdBandSec === b.holdBandSec && a.holdSec > b.holdSec);

  const closedGrid = async (mk: () => Promise<LabRunner> | LabRunner): Promise<{ st: DriftStats; fr: Frames; params: Record<string, number>; n: number; okCount: number }> => {
    let best: { st: DriftStats; fr: Frames; params: Record<string, number> } | null = null;
    let n = 0;
    let okCount = 0;
    for (const kick of kicks) {
      for (const tg of targets) {
        for (const ks of gains) {
          for (const kd of kds) {
            const car = await mk();
            const fr = runScenario(car, closedLoop(kick, tg, ks, kd));
            const st = driftStats(fr);
            n++;
            if (st.holdBandSec >= 1.5) okCount++;
            if (better(st, best?.st ?? null)) best = { st, fr, params: { 入弯方向盘: kick.steer, 手刹s: kick.hb, 目标deg: round(tg * DEG, 0), 增益: ks, 微分: kd } };
            car.dispose();
          }
        }
      }
    }
    return { ...best!, n, okCount };
  };

  console.log('—— 先为“社区漂移技巧”选系数（后轮摩擦乘数 0.4/0.55/0.7/0.85，取闭环网格里保持最久的一档）——');
  let trickBest = { k: 0.7, hold: -1 };
  for (const k of [0.4, 0.55, 0.7, 0.85]) {
    const g = await closedGrid(rapierMk(k, 'tmp'));
    console.log(`   系数 ${k}: 最好保持 ${g.st.holdBandSec} s（${g.okCount}/${g.n} 组合能保持 ≥1.5 s）`);
    if (g.st.holdBandSec > trickBest.hold) trickBest = { k, hold: g.st.holdBandSec };
  }
  console.log(`   选用 ${trickBest.k}\n`);
  (out.meta as Record<string, unknown>).社区技巧后轮摩擦乘数 = trickBest.k;

  const variants: { key: string; label: string; make: () => Promise<LabRunner> | LabRunner }[] = [
    { key: 'engine', label: '本引擎（辅助 0）', make: () => createEngineRunner({ name: '本引擎（辅助 0）' }) },
    { key: 'rapier', label: 'Rapier 射线车（原样）', make: rapierMk(1, 'Rapier 射线车（原样）') },
    { key: 'rapierTrick', label: 'Rapier 射线车（+社区漂移技巧）', make: rapierMk(trickBest.k, 'Rapier 射线车（+社区漂移技巧）') },
  ];

  /* A 稳态侧向 g */
  const steady: Record<string, unknown> = {};
  console.log('=== A. 稳态最大侧向 g（定速，方向盘 12 s 内从 0 到满舵，1 s 平均的最大值）===');
  for (const v of variants.slice(0, 2)) {
    const car = await v.make();
    const rows = SWEEP_SPEEDS.map((sp) => {
      const r = steadyLatG(car, sp);
      return { 车速ms: sp, 最大侧向g: round(r.g, 3), 方向盘: round(r.steer, 2), 侧偏角deg: round(r.beta, 1) };
    });
    steady[v.key] = rows;
    console.log(`${v.label.padEnd(26)} ` + rows.map((r) => `${r.车速ms} m/s: ${r.最大侧向g.toFixed(2)} g（方向盘 ${r.方向盘}，侧偏 ${r.侧偏角deg}°）`).join('  '));
    car.dispose();
  }
  out.steady = steady;

  /* B 开环：先在网格里挑出“引擎车保持最久”的一段输入，三台车都重放这一段；再各自在网格里找自己的最好输入 */
  const openGridParams: { kick: Kick; counter: number; thr: number }[] = [];
  for (const kick of kicks) for (const counter of [-0.05, -0.15, -0.25, -0.35]) for (const thr of [0.6, 0.85, 1]) openGridParams.push({ kick, counter, thr });

  const scanOpen = async (mk: () => Promise<LabRunner> | LabRunner): Promise<{ st: DriftStats; fr: Frames; p: (typeof openGridParams)[number]; okCount: number }> => {
    let best: { st: DriftStats; fr: Frames; p: (typeof openGridParams)[number] } | null = null;
    let okCount = 0;
    for (const p of openGridParams) {
      const car = await mk();
      const fr = runScenario(car, openLoop(p.kick, p.counter, p.thr));
      const st = driftStats(fr);
      if (st.holdBandSec >= 1.5) okCount++;
      if (better(st, best?.st ?? null)) best = { st, fr, p };
      car.dispose();
    }
    return { ...best!, okCount };
  };

  const engineScan = await scanOpen(variants[0].make);
  const common = engineScan.p;
  const open: Record<string, unknown> = { 选用的输入: { 入弯方向盘: common.kick.steer, 手刹s: common.kick.hb, 反打: common.counter, 油门: common.thr, 说明: '在 ' + openGridParams.length + ' 组输入里选引擎车保持漂移最久的一组，三台车重放同一段' } };
  console.log(`\n=== B. 同一段逐帧输入（开环；${openGridParams.length} 组候选里取引擎车保持最久的）：直行 1 s → 方向盘 ${common.kick.steer} + 手刹 ${common.kick.hb} s → 反打 ${common.counter}、油门 ${common.thr} → 5.5 s 松手 ===`);
  for (const v of variants) {
    const car = await v.make();
    const fr = runScenario(car, openLoop(common.kick, common.counter, common.thr));
    const st = driftStats(fr);
    const own = v.key === 'engine' ? engineScan : await scanOpen(v.make);
    open[v.key] = { 名称: v.label, 统计: st, 曲线: fr, 自己的最好输入: { 参数: { 入弯方向盘: own.p.kick.steer, 手刹s: own.p.kick.hb, 反打: own.p.counter, 油门: own.p.thr }, 统计: own.st, 曲线: own.fr, 能保持的组合数: own.okCount, 组合总数: openGridParams.length } };
    console.log(`${v.label.padEnd(26)} 最大侧偏 ${st.maxAngleDeg}°  >15° 连续 ${st.holdSec} s（15–60° 可控 ${st.holdBandSec} s）  松手时 ${st.speedAtRelease} m/s（损失 ${st.speedLoss}）  ${st.spun ? '打转 ' : ''}松手后回正 ${st.recoverSec === null ? '未回正' : st.recoverSec + ' s'}   | 各自最好输入：最大 ${own.st.maxAngleDeg}°，可控 ${own.st.holdBandSec} s，${own.okCount}/${openGridParams.length} 组能保持 ≥1.5 s`);
    car.dispose();
  }
  out.openLoop = open;

  /* C 闭环 */
  const closed: Record<string, unknown> = {};
  console.log(`\n=== C. 闭环驾驶员（同一算法；${kicks.length * targets.length * gains.length * kds.length} 组驾驶参数，各车取最好的一组）===`);
  for (const v of variants) {
    const g = await closedGrid(v.make);
    closed[v.key] = { 名称: v.label, 最佳参数: g.params, 统计: g.st, 曲线: g.fr, 能保持的组合数: g.okCount, 组合总数: g.n };
    console.log(`${v.label.padEnd(26)} 最佳 ${JSON.stringify(g.params)}：最大侧偏 ${g.st.maxAngleDeg}°  >15° 连续 ${g.st.holdSec} s（15–60° 可控 ${g.st.holdBandSec} s）  松手时 ${g.st.speedAtRelease} m/s  ${g.st.spun ? '打转 ' : ''}松手后回正 ${g.st.recoverSec === null ? '未回正' : g.st.recoverSec + ' s'}   | ${g.okCount}/${g.n} 组能保持 ≥1.5 s`);
  }
  out.closedLoop = closed;

  /* D 回放：把引擎车闭环最好那一次的逐帧输入录下来，原样回放给三台车（E6 视频用的就是这一段） */
  {
    const eg = closed.engine as { 最佳参数: Record<string, number> };
    const pp = eg.最佳参数;
    const rec: LabInput[] = [];
    const base = closedLoop({ steer: pp.入弯方向盘, hb: pp.手刹s }, pp.目标deg / DEG, pp.增益, pp.微分);
    const car0 = await variants[0].make();
    runScenario(car0, (t, sn) => {
      const i = base(t, sn);
      rec.push({ steer: i.steer, throttle: i.throttle, brake: i.brake, handbrake: i.handbrake ?? 0 });
      return i;
    });
    car0.dispose();
    const replay: Driver = (t) => rec[Math.min(rec.length - 1, Math.round(t / DT))];
    const rp: Record<string, unknown> = { 输入: rec, 说明: '引擎车被闭环驾驶员（' + JSON.stringify(pp) + '）开出来的逐帧输入，原样回放给三台车。每个元素对应一个 1/120 s 的步。' };
    console.log('\n=== D. 回放：引擎车闭环最好那一次录下的逐帧输入，原样放给三台车（这就是 E6 视频的输入）===');
    for (const v of variants) {
      const car = await v.make();
      const fr = runScenario(car, replay);
      const st = driftStats(fr);
      rp[v.key] = { 名称: v.label, 统计: st, 曲线: fr };
      console.log(`${v.label.padEnd(26)} 最大侧偏 ${st.maxAngleDeg}°  >15° 连续 ${st.holdSec} s（15–60° 可控 ${st.holdBandSec} s）  松手时 ${st.speedAtRelease} m/s（损失 ${st.speedLoss}）  车头累计转 ${st.headingChangeDeg}°  ${st.spun ? '打转 ' : ''}松手后回正 ${st.recoverSec === null ? '未回正' : st.recoverSec + ' s'}，结束时车速 ${st.endSpeed} m/s`);
      car.dispose();
    }
    // 确定性小检查：引擎车回放两次，曲线应完全相同
    const c1 = await variants[0].make();
    const f1 = runScenario(c1, replay);
    const c2 = await variants[0].make();
    const f2 = runScenario(c2, replay);
    c1.dispose();
    c2.dispose();
    const same = JSON.stringify(f1) === JSON.stringify(f2);
    console.log(`引擎车回放两次曲线完全一致：${same}`);
    rp.引擎两次回放一致 = same;
    out.回放 = rp;
  }

  /* E 直线附加量：0–100 km/h 和 100–0 km/h（只为说明“动力和刹车力对齐到什么程度”，不是 E6 的主角） */
  {
    const ex: Record<string, unknown> = {};
    console.log('\n=== E. 直线附加量（动力、刹车是否对齐）===');
    for (const v of variants.slice(0, 2)) {
      const car = await v.make();
      car.reset({ pos: [-100, 0, 300], yaw: 0, speed: 0 });
      let t100 = -1;
      for (let k = 0; k < 120 * 15 && t100 < 0; k++) {
        car.step({ steer: 0, throttle: 1, brake: 0 }, DT);
        if (car.snap().speed >= 100 / 3.6) t100 = (k + 1) * DT;
      }
      car.reset({ pos: [-100, 0, 300], yaw: 0, speed: 100 / 3.6 });
      const z0 = car.snap().pos[2];
      let dist = -1;
      let peak = 0;
      let locked = false;
      for (let k = 0; k < 120 * 10 && dist < 0; k++) {
        car.step({ steer: 0, throttle: 0, brake: 1 }, DT);
        const a = car.snap();
        peak = Math.max(peak, -a.lonG);
        if (a.wheels.some((w) => w.locked)) locked = true;
        if (a.speed < 0.3) dist = a.pos[2] - z0;
      }
      ex[v.key] = { 名称: v.label, '0-100秒': t100 < 0 ? null : round(t100), '100-0米': round(dist, 1), 刹车峰值g: round(peak), 有轮抱死: locked };
      console.log(`${v.label.padEnd(26)} 0–100 km/h ${t100 < 0 ? '未到' : round(t100) + ' s'}   100–0 km/h ${round(dist, 1)} m，峰值 ${round(peak)} g，抱死 ${locked}`);
      car.dispose();
    }
    out.直线 = ex;
  }

  /* 写文件 */
  const modName = 'node:fs';
  const fs = (await import(/* @vite-ignore */ modName)) as { mkdirSync: (p: string, o: { recursive: boolean }) => void; writeFileSync: (p: string, s: string) => void };
  fs.mkdirSync('.tmp', { recursive: true });
  fs.writeFileSync('.tmp/e6.json', JSON.stringify(out));
  console.log('\n已写入 .tmp/e6.json');
};

void main();
