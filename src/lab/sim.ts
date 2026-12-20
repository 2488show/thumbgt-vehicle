/**
 * 实验的无画面运行：把一个实验的两组各自完整跑一遍，记下每一步（1/120 s）的快照和状态哈希。
 * 页面只是回放这份记录，所以画面时间完全由“第几步”决定，不依赖真实时钟；
 * 两组严格先后各跑一遍（先对照组、后实验组），E7 的“两次运行”也就是真的两次独立运行。
 */
import type { CarSnap, LabInput, LabRunner } from './types';
import type { Experiment, GroupDef } from './experiments';

export const SIM_DT = 1 / 120;

export interface StepExtras {
  gear: number;
  rpm: number;
  absFactor: number[];
  tcFactor: number;
  wheelSlipRatio: number[];
  wheelSteer: number[];
}

export interface Log {
  group: GroupDef;
  dt: number;
  /** snaps[i] 是第 i 步之后的状态，snaps[0] 是起始状态；inputs[i] 是第 i 步用的输入（i≥1 对应 snaps[i]）。 */
  snaps: CarSnap[];
  inputs: LabInput[];
  extras: (StepExtras | null)[];
  /** 链式哈希（每步把上一步的哈希也算进去），16 位十六进制。 */
  hashes: string[];
  steps: number;
  /** 车辆信息（质量、驱动形式），拿不到为 null。 */
  info: { mass: number; layout: string; name: string } | null;
}

const f64 = new Float64Array(1);
const u32 = new Uint32Array(f64.buffer);

/** 两路 32 位 FNV-1a 拼成 64 位（16 位十六进制）。按 Float64 的位模式喂入，所以 1 个 ulp 的差别也会被发现。 */
export const chainHash = (prev: string, s: CarSnap): string => {
  let h1 = 0x811c9dc5;
  let h2 = 0x84222325;
  const mix = (x: number): void => {
    f64[0] = x;
    for (let k = 0; k < 2; k++) {
      h1 = Math.imul(h1 ^ u32[k], 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ (u32[k] + 0x9e3779b9), 0x01000193) >>> 0;
    }
  };
  for (let i = 0; i < prev.length; i++) {
    const c = prev.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x01000193) >>> 0;
  }
  for (const x of s.pos) mix(x);
  for (const x of s.quat) mix(x);
  for (const x of s.vel) mix(x);
  mix(s.yawRate);
  for (const w of s.wheels) {
    mix(w.load);
    mix(w.fx);
    mix(w.fy);
    mix(w.slip);
    mix(w.locked ? 1 : 0);
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
};

type WithExtras = LabRunner & { extras?: () => StepExtras; info?: () => { mass: number; layout: string; name: string } };

export const runGroup = async (exp: Experiment, group: GroupDef): Promise<Log> => {
  const runner = (await group.make()) as WithExtras;
  runner.reset({ pos: exp.start.pos, yaw: exp.start.yaw, speed: exp.start.speed });
  const n = Math.round(exp.duration / SIM_DT);
  const log: Log = { group, dt: SIM_DT, snaps: [runner.snap()], inputs: [{ steer: 0, throttle: 0, brake: 0 }], extras: [runner.extras ? runner.extras() : null], hashes: [], steps: n, info: runner.info ? runner.info() : null };
  log.hashes.push(chainHash('', log.snaps[0]));
  // 没有 extras 的车（Rapier 射线车）：用和它相同的转向模型（速率 2.6 rad/s、满舵 0.44 rad）从输入估计前轮转角，只用来画箭头方向
  let est = 0;
  const estExtras = (inp: LabInput): StepExtras => {
    const want = inp.steer * 0.44;
    est += Math.max(-2.6 * SIM_DT, Math.min(2.6 * SIM_DT, want - est));
    return { gear: 0, rpm: 0, absFactor: [1, 1, 1, 1], tcFactor: 1, wheelSlipRatio: [0, 0, 0, 0], wheelSteer: [est, est, 0, 0] };
  };
  for (let i = 1; i <= n; i++) {
    const t = (i - 1) * SIM_DT;
    const input = exp.input(t);
    runner.step(input, SIM_DT);
    const s = runner.snap();
    log.snaps.push(s);
    log.inputs.push(input);
    log.extras.push(runner.extras ? runner.extras() : estExtras(input));
    log.hashes.push(chainHash(log.hashes[i - 1], s));
  }
  runner.dispose();
  return log;
};

export interface Result {
  exp: Experiment;
  a: Log;
  b: Log;
  ma: Record<string, number | string>;
  mb: Record<string, number | string>;
  pair: Record<string, number | string>;
}

export const runExperiment = async (exp: Experiment): Promise<Result> => {
  const a = await runGroup(exp, exp.control);
  const b = await runGroup(exp, exp.test);
  return { exp, a, b, ma: exp.measure(a), mb: exp.measure(b), pair: exp.pair ? exp.pair(a, b) : {} };
};
