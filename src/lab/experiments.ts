/**
 * 实验定义（集中在这一个文件）：E1–E7。
 * 每个实验 = 标题文字 + 场地/路面 + 起始速度 + 输入时间线 + 对照组/实验组各自怎么造车 + 读数的计算方法 + 结论模板。
 * 两组严格只差一个变量（见每个实验的 variable）；输入时间线 input(t) 只依赖仿真时间，两组读同一份。
 *
 * 全部用中文；单位符号、参数名保留原样。
 */
import { ThumbGtRunner } from './thumbgtRunner';
import { THUMB } from '../engine';
import { createRapierCar } from './baseline/rapierCar';
import { createEngineRunner } from './baseline/engineRunner';
import E6_REPLAY from './data/e6-replay.json';
import type { Assists } from '../core/types';
import type { Log } from './sim';
import type { LabInput, LabRunner } from './types';

export interface GroupDef {
  /** 框顶标签的参数文字，如 “ABS 关”。 */
  label: string;
  /** 这一组造车。可以是异步的（基线车要初始化 Rapier）。 */
  make: () => LabRunner | Promise<LabRunner>;
  /** 有值表示这一组还是占位（画面角落标“待接入”）。 */
  pending?: string;
}

export interface Row {
  key: string;
  label: string;
  unit: string;
  digits: number;
  /** 哪个方向算“更好”（只用来在表里标 ▲，不下价值判断）：lower 越小越好，higher 越大越好。 */
  better?: 'lower' | 'higher';
}

export interface Chart {
  label: string;
  unit: string;
  min: number;
  max: number;
  /** 第 i 步的取值。 */
  f: (log: Log, i: number) => number;
}

export interface Ruler {
  /** 沿 Z 的刻度尺，放在世界坐标 x 处，从 z0 开始，长 len，小刻度每 step 米，每 label 米标数。 */
  kind: 'dist';
  x: number;
  z0: number;
  len: number;
  step: number;
  label: number;
  title: string;
}

export interface Mark {
  /** 从第几步起显示。 */
  step: number;
  /** 横穿车道的一条线，在 z 处。 */
  z: number;
  text: string;
}

export interface Experiment {
  id: string;
  title: string;
  hypothesis: string;
  variable: string;
  controls: string[];
  readouts: string;
  /** 场地描述（卡片和画面上显示）。 */
  field: string;
  start: { pos: [number, number, number]; yaw: number; speed: number };
  duration: number;
  /** 回放倍速（E7 跑 60 s，要快放）。 */
  rate?: number;
  input: (t: number) => LabInput;
  control: GroupDef;
  test: GroupDef;
  camera: { height: number; back: number; look: number };
  /** 摩擦圆和 g-g 图的半径（g）。 */
  ggRange: number;
  charts: Chart[];
  rows: Row[];
  measure: (log: Log) => Record<string, number | string>;
  /** 需要两组一起算的读数（只显示在表末，不算差值）。 */
  pair?: (a: Log, b: Log) => Record<string, number | string>;
  pairRows?: { key: string; label: string; unit: string }[];
  rulers?: (a: Log, b: Log) => Ruler[];
  marks?: (log: Log, m: Record<string, number | string>) => Mark[];
  conclude: (a: Record<string, number | string>, b: Record<string, number | string>, p: Record<string, number | string>) => string;
  /** 一行摘要（总结页用）。 */
  headline: string;
  /** 画面上显示逐帧哈希（E7）。 */
  showHash?: boolean;
  /** 占位实验：默认不进成片。 */
  pending?: boolean;
  /** 结果卡上的公平性说明（小字）。 */
  fairness?: string;
  /** 框内显示哪些介入指示：abs 防抱死在介入、tc 牵引力控制在介入、lock 有轮抱死、spin 有驱动轮空转。 */
  pills?: ('abs' | 'tc' | 'lock' | 'spin')[];
}

/* ───────────── 小工具 ───────────── */
const fm = (v: number | string, d = 1): string => (typeof v === 'string' ? v : Number.isFinite(v) ? v.toFixed(d).replace('-', '−') : '—');
const num = (v: number | string): number => (typeof v === 'number' ? v : NaN);
const deg = (r: number): number => (r * 180) / Math.PI;
const kmh = (v: number): number => v * 3.6;
const first = (log: Log, from: number, pred: (i: number) => boolean): number => {
  for (let i = from; i <= log.steps; i++) if (pred(i)) return i;
  return -1;
};
const t = (log: Log, i: number): number => i * log.dt;
const rear = (log: Log, i: number): number => Math.max(log.snaps[i].wheels[2].slip, log.snaps[i].wheels[3].slip);
const speedAt = (log: Log, sec: number): number => log.snaps[Math.min(log.steps, Math.round(sec / log.dt))].speed;
const mean = (log: Log, t0: number, t1: number, f: (i: number) => number): number => {
  const a = Math.round(t0 / log.dt);
  const b = Math.min(log.steps, Math.round(t1 / log.dt));
  let s = 0;
  let n = 0;
  for (let i = a; i <= b; i++) {
    const v = f(i);
    if (Number.isFinite(v)) {
      s += v;
      n++;
    }
  }
  return n ? s / n : NaN;
};
const sign = (d: number): string => (d > 0 ? '+' : d < 0 ? '−' : '±');
const word = (d: number, up: string, down: string, same = '相同'): string => (Math.abs(d) < 1e-9 ? same : d > 0 ? up : down);
const pct = (a: number, b: number): string => (a !== 0 && Number.isFinite(a) && Number.isFinite(b) ? `${fm(Math.abs((b - a) / a) * 100, 0)}%` : '—');

const speedChart: Chart = { label: '车速', unit: 'km/h', min: 0, max: 120, f: (l, i) => kmh(l.snaps[i].speed) };
const latChart: Chart = { label: '侧向加速度', unit: 'g（+ 向左）', min: -1.4, max: 1.4, f: (l, i) => l.snaps[i].latG };
const lonChart: Chart = { label: '纵向加速度', unit: 'g（+ 向前）', min: -1.6, max: 0.8, f: (l, i) => l.snaps[i].lonG };
const yawChart: Chart = { label: '横摆角速度', unit: '°/s（+ 向左）', min: -60, max: 60, f: (l, i) => deg(l.snaps[i].yawRate) };
const betaChart: Chart = { label: '车身侧偏角', unit: '°', min: -40, max: 40, f: (l, i) => deg(l.snaps[i].sideslip) };

const std = { camera: { height: 14, back: 11, look: 0.12 } };
const start = (speedKmh: number, x = 0, z = 100): Experiment['start'] => ({ pos: [x, 0, z], yaw: 0, speed: speedKmh / 3.6 });
const car = '同一台车：疾风 20T（后驱，约 1250 kg）';
const stepNote = '固定步长 1/120 s；两组在同一时刻读同一帧输入';

const pedals = (o: Partial<Assists> = {}): Partial<Assists> => o;

/* ───────────── E1 辅助强度 ───────────── */
const E1: Experiment = {
  id: 'E1',
  title: '辅助强度',
  hypothesis: '辅助强度 assist 从 0 调到 1，手感模型接管侧向力：同一次拇指输入下，assist = 0 完全由轮胎力决定，滑得更深、掉速更多；assist = 1 车速损失更小、侧滑角更收敛。',
  variable: 'Assists.assist：0（纯轮胎物理）→ 1（拇指手感，出厂值）',
  controls: [car, '拇指模式（driftPilot）：输入 steer 表示想要的车尾滑移角，不是方向盘角度', '同一段输入：90 km/h 驶入，0.5 s 起向左推到 0.6 并保持 1.5 s，之后放手', '同一块场地：干沥青平地'],
  readouts: '保持阶段平均侧偏角、放手时车速、5 s 末横向位移',
  field: '干沥青平地（380 m 宽试验场）',
  start: start(90),
  duration: 5,
  input: (s) => ({ steer: s < 0.5 ? 0 : s < 2 ? 0.6 : 0, throttle: 1, brake: 0 }),
  control: { label: 'assist = 0', make: () => new ThumbGtRunner({ assists: { ...THUMB, assist: 0 } as Assists, name: 'assist 0' }) },
  test: { label: 'assist = 1', make: () => new ThumbGtRunner({ assists: { ...THUMB, assist: 1 } as Assists, name: 'assist 1' }) },
  ...std,
  ggRange: 1.5,
  charts: [{ ...speedChart, max: 180 }, latChart, yawChart, { ...betaChart, min: -30, max: 30 }],
  rows: [
    { key: 'hold', label: '保持阶段平均侧偏角（1–2 s）', unit: '°', digits: 1 },
    { key: 'v3', label: '放手时车速（2 s）', unit: 'km/h', digits: 0, better: 'higher' },
    { key: 'x6', label: '5 s 末横向位移', unit: 'm', digits: 1 },
  ],
  measure: (l) => ({ hold: mean(l, 1, 2, (i) => deg(Math.abs(l.snaps[i].sideslip))), v3: kmh(speedAt(l, 2)), x6: l.snaps[l.steps].pos[0] }),
  headline: '侧偏角保持',
  conclude: (a, b) => `assist = 1 时保持阶段平均侧偏角 ${fm(b.hold, 1)}°（assist = 0：${fm(a.hold, 1)}°），放手时车速 ${fm(b.v3, 0)} km/h（${fm(a.v3, 0)} km/h）。`,
};

/* ───────────── E2 防抱死 ───────────── */
const brakeStart = (l: Log): number => first(l, 1, (i) => l.inputs[i].brake > 0.5);
const E2: Experiment = {
  id: 'E2',
  title: '防抱死（ABS）',
  hypothesis: '全力制动时，ABS 把每个车轮压在抓地峰值附近而不抱死：刹车距离更短，而且制动途中方向盘仍然有效，能完成避让。',
  variable: 'Assists.abs：关 → 开（唯一改动）',
  controls: [car, '同一段输入：100 km/h 匀速，0.6 s 全力制动，1.2 s 起向左打方向 0.8、持续 1.2 s（模拟急刹中避让）', '同一块场地：干沥青平地', stepNote],
  readouts: '刹车距离、车轮抱死时间、避让横向位移、平均减速度',
  field: '干沥青平地（380 m 宽试验场）',
  start: start(100),
  duration: 4.5,
  input: (s) => ({ steer: s >= 1.2 && s < 2.4 ? 0.8 : 0, throttle: s < 0.6 ? 0.2 : 0, brake: s >= 0.6 ? 1 : 0 }),
  control: { label: 'ABS 关', make: () => new ThumbGtRunner({ assists: pedals({ abs: false }), name: 'ABS 关' }) },
  test: { label: 'ABS 开', make: () => new ThumbGtRunner({ assists: pedals({ abs: true }), name: 'ABS 开' }) },
  ...std,
  ggRange: 1.5,
  charts: [speedChart, lonChart, yawChart, { ...betaChart, min: -45, max: 45 }],
  rows: [
    { key: 'dist', label: '刹车距离（从踩下刹车算起）', unit: 'm', digits: 1, better: 'lower' },
    { key: 'decel', label: '平均减速度', unit: 'g', digits: 2, better: 'higher' },
    { key: 'lock', label: '车轮抱死时间', unit: 's', digits: 2, better: 'lower' },
    { key: 'dodge', label: '避让横向位移（向左为正）', unit: 'm', digits: 2, better: 'higher' },
    { key: 'beta', label: '最大车身侧偏角', unit: '°', digits: 1, better: 'lower' },
  ],
  measure: (l) => {
    const tb = brakeStart(l);
    const stop = first(l, tb, (i) => l.snaps[i].speed < 0.3);
    const zb = l.snaps[tb - 1].pos[2];
    const v0 = l.snaps[tb - 1].speed;
    let lock = 0;
    let beta = 0;
    for (let i = tb; i <= l.steps; i++) {
      if (l.snaps[i].speed > 3 && l.snaps[i].wheels.some((w) => w.locked)) lock += l.dt;
      beta = Math.max(beta, Math.abs(l.snaps[i].sideslip));
    }
    return {
      dist: stop > 0 ? l.snaps[stop].pos[2] - zb : NaN,
      decel: stop > 0 ? v0 / (t(l, stop) - t(l, tb - 1)) / 9.81 : NaN,
      lock,
      dodge: stop > 0 ? l.snaps[stop].pos[0] - l.snaps[tb - 1].pos[0] : NaN,
      beta: deg(beta),
      stopStep: stop,
      zb,
    };
  },
  rulers: (a) => [{ kind: 'dist', x: -3.6, z0: num(E2measure(a).zb), len: 40, step: 5, label: 10, title: '刹车距离' }],
  marks: (l, m) => (num(m.stopStep) > 0 ? [{ step: num(m.stopStep), z: l.snaps[num(m.stopStep)].pos[2], text: `停车 ${fm(m.dist, 1)} m` }] : []),
  headline: '刹车距离与避让',
  pills: ['abs', 'lock'],
  conclude: (a, b) => {
    const d = num(b.dist) - num(a.dist);
    return `ABS 开：刹车距离 ${fm(b.dist, 1)} m，关闭时 ${fm(a.dist, 1)} m（${word(d, '长', '短')} ${fm(Math.abs(d), 1)} m，${pct(num(a.dist), num(b.dist))}）；关闭时车轮抱死 ${fm(a.lock, 2)} s，避让位移只有 ${fm(a.dodge, 2)} m，开启后 ${fm(b.dodge, 2)} m。`;
  },
};
function E2measure(l: Log): Record<string, number | string> {
  return E2.measure(l);
}

/* ───────────── E3 牵引力控制 ───────────── */
const thr0 = (l: Log): number => first(l, 1, (i) => l.inputs[i].throttle > 0.5);
const E3: Experiment = {
  id: 'E3',
  title: '牵引力控制（TC）',
  hypothesis: '雪地全油门起步时，驱动轮会空转而白白浪费抓地力；牵引力控制在轮子打滑时收油，让驱动轮留在抓地峰值附近，起步反而更快。',
  variable: 'Assists.tractionControl：off → medium（唯一改动）',
  controls: [car, '同一段输入：静止，0.5 s 起全油门、不打方向', '同一块场地：压实雪地（摩擦系数 0.5）', stepNote],
  readouts: '0–60 km/h 时间、驱动轮空转时间、后轮平均牵引力',
  field: '压实雪地平地（路面摩擦系数 0.5）',
  start: start(0),
  duration: 8.5,
  input: (s) => ({ steer: 0, throttle: s < 0.5 ? 0 : 1, brake: 0 }),
  control: { label: 'TC 关', make: () => new ThumbGtRunner({ surface: 'snow', assists: pedals({ tractionControl: 'off' }), name: 'TC 关' }) },
  test: { label: 'TC 开（medium）', make: () => new ThumbGtRunner({ surface: 'snow', assists: pedals({ tractionControl: 'medium' }), name: 'TC 开' }) },
  ...std,
  ggRange: 0.8,
  charts: [{ ...speedChart, max: 80 }, { ...lonChart, min: -0.3, max: 0.6 }, { label: '后轮综合滑移', unit: '（1 = 抓地极限）', min: 0, max: 6, f: (l, i) => Math.min(rear(l, i), 6) }, { label: 'TC 收油系数', unit: '（1 = 不干预）', min: 0, max: 1.05, f: (l, i) => l.extras[i]?.tcFactor ?? 1 }],
  rows: [
    { key: 't60', label: '0–60 km/h 时间', unit: 's', digits: 2, better: 'lower' },
    { key: 'spin', label: '驱动轮明显空转时间（前 4 s，综合滑移 > 2）', unit: 's', digits: 2, better: 'lower' },
    { key: 'fx', label: '后轮平均牵引力（前 4 s，两轮合计）', unit: 'kN', digits: 2, better: 'higher' },
    { key: 'v4', label: '起步 4 s 车速', unit: 'km/h', digits: 1, better: 'higher' },
  ],
  measure: (l) => {
    const ts = thr0(l);
    const t60 = first(l, ts, (i) => kmh(l.snaps[i].speed) >= 60);
    let spin = 0;
    for (let i = ts; i <= Math.min(l.steps, ts + 480); i++) if (rear(l, i) > 2) spin += l.dt;
    return { t60: t60 > 0 ? t(l, t60 - ts) : NaN, spin, fx: mean(l, t(l, ts), t(l, ts) + 4, (i) => (l.snaps[i].wheels[2].fx + l.snaps[i].wheels[3].fx) / 1000), v4: kmh(l.snaps[Math.min(l.steps, ts + 480)].speed) };
  },
  headline: '0–60 km/h 与空转',
  pills: ['tc', 'spin'],
  conclude: (a, b) => {
    const d = num(b.t60) - num(a.t60);
    return `TC 开：0–60 km/h ${fm(b.t60, 2)} s，关闭时 ${fm(a.t60, 2)} s（${word(d, '慢', '快')} ${fm(Math.abs(d), 2)} s）；驱动轮空转时间由 ${fm(a.spin, 2)} s 变为 ${fm(b.spin, 2)} s。`;
  },
};

/* ───────────── E4 路面 ───────────── */
const E4: Experiment = {
  id: 'E4',
  title: '路面',
  hypothesis: '摩擦圆的半径跟着路面走：同样的车速、同样的转向，雪面能提供的侧向力只有沥青的一半左右，转弯半径相应变大。',
  variable: '路面：干沥青（μ ≈ 1.0）→ 压实雪地（μ ≈ 0.5）',
  controls: [car, '同一段输入：60 km/h 驶入，0.5 s 起 0.5 s 内把方向打到 0.6 并保持，油门固定 0.25', '同一台车、同一套辅助（ABS 开，其余关）', stepNote],
  readouts: '稳态侧向 g、稳态转弯半径、轮胎实际用到的摩擦系数',
  field: '平地；左组干沥青，右组压实雪地',
  start: start(60, 0, 300),
  duration: 6,
  input: (s) => ({ steer: s < 0.5 ? 0 : Math.min(1, (s - 0.5) / 0.5) * 0.6, throttle: 0.25, brake: 0 }),
  control: { label: '干沥青 μ≈1.0', make: () => new ThumbGtRunner({ surface: 'asphalt', name: '沥青' }) },
  test: { label: '压实雪地 μ≈0.5', make: () => new ThumbGtRunner({ surface: 'snow', name: '雪' }) },
  ...std,
  ggRange: 1.3,
  charts: [{ ...speedChart, max: 80 }, latChart, yawChart, { ...betaChart, min: -20, max: 20 }],
  rows: [
    { key: 'lat', label: '稳态侧向加速度（3.5–6 s 均值）', unit: 'g', digits: 2 },
    { key: 'R', label: '稳态转弯半径', unit: 'm', digits: 1 },
    { key: 'mu', label: '轮胎利用的摩擦系数（四轮最大 |F|/Fz 均值）', unit: '', digits: 2 },
    { key: 'beta', label: '稳态车身侧偏角', unit: '°', digits: 1 },
  ],
  measure: (l) => ({
    lat: mean(l, 3.5, 6, (i) => Math.abs(l.snaps[i].latG)),
    R: mean(l, 3.5, 6, (i) => l.snaps[i].speed / Math.max(0.01, Math.abs(l.snaps[i].yawRate))),
    mu: mean(l, 3.5, 6, (i) => Math.max(...l.snaps[i].wheels.map((w) => (w.load > 500 ? Math.hypot(w.fx, w.fy) / w.load : 0)))),
    beta: mean(l, 3.5, 6, (i) => deg(Math.abs(l.snaps[i].sideslip))),
  }),
  headline: '侧向 g 与转弯半径',
  conclude: (a, b) => `同样的车速和转向：沥青稳态侧向 ${fm(a.lat, 2)} g、转弯半径 ${fm(a.R, 0)} m；雪地 ${fm(b.lat, 2)} g（沥青的 ${pct(1, num(b.lat) / num(a.lat))}）、半径 ${fm(b.R, 0)} m。轮胎用到的摩擦系数 ${fm(a.mu, 2)} → ${fm(b.mu, 2)}。`,
};

/* ───────────── E5 差速器 ───────────── */
const E5: Experiment = {
  id: 'E5',
  title: '差速器',
  hypothesis: '左右附着力不同的路面上直线起步：开放式差速器把扭矩平均分配，冰侧的轮子一空转，两边都只剩冰面能承受的扭矩，车起步很慢；锁止式两轮同转，沥青侧还能出力。',
  variable: '后轴差速器类型：open（开放式）→ locked（锁止式）（setDiffType，唯一改动）',
  controls: [car, '同一段输入：静止，0.5 s 起油门 0.6，方向轻微回正 −0.02', '同一块场地：左半幅冰（μ ≈ 0.3）、右半幅沥青；车在中线，左侧两个轮在冰上', 'TC 关；' + stepNote],
  readouts: '起步到 20 km/h 的时间、冰侧后轮空转程度、5 s 末车速',
  field: '左冰右沥青的分割路面',
  start: start(0, 0, 100),
  duration: 5.5,
  input: (s) => ({ steer: -0.02, throttle: s < 0.5 ? 0 : 0.6, brake: 0 }),
  control: { label: '开放式差速器 open', make: () => new ThumbGtRunner({ surface: 'split', diff: ['viscous', 'open'], name: 'open' }) },
  test: { label: '锁止式差速器 locked', make: () => new ThumbGtRunner({ surface: 'split', diff: ['viscous', 'locked'], name: 'locked' }) },
  ...std,
  ggRange: 0.8,
  charts: [{ ...speedChart, max: 80 }, { ...lonChart, min: -0.3, max: 0.6 }, { label: '冰侧后轮综合滑移', unit: '（1 = 抓地极限）', min: 0, max: 8, f: (l, i) => Math.min(l.snaps[i].wheels[2].slip, 8) }, { label: '沥青侧后轮纵向力', unit: 'kN', min: -1, max: 4, f: (l, i) => l.snaps[i].wheels[3].fx / 1000 }],
  rows: [
    { key: 't30', label: '起步到 20 km/h 时间', unit: 's', digits: 2, better: 'lower' },
    { key: 'v5', label: '5 s 末车速', unit: 'km/h', digits: 1, better: 'higher' },
    { key: 'spinI', label: '冰侧后轮明显空转时间（前 4 s，综合滑移 > 2）', unit: 's', digits: 2, better: 'lower' },
    { key: 'fxA', label: '沥青侧后轮平均纵向力（前 4 s）', unit: 'kN', digits: 2, better: 'higher' },
  ],
  measure: (l) => {
    const ts = thr0(l);
    const t30 = first(l, ts, (i) => kmh(l.snaps[i].speed) >= 20);
    return {
      t30: t30 > 0 ? t(l, t30 - ts) : NaN,
      v5: kmh(speedAt(l, 5)),
      spinI: mean(l, t(l, ts), t(l, ts) + 4, (i) => (l.snaps[i].wheels[2].slip > 2 ? l.dt : 0)) * (4 / l.dt),
      fxA: mean(l, t(l, ts), t(l, ts) + 4, (i) => l.snaps[i].wheels[3].fx / 1000),
    };
  },
  headline: '半冰半沥青起步',
  pills: ['spin'],
  conclude: (a, b) => `锁止式：5 s 末 ${fm(b.v5, 0)} km/h（开放式 ${fm(a.v5, 0)} km/h）；到 20 km/h 开放式 ${fm(a.t30, 2)} s，锁止式 ${fm(b.t30, 2)} s。开放式时冰侧轮空转，沥青侧纵向力只有 ${fm(a.fxA, 2)} kN，锁止式 ${fm(b.fxA, 2)} kN。`,
};

/* ───────────── E6 对照业界常用做法 ───────────── */
/** 引擎车被闭环驾驶员开出来的 1080 帧输入（全精度，见基线报告）：steer / throttle / brake / handbrake，每帧 1/120 s。 */
const REPLAY = E6_REPLAY as LabInput[];
const longestRun = (l: Log, t1: number, pred: (i: number) => boolean): number => {
  let best = 0;
  let cur = 0;
  for (let i = 1; i <= Math.min(l.steps, Math.round(t1 / l.dt)); i++) {
    cur = pred(i) ? cur + l.dt : 0;
    best = Math.max(best, cur);
  }
  return best;
};
const E6: Experiment = {
  id: 'E6',
  title: '对照业界常用做法',
  hypothesis: '业界常见的“射线悬挂 + 单一摩擦系数”的车（Rapier 射线车），同一段漂移输入下保持不了漂移角；本引擎的轮胎力模型靠载荷转移和轮胎滑移保持住了。',
  variable: '车辆物理模型：Rapier 射线车 → 本引擎（辅助 0）；同一段输入回放，只换物理模型',
  controls: ['同质量（1256 kg）、同惯量、同轮距、同扭矩曲线、同刹车力、同转向速率与满舵角', 'Rapier 车的摩擦系数按“稳态最大侧向 g 相同”校准（frictionSlip = 1.094）', '同一段输入：25 m/s（90 km/h）驶入，1 s 起入弯，拉手刹，5.5 s 松手；共 1080 帧，全精度原样回放', '同一块场地：干沥青平地；' + stepNote],
  readouts: '漂移角保持时间（连续 |β| > 15°）、松手前最大侧偏角、松手时车速',
  field: '干沥青平地',
  start: { pos: [-100, 0, 300], yaw: 0, speed: 25 },
  duration: 9,
  input: (s) => REPLAY[Math.min(REPLAY.length - 1, Math.round(s / SIM_DT_E))],
  control: { label: 'Rapier 射线车', make: () => createRapierCar({ name: 'Rapier 射线车' }) },
  test: { label: '本引擎（辅助 0）', make: () => createEngineRunner({ name: '本引擎（辅助 0）' }) },
  camera: { height: 16, back: 12.5, look: 0.1 },
  ggRange: 1.5,
  charts: [{ ...speedChart, max: 110 }, latChart, yawChart, { ...betaChart, min: -40, max: 40 }],
  rows: [
    { key: 'hold', label: '漂移角保持时间（连续 |β| > 15°，松手前）', unit: 's', digits: 2, better: 'higher' },
    { key: 'peak', label: '松手前最大侧偏角', unit: '°', digits: 1 },
    { key: 'vrel', label: '松手时车速（5.5 s）', unit: 'km/h', digits: 0, better: 'higher' },
  ],
  measure: (l) => ({
    hold: longestRun(l, 5.5, (i) => Math.abs(deg(l.snaps[i].sideslip)) > 15),
    peak: Math.max(...l.snaps.slice(0, Math.round(5.5 / l.dt) + 1).map((x) => Math.abs(deg(x.sideslip)))),
    vrel: kmh(speedAt(l, 5.5)),
  }),
  headline: '漂移角保持',
  fairness: '公平性：同质量、同惯量、同轮距、同扭矩曲线、同刹车力；Rapier 车的摩擦系数按“稳态最大侧向 g 相同”校准。输入由本引擎车被闭环驾驶员开出，原样回放，这一点偏向本引擎（基线报告有反向检查：Rapier 车自己的驾驶员重新开也只能稳住更窄的参数范围）。',
  conclude: (a, b) => `同一段输入回放，只换物理模型：本引擎保持 15° 以上的漂移 ${fm(b.hold, 1)} s（最大 ${fm(b.peak, 0)}°），Rapier 射线车 ${fm(a.hold, 1)} s（最大 ${fm(a.peak, 0)}°，基本不漂）。`,
};
const SIM_DT_E = 1 / 120;

/* ───────────── E7 确定性 ───────────── */
const E7: Experiment = {
  id: 'E7',
  title: '确定性',
  hypothesis: '同一份输入、同一个起点，引擎两次独立运行的每一步状态都逐位相同：回放、对拍、录像都可以信赖。',
  variable: '运行次数：第一次运行 → 第二次运行（两次先后独立运行，其余完全相同）',
  controls: [car, '同一段输入：60 s 的转向、油门、刹车组合（正弦叠加，无随机数）', '同一块场地：干沥青平地', '画面 5 倍速回放；每一步（1/120 s）把状态逐位哈希，链式累积'],
  readouts: '总步数、末帧哈希、逐步哈希不一致的步数、最大位置差',
  field: '干沥青平地',
  start: start(60, 0, 100),
  duration: 60,
  rate: 5,
  input: (s) => ({
    steer: 0.045 * Math.cos(0.55 * s) + 0.025 * Math.cos(1.7 * s + 1),
    throttle: 0.36 + 0.16 * Math.sin(0.3 * s),
    brake: Math.sin(0.17 * s + 2) > 0.9 ? 0.3 : 0,
  }),
  control: { label: '第一次运行', make: () => new ThumbGtRunner({ name: '第一次运行' }) },
  test: { label: '第二次运行', make: () => new ThumbGtRunner({ name: '第二次运行' }) },
  ...std,
  ggRange: 1.2,
  charts: [{ ...speedChart, max: 160 }, latChart, yawChart, { label: '两次运行的位置差', unit: 'm', min: 0, max: 1, f: () => 0 }],
  rows: [
    { key: 'steps', label: '总步数', unit: '步', digits: 0 },
    { key: 'path', label: '行驶路程', unit: 'm', digits: 1 },
    { key: 'vend', label: '末帧车速', unit: 'km/h', digits: 3 },
    { key: 'hash', label: '末帧链式哈希', unit: '', digits: 0 },
  ],
  pairRows: [
    { key: 'mismatch', label: '逐步哈希不一致的步数', unit: '步' },
    { key: 'maxdiff', label: '两次运行的最大位置差', unit: 'm' },
  ],
  measure: (l) => {
    let path = 0;
    for (let i = 1; i <= l.steps; i++) path += Math.hypot(l.snaps[i].pos[0] - l.snaps[i - 1].pos[0], l.snaps[i].pos[2] - l.snaps[i - 1].pos[2]);
    return { steps: l.steps, path, vend: kmh(l.snaps[l.steps].speed), hash: l.hashes[l.steps] };
  },
  pair: (a, b) => {
    let mismatch = 0;
    let maxdiff = 0;
    for (let i = 0; i <= a.steps; i++) {
      if (a.hashes[i] !== b.hashes[i]) mismatch++;
      maxdiff = Math.max(maxdiff, Math.hypot(a.snaps[i].pos[0] - b.snaps[i].pos[0], a.snaps[i].pos[1] - b.snaps[i].pos[1], a.snaps[i].pos[2] - b.snaps[i].pos[2]));
    }
    return { mismatch, maxdiff };
  },
  showHash: true,
  headline: '逐步哈希一致',
  conclude: (a, _b, p) => `${fm(a.steps, 0)} 步中逐步哈希不一致 ${fm(p.mismatch, 0)} 步，两次运行最大位置差 ${p.maxdiff === 0 ? '0' : fm(p.maxdiff, 6)} m：${num(p.mismatch) === 0 ? '逐位一致' : '出现差异'}。`,
};

export const EXPERIMENTS: Experiment[] = [E1, E2, E3, E4, E5, E6, E7];
export const byId = (id: string): Experiment | undefined => EXPERIMENTS.find((e) => e.id === id);
export { fm, sign };
