/**
 * 车内穿模检查（无头，不开浏览器）：真的 CockpitRig（方向盘、手套、袖子、仪表、后视镜）+ 真的 Camera.cockpit，
 * 用几何距离量每一帧有没有穿模、挡位数字有没有被挡住。以后每次改车内都能跑：
 *
 *   bash tools/test/cockpit-clip.sh            # 车库固定机位 + 秋林 / 雪林比赛，横屏竖屏都跑，输出表格
 *   node tools/test/cockpit-clip-shots.mjs     # 给最差的几帧截图（读 .tmp/cockpit-clip/worst.json，要先 vite build）
 *
 * 两部分：
 * 1. 车库固定机位（和 Game.setVisualShot 的 cockpit_straight 同一个假车状态）：
 *    - 转向从左满到右满 9 个角度；
 *    - 每个挡位升挡、降挡的整个换挡动作（逐帧 60 Hz），在方向盘正、左右打半、左右打满时各来一遍；
 * 2. 比赛（真物理 120 Hz + 脚本拇指 pilotBot，和 camcheck 一样的节奏），秋林砂石和阿尔卑斯雪林各跑一段：
 *    过坎、飞跃（离地和落地）、侧倾、满舵、换挡都在里面，每一帧都量；表格按时刻分类给出最差值。
 *
 * 量的东西（阈值见 LIMIT，单位毫米 / 比例）：
 *  - 指穿圈：四指探针球到轮圈管面的距离，最小值（负数 = 插进轮圈）。≥ −1.5 mm 算过（麂皮是软的，贴着压一点点可以）。
 *  - 指浮空：手握在方向盘上时（右手换挡开始张手之前），四指离轮圈管面最远的距离。≤ 5 mm（再远就是手指没握住、飘在外面）。
 *  - 包圈角：每根手指绕轮圈管截面卷了多少度。≥ 180°（手指包在轮圈外侧，从外面经过前面卷到内侧）。
 *  - 拇指：拇指尖在轮圈内侧（离方向盘轴比轮圈中心线近），离管面 −1.5…5 mm。
 *  - 掌穿圈：手掌 / 手背 / 护腕到轮圈管面的最小距离。≥ −1.5 mm。
 *  - 手碰辐条：手套到辐条、喇叭盖。≥ −1 mm。
 *  - 手穿台：手套到仪表台、仪表罩、防滚架、门板、扶手箱。≥ −1 mm。
 *  - 袖穿台：袖子（肩 → 肘 → 腕 → 袖口的管子）到同一批碰撞体。≥ −1 mm。
 *  - 袖穿圈：袖子到轮圈管面。≥ −1.5 mm。
 *  - 数字可见：从相机看挡位数字（字形的矩形，7×5 个采样点）有多少没被轮圈、辐条、喇叭盖、手套、袖子、仪表台挡住。≥ 95%。
 *  - 换挡灯可见：同上，只报告，不算过不过。
 *  - 眼离物：相机到最近的碰撞体 / 轮圈的距离。≥ 50 mm（近裁剪面 0.05 m，再近就会被切开）。
 */
import * as THREE from 'three';

/* ── 无头环境：画布和图片的最小替身（驾驶舱造贴图要用，内容无所谓） ── */
const ctx2d: unknown = new Proxy(
  {},
  {
    get: (_t, k) => {
      if (k === 'getImageData') return (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h });
      if (k === 'createLinearGradient' || k === 'createRadialGradient' || k === 'createPattern') return () => ({ addColorStop: () => undefined });
      if (k === 'measureText') return () => ({ width: 10 });
      return () => undefined;
    },
    set: () => true,
  },
);
const fakeEl = (): Record<string, unknown> => ({ width: 1, height: 1, style: {}, getContext: () => ctx2d, addEventListener: () => undefined, removeEventListener: () => undefined, complete: false, naturalWidth: 0 });
(globalThis as unknown as { document: unknown }).document = { createElement: fakeEl, createElementNS: (_ns: string, _n: string) => fakeEl() };

const { CockpitRig } = await import('../../src/game/CockpitRig');
const { colliderDistance } = await import('../../src/game/vis/car/cockpit');
const { Camera, COCKPIT_VIEW } = await import('../../src/game/Camera');
const { specOf } = await import('../../src/core/cars');
const { MAX_PHYSICS_STEPS_PER_FRAME, PHYSICS_DT } = await import('../../src/core/constants');
const { CONTROL_PRESETS } = await import('../../src/core/controls');
const { COURSES } = await import('../../src/core/courses');
const { DRIVERS, DRIVER_BY_ID, TEAMS, TEAM_BY_ID } = await import('../../src/core/teams');
const { TrackSpline } = await import('../../src/core/track/TrackSpline');
const { createDefaultInput, createEnvironment } = await import('../../src/core/world');
const { AIDrivers } = await import('../../src/ai/AIDrivers');
const { VehiclePhysics } = await import('../../src/physics/VehiclePhysics');
const { StageDirector } = await import('../../src/race/StageDirector');
const { pilotBot } = await import('../../src/sim/bots');
type CarState = import('../../src/core/types').CarState;
type World = import('../../src/core/types').World;
type Rig = InstanceType<typeof CockpitRig>;
type Geo = ReturnType<Rig['clipGeometry']>;

const args = process.argv.slice(2);
const OUT = args.find((a) => a.startsWith('out='))?.slice(4) ?? '.tmp/cockpit-clip';
const RACE_SECONDS = Number(args.find((a) => a.startsWith('secs='))?.slice(5) ?? 75);
const QUICK = args.includes('quick');
const VERBOSE = args.includes('verbose');
const GARAGE_ONLY = args.includes('garage');

/** 阈值（毫米 / 比例 / 度）。 */
const LIMIT = {
  fingerPen: -1.5,
  fingerFloat: 5,
  wrap: 180,
  thumbGapLo: -1.5,
  thumbGapHi: 5,
  palmPen: -1.5,
  spoke: -1,
  gloveDash: -1,
  sleeveDash: -1,
  sleeveRim: -1.5,
  digitVis: 0.95,
  eye: 50,
};

/* ───────────── 几何量具 ───────────── */

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _inv = new THREE.Matrix4();

/** 点（rig 局部）到轮圈管面的距离，和它在管截面上的角度（0 = 径向朝外，π/2 = 朝仪表台）、离方向盘轴的距离。 */
function rimInfo(g: Geo, p: THREE.Vector3, invRim: THREE.Matrix4): { d: number; ang: number; rho: number } {
  _a.copy(p).applyMatrix4(invRim);
  const rho = Math.hypot(_a.x, _a.y);
  const dr = rho - g.rim.R;
  return { d: Math.hypot(dr, _a.z) - g.rim.T, ang: Math.atan2(_a.z, dr), rho };
}

function wheelPartDist(g: Geo, p: THREE.Vector3, invRim: THREE.Matrix4): number {
  _b.copy(p).applyMatrix4(invRim);
  let d = 1e9;
  for (const w of g.wheel) d = Math.min(d, colliderDistance(w.c, _b));
  return d;
}

function dashDist(g: Geo, p: THREE.Vector3): { d: number; name: string } {
  let d = 1e9;
  let name = '';
  for (const c of g.colliders) {
    const x = colliderDistance(c, p);
    if (x < d) {
      d = x;
      name = c.name;
    }
  }
  return { d, name };
}

/** 袖子：沿中心线每段插 3 个点（半径也插值），袖口最后 3 个点（伸进手套护腕）不算。 */
function sleeveSamples(arm: Geo['arms'][number]): { p: THREE.Vector3; r: number }[] {
  const out: { p: THREE.Vector3; r: number }[] = [];
  const n = arm.sleeve.length - 3;
  for (let i = 0; i < n - 1; i++)
    for (let k = 0; k < 3; k++) {
      const t = k / 3;
      out.push({ p: arm.sleeve[i].clone().lerp(arm.sleeve[i + 1], t), r: arm.radii[i] + (arm.radii[i + 1] - arm.radii[i]) * t });
    }
  out.push({ p: arm.sleeve[n - 1].clone(), r: arm.radii[n - 1] });
  return out;
}

interface Frame {
  /** 每个量的值（毫米 / 比例 / 度）。 */
  fingerPen: number;
  fingerFloat: number;
  wrap: number;
  thumbGap: number;
  thumbInner: boolean;
  palmPen: number;
  spoke: number;
  gloveDash: number;
  gloveDashAt: string;
  sleeveDash: number;
  sleeveDashAt: string;
  sleeveRim: number;
  digitVis: number;
  /** 挡住数字的是什么（诊断用）。 */
  digitBy?: string;
  ledVis: number;
  eye: number;
}

/** 从相机到目标点的线段上被什么挡住（轮圈、辐条 / 喇叭盖、手套探针球、袖子），没挡住是空串。 */
function occluded(g: Geo, cam: THREE.Vector3, target: THREE.Vector3, invRim: THREE.Matrix4, gloves: { p: THREE.Vector3; r: number }[], sleeves: { p: THREE.Vector3; r: number }[]): string {
  const len = cam.distanceTo(target);
  const steps = Math.ceil(len / 0.004);
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    if (len * (1 - t) < 0.006) break; // 目标面前 6 mm 以内不算（仪表屏本身）
    _c.copy(cam).lerp(target, t);
    if (rimInfo(g, _c, invRim).d < 0) return '轮圈';
    if (wheelPartDist(g, _c, invRim) < 0) return '辐条/喇叭盖';
    for (const c of g.colliders) if (c.name !== '仪表罩' && colliderDistance(c, _c) < 0) return c.name;
    for (const s of gloves) if (_c.distanceToSquared(s.p) < s.r * s.r) return '手套';
    for (const s of sleeves) if (_c.distanceToSquared(s.p) < s.r * s.r) return '袖子';
  }
  return '';
}

const blockers = new Map<string, number>();
function visibleShare(g: Geo, quad: THREE.Vector3[], cam: THREE.Vector3, invRim: THREE.Matrix4, gloves: { p: THREE.Vector3; r: number }[], sleeves: { p: THREE.Vector3; r: number }[], nu: number, nv: number): number {
  let vis = 0;
  let all = 0;
  for (let i = 0; i < nu; i++)
    for (let j = 0; j < nv; j++) {
      const u = (i + 0.5) / nu;
      const v = (j + 0.5) / nv;
      const top = quad[0].clone().lerp(quad[1], u);
      const bot = quad[3].clone().lerp(quad[2], u);
      const p = top.lerp(bot, v);
      all++;
      const who = occluded(g, cam, p, invRim, gloves, sleeves);
      if (!who) vis++;
      else blockers.set(who, (blockers.get(who) ?? 0) + 1);
    }
  return vis / all;
}

function measure(rig: Rig, cam3: THREE.PerspectiveCamera, opts: { onWheel: [boolean, boolean] }): Frame {
  const g = rig.clipGeometry(cam3);
  _inv.copy(g.rim.m).invert();
  const invRim = _inv.clone();
  const f: Frame = { fingerPen: 1e9, fingerFloat: -1e9, wrap: 1e9, thumbGap: 0, thumbInner: true, palmPen: 1e9, spoke: 1e9, gloveDash: 1e9, gloveDashAt: '', sleeveDash: 1e9, sleeveDashAt: '', sleeveRim: 1e9, digitVis: 1, ledVis: 1, eye: 1e9 };
  let thumbWorst = 0;
  const gloveBalls: { p: THREE.Vector3; r: number }[] = [];
  const sleeveBalls: { p: THREE.Vector3; r: number }[] = [];
  g.arms.forEach((arm, i) => {
    const onWheel = opts.onWheel[i];
    const fingers: Map<number, number[]> = new Map();
    for (const pr of arm.glove) {
      gloveBalls.push({ p: pr.p, r: pr.r });
      const ri = rimInfo(g, pr.p, invRim);
      const gap = (ri.d - pr.r) * 1000;
      if (pr.part === 'finger') {
        if (VERBOSE && gap < -1) console.log('  指穿圈', i, pr.id, gap.toFixed(1), (ri.ang * 57.3).toFixed(0), fmtV(pr.p));
        f.fingerPen = Math.min(f.fingerPen, gap);
        if (onWheel) {
          f.fingerFloat = Math.max(f.fingerFloat, gap);
          const l = fingers.get(pr.id) ?? [];
          l.push(ri.ang);
          fingers.set(pr.id, l);
        }
      } else if (pr.part === 'thumb') {
        f.palmPen = Math.min(f.palmPen, gap);
        if (onWheel && pr.id === 3) {
          // 拇指尖：在轮圈内侧、贴着。
          if (Math.abs(gap) > Math.abs(thumbWorst) || (gap < LIMIT.thumbGapLo || gap > LIMIT.thumbGapHi)) thumbWorst = Math.abs(gap) > Math.abs(thumbWorst) ? gap : thumbWorst;
          if (ri.rho >= g.rim.R) f.thumbInner = false;
        }
      } else f.palmPen = Math.min(f.palmPen, gap);
      f.spoke = Math.min(f.spoke, (wheelPartDist(g, pr.p, invRim) - pr.r) * 1000);
      const dd = dashDist(g, pr.p);
      if ((dd.d - pr.r) * 1000 < f.gloveDash) {
        f.gloveDash = (dd.d - pr.r) * 1000;
        f.gloveDashAt = dd.name;
      }
    }
    for (const [, angs] of fingers) {
      // 沿手指把角度展开（不跳 2π），量卷过的跨度。
      let span = 0;
      let acc = 0;
      for (let k = 1; k < angs.length; k++) {
        let da = angs[k] - angs[k - 1];
        while (da > Math.PI) da -= Math.PI * 2;
        while (da < -Math.PI) da += Math.PI * 2;
        acc += da;
        span = Math.max(span, Math.abs(acc));
      }
      f.wrap = Math.min(f.wrap, (span * 180) / Math.PI);
    }
    for (const s of sleeveSamples(arm)) {
      sleeveBalls.push(s);
      const dd = dashDist(g, s.p);
      if ((dd.d - s.r) * 1000 < f.sleeveDash) {
        f.sleeveDash = (dd.d - s.r) * 1000;
        f.sleeveDashAt = `${dd.name}${VERBOSE ? ` 臂${i} 第${arm.sleeve.findIndex((q) => q.distanceTo(s.p) < 0.05)}点 ${fmtV(s.p)}` : ''}`;
      }
      f.sleeveRim = Math.min(f.sleeveRim, (rimInfo(g, s.p, invRim).d - s.r) * 1000);
    }
  });
  f.thumbGap = thumbWorst;
  if (f.fingerFloat < -1e8) f.fingerFloat = 0;
  if (f.wrap > 1e8) f.wrap = 360;
  if (g.cam) {
    const camP = new THREE.Vector3().setFromMatrixPosition(g.cam.m);
    blockers.clear();
    f.digitVis = visibleShare(g, g.digit, camP, invRim, gloveBalls, sleeveBalls, QUICK ? 4 : 5, QUICK ? 5 : 7);
    f.digitBy = [...blockers].map(([k, n]) => `${k}×${n}`).join(' ');
    f.ledVis = visibleShare(g, g.leds, camP, invRim, gloveBalls, sleeveBalls, 12, 1);
    f.eye = Math.min(dashDist(g, camP).d, rimInfo(g, camP, invRim).d, wheelPartDist(g, camP, invRim)) * 1000;
  }
  return f;
}

/* ───────────── 汇总 ───────────── */

interface Worst {
  value: number;
  ctx: string;
  pose: { steer: number; reach: number; lever: number; cam: number[] | null; fov: number; portrait: boolean; where: string; track: string };
}
type Key = 'fingerPen' | 'fingerFloat' | 'wrap' | 'thumbGap' | 'palmPen' | 'spoke' | 'gloveDash' | 'sleeveDash' | 'sleeveRim' | 'digitVis' | 'ledVis' | 'eye';
/** 越小越差（true）还是越大越差。 */
const LOW_BAD: Record<Key, boolean> = { fingerPen: true, fingerFloat: false, wrap: true, thumbGap: false, palmPen: true, spoke: true, gloveDash: true, sleeveDash: true, sleeveRim: true, digitVis: true, ledVis: true, eye: true };

class Sheet {
  readonly worst = new Map<Key, Worst>();
  frames = 0;
  thumbOut = 0;
  add(f: Frame, ctx: string, pose: Worst['pose']): void {
    this.frames++;
    if (!f.thumbInner) this.thumbOut++;
    for (const k of Object.keys(LOW_BAD) as Key[]) {
      let v = f[k] as number;
      if (k === 'thumbGap') v = Math.abs(f.thumbGap);
      const w = this.worst.get(k);
      const worse = !w || (LOW_BAD[k] ? v < w.value : v > w.value);
      if (worse) this.worst.set(k, { value: k === 'thumbGap' ? f.thumbGap : v, ctx: ctx + (k === 'gloveDash' ? ` @${f.gloveDashAt}` : k === 'sleeveDash' ? ` @${f.sleeveDashAt}` : k === 'digitVis' && f.digitBy ? ` 挡住它的：${f.digitBy}` : ''), pose });
    }
  }
}

const pass = (k: Key, v: number): boolean | null => {
  switch (k) {
    case 'fingerPen':
      return v >= LIMIT.fingerPen;
    case 'fingerFloat':
      return v <= LIMIT.fingerFloat;
    case 'wrap':
      return v >= LIMIT.wrap;
    case 'thumbGap':
      return v >= LIMIT.thumbGapLo && v <= LIMIT.thumbGapHi;
    case 'palmPen':
      return v >= LIMIT.palmPen;
    case 'spoke':
      return v >= LIMIT.spoke;
    case 'gloveDash':
      return v >= LIMIT.gloveDash;
    case 'sleeveDash':
      return v >= LIMIT.sleeveDash;
    case 'sleeveRim':
      return v >= LIMIT.sleeveRim;
    case 'digitVis':
      return v >= LIMIT.digitVis;
    case 'eye':
      return v >= LIMIT.eye;
    default:
      return null;
  }
};

const COLS: [Key, string, (v: number) => string][] = [
  ['fingerPen', '指穿圈mm', (v) => v.toFixed(1)],
  ['fingerFloat', '指浮空mm', (v) => v.toFixed(1)],
  ['wrap', '包圈°', (v) => v.toFixed(0)],
  ['thumbGap', '拇指mm', (v) => v.toFixed(1)],
  ['palmPen', '掌穿圈mm', (v) => v.toFixed(1)],
  ['spoke', '碰辐条mm', (v) => v.toFixed(1)],
  ['gloveDash', '手穿台mm', (v) => v.toFixed(1)],
  ['sleeveDash', '袖穿台mm', (v) => v.toFixed(1)],
  ['sleeveRim', '袖穿圈mm', (v) => v.toFixed(1)],
  ['digitVis', '数字可见', (v) => `${Math.round(v * 100)}%`],
  ['ledVis', '换挡灯可见', (v) => `${Math.round(v * 100)}%`],
  ['eye', '眼离物mm', (v) => v.toFixed(0)],
];

const sheets: { name: string; sheet: Sheet }[] = [];
let failures = 0;

function report(): void {
  const head = ['场景', '帧数', ...COLS.map((c) => c[1]), '拇指在外帧', '结果'];
  const lines = [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`];
  for (const { name, sheet } of sheets) {
    let ok = sheet.thumbOut === 0;
    const cells = COLS.map(([k, , fmt]) => {
      const w = sheet.worst.get(k);
      if (!w) return '—';
      const p = pass(k, w.value);
      if (p === false) ok = false;
      return (p === false ? '**✗ ' : '') + fmt(w.value) + (p === false ? '**' : '');
    });
    if (!ok) failures++;
    lines.push(`| ${name} | ${sheet.frames} | ${cells.join(' | ')} | ${sheet.thumbOut} | ${ok ? '过' : '**不过**'} |`);
  }
  console.log(lines.join('\n'));
  console.log(
    `\n阈值：指穿圈 ≥ ${LIMIT.fingerPen} mm，指浮空 ≤ ${LIMIT.fingerFloat} mm，包圈 ≥ ${LIMIT.wrap}°，拇指尖在轮圈内侧且离管面 ${LIMIT.thumbGapLo}…${LIMIT.thumbGapHi} mm，` +
      `掌穿圈 ≥ ${LIMIT.palmPen} mm，碰辐条 ≥ ${LIMIT.spoke} mm，手 / 袖穿台 ≥ ${LIMIT.gloveDash} mm，袖穿圈 ≥ ${LIMIT.sleeveRim} mm，` +
      `数字可见 ≥ ${LIMIT.digitVis * 100}%，眼离物 ≥ ${LIMIT.eye} mm（换挡灯可见只报告）。`,
  );
  console.log('\n每项最差值出现在：');
  for (const { name, sheet } of sheets) {
    const bad = COLS.filter(([k]) => {
      const w = sheet.worst.get(k);
      return w && pass(k, w.value) === false;
    });
    const show = bad.length ? bad : COLS.filter(([k]) => k === 'digitVis' || k === 'fingerPen' || k === 'sleeveDash');
    console.log(`  ${name}：` + show.map(([k, lab, fmt]) => `${lab} ${fmt(sheet.worst.get(k)?.value ?? 0)}（${sheet.worst.get(k)?.ctx}）`).join('；'));
  }
}

/* ───────────── 1. 车库固定机位 ───────────── */

const spec = specOf('jifeng');
const W = { port: [390, 844], land: [960, 448] } as const;

function mockCar(steer: number, gear: number, rpmK = 0.8, speed = 34): CarState {
  const q = new THREE.Quaternion();
  return {
    position: new THREE.Vector3(),
    quaternion: q,
    velocity: new THREE.Vector3(0, 0, speed),
    angularVelocity: new THREE.Vector3(),
    speedAbs: speed,
    localAccel: new THREE.Vector3(steer * 18, 0, 4.5),
    wheels: [0, 1, 2, 3].map((i) => ({ worldPos: new THREE.Vector3(), steerAngle: i < 2 ? steer : 0, spinAngle: 0, suspensionTravel: 0, contact: true })),
    engine: { brake: 0, autoBrake: false, handbrake: false, rpm: spec.engine.limiter * rpmK, maxRpm: spec.engine.limiter, gear, exitBoost: 0, throttle: 0.3 },
    aero: { slipstream: 0 },
    chassis: { airborne: false, airTime: 0, pitch: 0, roll: 0 },
  } as unknown as CarState;
}

function poseOf(rig: Rig, cam3: THREE.PerspectiveCamera, portrait: boolean, where: string, track: string): Worst['pose'] {
  const g = rig.clipGeometry(cam3);
  const s = rig.debugPoseState;
  return { ...s, cam: g.cam ? g.cam.m.toArray() : null, fov: cam3.fov, portrait, where, track };
}

function garage(portrait: boolean): void {
  const [w, h] = portrait ? W.port : W.land;
  const tag = portrait ? '竖屏' : '横屏';
  const root = new THREE.Object3D();
  const rig = new CockpitRig(spec);
  root.add(rig.group);
  rig.setVisible(true);
  const cam3 = new THREE.PerspectiveCamera(60, w / h, 0.05, 4200);
  const cam = new Camera(cam3, { blur: 0, flash: 0, aberr: 0 } as never, { shake: 0 } as never);
  rig.debugSetCamera(cam3);
  const place = (car: CarState): void => {
    cam.cut(true);
    cam.cockpit(car, 0.016, 0, portrait, rig.eyeLocal);
    cam3.updateMatrixWorld(true);
  };
  // 构图：几个关键点在画面里的位置（0 = 左 / 上，1 = 右 / 下），比对参考帧用。
  {
    const car = mockCar(0, 4);
    rig.update(car, 0.5);
    rig.update(car, 0.5);
    place(car);
    const g = rig.clipGeometry(cam3);
    const F = rig.frame;
    const proj = (p: THREE.Vector3): string => {
      const v = p.clone().project(cam3);
      return `(${((v.x + 1) / 2).toFixed(3)}, ${((1 - v.y) / 2).toFixed(3)})`;
    };
    const wc = new THREE.Vector3().setFromMatrixPosition(g.rim.m);
    const ax = (x: number, y: number, z = 0): THREE.Vector3 => new THREE.Vector3(x, y, z).applyMatrix4(g.rim.m);
    const R = g.rim.R + g.rim.T;
    const dc = g.digit[0].clone().add(g.digit[2]).multiplyScalar(0.5);
    const m = g.mirror;
    console.log(
      `${tag} 构图：眼 ${fmtV(portrait ? rig.eyeLocal : rig.eyeLocal.wide)} 方向盘中心 ${fmtV(wc)} 仪表 ${fmtV(dc)}\n` +
        `  风挡下沿 ${proj(new THREE.Vector3(rig.eyeLocal.x, F.hoodTop, F.cowlZ))} 轮圈上沿 ${proj(ax(0, R))} 左 ${proj(ax(R, 0))} 右 ${proj(ax(-R, 0))} 喇叭盖 ${proj(wc)}\n` +
        `  挡位数字 ${proj(g.digit[0])}–${proj(g.digit[2])} 中心 ${proj(dc)} 换挡灯 ${proj(g.leds[0])}–${proj(g.leds[2])}\n` +
        `  后视镜 ${proj(m.center.clone().add(new THREE.Vector3(m.width / 2, m.height / 2, 0)))}–${proj(m.center.clone().add(new THREE.Vector3(-m.width / 2, -m.height / 2, 0)))}  远处地平线 ${proj(new THREE.Vector3(0, 1.2, 400))}`,
    );
  }
  // 转向：从左满到右满 9 个角度（前轮角 ±0.5 rad，方向盘转到 ±72° 限位）。
  const steerSheet = new Sheet();
  for (let i = 0; i < 9; i++) {
    const st = -0.5 + i * 0.125;
    const car = mockCar(st, 4);
    rig.update(car, 0.5);
    rig.update(car, 0.5);
    place(car);
    const f = measure(rig, cam3, { onWheel: [true, true] });
    steerSheet.add(f, `前轮 ${st.toFixed(3)} rad`, poseOf(rig, cam3, portrait, 'cockpit_straight', 'garage'));
    if (VERBOSE) console.log(tag, 'steer', st.toFixed(3), JSON.stringify(f, (_k, v) => (typeof v === 'number' ? +v.toFixed(2) : v)), [...blockers].join(','));
    blockers.clear();
  }
  sheets.push({ name: `车库${tag}·转向 9 档`, sheet: steerSheet });
  // 换挡：1→2→…→6 升挡、6→…→1 降挡，逐帧；方向盘正、左右打半、左右打满各一遍。
  const shiftSheet = new Sheet();
  for (const st of QUICK ? [0, -0.5] : [0, 0.25, -0.25, 0.5, -0.5]) {
    let gear = 1;
    const run = (dir: number): void => {
      gear += dir;
      const car = mockCar(st, gear, 0.8);
      for (let k = 0; k < 40; k++) {
        rig.update(car, 1 / 60);
        place(car);
        const s = rig.debugPoseState;
        const f = measure(rig, cam3, { onWheel: [true, s.reach < 0.005] });
        shiftSheet.add(f, `${dir > 0 ? '升' : '降'}到 ${gear} 挡 第 ${k} 帧 前轮 ${st} rad`, poseOf(rig, cam3, portrait, 'cockpit_straight', 'garage'));
        if (VERBOSE && portrait && k < 8 && (gear === 3 || gear === 4) && (dir > 0) === (gear === 3))
          console.log(`换挡 ${dir > 0 ? '升' : '降'}${gear} 帧${k} reach ${s.reach.toFixed(2)} lever ${s.lever.toFixed(2)} 指 ${f.fingerPen.toFixed(1)} 掌 ${f.palmPen.toFixed(1)} 辐 ${f.spoke.toFixed(1)} 台 ${f.gloveDash.toFixed(1)}@${f.gloveDashAt} 袖台 ${f.sleeveDash.toFixed(1)}@${f.sleeveDashAt} 袖圈 ${f.sleeveRim.toFixed(1)} 数字 ${f.digitVis.toFixed(2)}`);
      }
    };
    const car0 = mockCar(st, 1);
    rig.update(car0, 0.5);
    rig.update(car0, 0.5);
    for (let i = 0; i < 5; i++) run(1);
    for (let i = 0; i < 5; i++) run(-1);
  }
  sheets.push({ name: `车库${tag}·换挡（升降各 5 次 × 方向盘 ${QUICK ? 2 : 5} 个角度）`, sheet: shiftSheet });
  rig.dispose();
}

/* ───────────── 2. 比赛 ───────────── */

function race(courseId: string, portrait: boolean): void {
  const [w, h] = portrait ? W.port : W.land;
  const tag = portrait ? '竖屏' : '横屏';
  const def = COURSES.find((c) => c.id === courseId) ?? COURSES[0];
  const spline = new TrackSpline(def);
  const config = { mode: 'quick-race', sessionType: 'race', circuitId: def.id, laps: 2, playerDriverId: DRIVERS[0].id, aiDifficulty: 0.6, aiCount: 0, weather: 'dry', timeOfDay: -1, assists: CONTROL_PRESETS.thumb, startingCompound: 'medium', gridOrder: 'qualifying', randomEvents: false, rules: 'street' } as never;
  const entries = [{ carId: 0, driverId: DRIVERS[0].id, teamId: DRIVERS[0].teamId, isPlayer: true, compound: 'medium', gridPosition: 1, specId: 'jifeng' }] as never;
  const physics = new VehiclePhysics();
  const ai = new AIDrivers();
  const director = new StageDirector();
  const partial = { trackDef: def, track: spline, teams: TEAMS, drivers: DRIVERS, teamById: TEAM_BY_ID, driverById: DRIVER_BY_ID, config };
  const cars = physics.createSession(partial as never, entries);
  physics.setAssists(0, CONTROL_PRESETS.thumb);
  const noRace = { mode: 'live', config, trackDef: def, track: spline, cars, env: createEnvironment(def.environment.timeOfDay), playerCarId: 0, time: 0, realTime: 0, paused: false, racingLine: null, teams: TEAMS, drivers: DRIVERS, teamById: TEAM_BY_ID, driverById: DRIVER_BY_ID } as never as Omit<World, 'race'>;
  const world = { ...noRace, race: director.createSession(noRace, physics) } as World;
  world.racingLine = ai.createSession(world, []);
  physics.placeOnGridSlot(0, 0);
  physics.holdCar(0, true);
  director.startProcedure();

  const root = new THREE.Object3D();
  const rig = new CockpitRig(specOf(cars[0].specId ?? 'jifeng'));
  root.add(rig.group);
  rig.setVisible(true);
  const cam3 = new THREE.PerspectiveCamera(60, w / h, 0.05, 4200);
  const fx = { shake: 0 };
  const cam = new Camera(cam3, { blur: 0, flash: 0, aberr: 0 } as never, fx as never);
  cam.cut(true);
  rig.debugSetCamera(cam3);
  const input = createDefaultInput();
  const bot = { steer: 0 };
  let acc = 0;
  let clock = 0;
  let racing = false;
  let airT = 0;
  let landT = 9;
  let prevGear = cars[0].engine.gear;
  const cats: Record<string, Sheet> = { 全程: new Sheet(), 满舵: new Sheet(), 换挡中: new Sheet(), 飞跃: new Sheet(), 落地: new Sheet(), 侧倾大: new Sheet() };
  const maxT = RACE_SECONDS;
  let n = 0;
  while (world.time < maxT && world.race.phase !== 'complete') {
    const dt = 1 / 60;
    clock += dt;
    acc += dt * 1.3;
    let steps = 0;
    while (acc >= PHYSICS_DT && steps < MAX_PHYSICS_STEPS_PER_FRAME) {
      world.time += PHYSICS_DT;
      pilotBot(cars[0], world, input, bot, PHYSICS_DT, 1.6, CONTROL_PRESETS.thumb.driftMax);
      physics.setInput(0, input);
      physics.step(world, PHYSICS_DT);
      director.update(world, PHYSICS_DT);
      acc -= PHYSICS_DT;
      steps++;
    }
    const car = cars[0];
    if (world.race.phase === 'racing') racing = true;
    if (!racing) continue;
    if (car.engine.gear !== prevGear) cam.onShift(car.engine.gear < prevGear);
    prevGear = car.engine.gear;
    fx.shake = Math.max(0, fx.shake - dt * 2.4);
    root.position.copy(car.position);
    root.quaternion.copy(car.quaternion);
    root.updateMatrixWorld(true);
    rig.update(car, dt);
    cam.cockpit(car, dt, 0, portrait, rig.eyeLocal);
    cam3.updateMatrixWorld(true);
    const air = car.chassis.airborne || car.wheels.every((wh) => !wh.contact);
    if (air) {
      airT += dt;
      landT = 0;
    } else {
      if (airT > 0) landT = 0;
      airT = 0;
      landT += dt;
    }
    n++;
    // 普通帧隔一帧量一次（省时间），特殊时刻每帧都量。
    const st = rig.debugPoseState;
    const full = Math.abs(st.steer) > 1.0;
    const shifting = st.reach > 0.02;
    const landing = !air && landT < 0.4;
    const q = car.quaternion;
    const roll = Math.asin(clamp(2 * (q.w * q.z + q.x * q.y), -1, 1));
    const rolled = Math.abs(roll) > 0.06;
    if (!full && !shifting && !air && !landing && !rolled && n % 2 === 1) continue;
    // 右手只在完全握着方向盘（还没开始张手）时量指浮空、包圈和拇指。
    const f = measure(rig, cam3, { onWheel: [true, st.reach < 0.005] });
    const ctx = `${def.id} t=${world.time.toFixed(2)}s s=${Math.round(car.track.s)}m 方向盘 ${(st.steer * 57.3).toFixed(0)}° 挡 ${car.engine.gear}${air ? ' 离地' : ''}${landing ? ' 落地' : ''}`;
    const pose = poseOf(rig, cam3, portrait, 'cockpit_straight', def.id);
    cats['全程'].add(f, ctx, pose);
    if (full) cats['满舵'].add(f, ctx, pose);
    if (shifting) cats['换挡中'].add(f, ctx, pose);
    if (air) cats['飞跃'].add(f, ctx, pose);
    if (landing) cats['落地'].add(f, ctx, pose);
    if (rolled) cats['侧倾大'].add(f, ctx, pose);
  }
  for (const [k, sh] of Object.entries(cats)) if (sh.frames > 0) sheets.push({ name: `${def.id === 'rally-test' ? '秋林' : '雪林'}${tag}·${k}`, sheet: sh });
  rig.dispose();
}
const clamp = (x: number, a: number, b: number): number => Math.min(b, Math.max(a, x));
function fmtV(v: THREE.Vector3): string {
  return `(${v.x.toFixed(3)}, ${v.y.toFixed(3)}, ${v.z.toFixed(3)})`;
}

const t0 = Date.now();
for (const p of [true, false]) garage(p);
if (!GARAGE_ONLY) for (const id of ['rally-test', 'alpine-snow']) for (const p of [true, false]) race(id, p);
void COCKPIT_VIEW;
report();

// 最差的几帧（截图脚本读它）：每个场景里不过的项，没有不过的就取数字可见和指穿圈最差的那帧。
const fs = await import('node:fs');
fs.mkdirSync(OUT, { recursive: true });
const shots: { name: string; key: string; value: number; ctx: string; pose: Worst['pose'] }[] = [];
for (const { name, sheet } of sheets) {
  for (const [k] of COLS) {
    const w = sheet.worst.get(k);
    if (!w) continue;
    const bad = pass(k, w.value) === false;
    if (bad || k === 'digitVis' || k === 'fingerPen' || k === 'sleeveDash') shots.push({ name, key: k, value: w.value, ctx: w.ctx, pose: w.pose });
  }
}
fs.writeFileSync(`${OUT}/worst.json`, JSON.stringify(shots, null, 1));
console.log(`\n用时 ${((Date.now() - t0) / 1000).toFixed(0)} s；最差帧 ${shots.length} 个写到 ${OUT}/worst.json；不过的场景 ${failures} 个。`);
process.exitCode = failures > 0 ? 1 : 0;
