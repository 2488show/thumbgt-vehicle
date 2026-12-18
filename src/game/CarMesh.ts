/**
 * 程序化拉力车车模（全部车型共用一套建模器，尺寸全部来自 CarSpec）。
 *
 * 车身是一张参数曲面 S(t, v)：t 沿车长（0 = 车头，1 = 车尾），v 绕半个截面（0..1 侧围：裙边→腰线；
 * 1..2 上部：腰线→车顶中线，超椭圆截面，指数随位置变：机盖方、车舱圆）。截面的高、宽、指数按车型的关键点用
 * 单调三次插值连起来，平面上车头车尾倒圆角，轮拱处侧围下沿按圆弧抬起、翼子板外扩（宽体轮眉）、机盖两侧鼓起。
 * 法线直接从曲面求（有限差分），所以整车是顺滑的弧面而不是方块拼接。
 *
 * 车窗、门缝、A/B/C 柱都对齐到网格线上（风挡、侧窗、后窗的边界正好落在 t、v 的分格线上），玻璃内缩 6 mm，
 * 四周一圈黑色窗框。拉力涂装（车门号码、车顶号码、机盖条纹、风挡横幅、车牌）全部画在一张贴图上，一次绘制。
 *
 * 合批：同材质的零件合成一个几何体（车漆、黑色饰件、镀铬、贴花、前灯、尾灯、玻璃、内饰、车手、悬挂），
 * 悬挂连杆和刹车卡钳是一张每帧改顶点的动态网格；每个车轮两次绘制（轮胎、轮毂+刹车盘）。整车约 18 次绘制。
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { LOOK } from './settings';
import type { BodyStyle, CarSpec } from '../core/cars';
import type { CarState } from '../core/types';
import { INK, Soup, lin } from './toon';
import { seatedCrewKit } from './vis/crew';
import { getLiveryAtlas, liveryUv, type LiveryRect } from './RallyMaterials';
import { visQuality } from './vis/quality';
import { makeCarSurface, type CarSurface } from './vis/car/surface';
import { carAniso, makeGlowMaterial } from './vis/car/textures';

export type RGB = [number, number, number];
type Lamp = 'rect' | 'round' | 'slim' | 'popup' | 'led';
type Spoiler = 'big' | 'duck' | 'hatch' | 'deck' | 'roof';

interface Style {
  /** Share of the overhang (length − wheelbase) in front of the front axle. */
  front: number;
  /** Profile keys, nose first: [t, top (× height), half width (× width/2), superellipse exponent]. */
  keys: [number, number, number, number][];
  /** Window-sill (belt) height × height. */
  belt: number;
  cowl: number;
  roofF: number;
  roofR: number;
  /** End of the rear screen (start of the boot lid / engine deck). */
  deck: number;
  /** Side glass starts this share of the way from the cowl to the roof front, ends at `sideEnd` (t). */
  sideStart: number;
  sideEnd: number;
  /** B pillar as a share of the roof (roofF → roofR); above 1 = none. */
  bPillar: number;
  doors: 2 | 4;
  spoiler: Spoiler;
  scoop: 'roof' | 'hood' | 'vents' | 'none';
  lamps: Lamp;
  pods: number;
  louvres: boolean;
  sideIntake: boolean;
  bumperBlack: boolean;
  twoTone: boolean;
  rim: number;
  /** Spokes on the wheel face; 0 = a vented dish. */
  spokes: number;
  /** Rise of the underside at the nose / tail (approach and departure angles), metres. */
  approach: number;
  depart: number;
  quarterNum: boolean;
  /* ── 以下是现代拉力掀背车（主角车）才用的造型参数，其余车型不填，保持原样 ── */
  /** 车身前后悬（米）：填了就按它算车身长度（只影响外形，轮子和物理不动）。 */
  ovh?: [number, number];
  /** 俯视的车头 / 车尾倒圆：[收圆的长度（t）, 端面宽度比例]。 */
  roundF?: [number, number];
  roundR?: [number, number];
  /** 前脸上沿往后倒、车尾上沿往前收的距离（米），前脸和车尾不再是竖直平面。 */
  rakeF?: number;
  rakeR?: number;
  /** 腰线从 A 柱根到车尾抬高多少（米）。 */
  beltRise?: number;
  /** 机盖 / 车顶两侧圆角的最小高度（米），默认 0.075；大一点，机盖和车头的边更圆。 */
  edgeR?: number;
  /** 腰线在 C 柱前往上翘一截：[开始 t, 结束 t, 抬高米数]（掀背车后侧窗下沿上扬的那一笔）。 */
  beltKink?: [number, number, number];
  /** 轮拱鼓包放大倍数（宽体）。 */
  flareK?: number;
  /** 侧面肩线（腰线下方一道外凸的棱）的高度（米）。 */
  crease?: number;
  /** 轮拱和轮胎之间的空隙（米），默认 ARCH_GAP。 */
  archGap?: number;
  /** 现代拉力车的细节：LED 灯眼、大格栅、黑色轮拱扩宽、侧裙、扩散器、贯穿尾灯、车顶尾翼、机盖散热口。 */
  rally1?: boolean;
}

const STYLES: Record<BodyStyle, Style> = {
  // 山雀 16: small two-box hatch, short overhangs, upright tailgate, roof-edge spoiler.
  hatch: {
    front: 0.56,
    keys: [[0, 0.5, 0.97, 7], [0.035, 0.55, 0.99, 7], [0.3, 0.66, 1, 6], [0.44, 1, 1, 3.6], [0.79, 0.985, 1, 3.6], [0.92, 0.75, 0.99, 5], [0.985, 0.73, 0.98, 5], [1, 0.7, 0.97, 5]],
    belt: 0.66, cowl: 0.3, roofF: 0.44, roofR: 0.79, deck: 0.93, sideStart: 0.3, sideEnd: 0.755, bPillar: 0.62, doors: 2,
    spoiler: 'hatch', scoop: 'roof', lamps: 'rect', pods: 2, louvres: false, sideIntake: false, bumperBlack: true, twoTone: false,
    rim: 0xf2f4f6, spokes: 8, approach: 0.07, depart: 0.08, quarterNum: false,
  },
  // 纸鸢 16: boxy 80s three-box saloon, four doors, ducktail boot, two-tone, dish wheels.
  notch: {
    front: 0.5,
    keys: [[0, 0.52, 0.97, 8], [0.035, 0.56, 0.99, 8], [0.3, 0.645, 1, 6], [0.42, 1, 1, 3.9], [0.66, 0.99, 1, 3.9], [0.78, 0.7, 1, 6], [0.975, 0.69, 0.99, 6], [1, 0.66, 0.98, 6]],
    belt: 0.65, cowl: 0.3, roofF: 0.42, roofR: 0.66, deck: 0.78, sideStart: 0.3, sideEnd: 0.69, bPillar: 0.5, doors: 4,
    spoiler: 'duck', scoop: 'none', lamps: 'rect', pods: 2, louvres: false, sideIntake: false, bumperBlack: true, twoTone: true,
    rim: 0x2b2e33, spokes: 0, approach: 0.06, depart: 0.07, quarterNum: false,
  },
  // 疾风 20T: the hero coupe, long door, sloping quarter glass, tall WRC wing, four lamp pods.
  coupe: {
    front: 0.5,
    keys: [[0, 0.47, 0.97, 7], [0.04, 0.52, 0.99, 7], [0.31, 0.62, 1, 6], [0.47, 1, 1, 3.4], [0.69, 0.985, 1, 3.4], [0.84, 0.7, 0.99, 5], [0.975, 0.69, 0.98, 5], [1, 0.66, 0.97, 5]],
    belt: 0.64, cowl: 0.31, roofF: 0.47, roofR: 0.69, deck: 0.84, sideStart: 0.3, sideEnd: 0.755, bPillar: 0.8, doors: 2,
    spoiler: 'big', scoop: 'roof', lamps: 'slim', pods: 4, louvres: false, sideIntake: false, bumperBlack: false, twoTone: false,
    rim: 0xf2f4f6, spokes: 8, approach: 0.08, depart: 0.09, quarterNum: true,
  },
  // 蜂鸟 RE: low long-nosed fastback, pop-up lamps, glass hatch to the tail, hood vents, low deck wing.
  fastback: {
    front: 0.52,
    keys: [[0, 0.42, 0.96, 8], [0.04, 0.47, 0.99, 8], [0.36, 0.6, 1, 6], [0.5, 1, 1, 3.2], [0.6, 0.98, 1, 3.2], [0.93, 0.7, 0.99, 5], [0.985, 0.68, 0.98, 5], [1, 0.65, 0.97, 5]],
    belt: 0.63, cowl: 0.36, roofF: 0.5, roofR: 0.6, deck: 0.93, sideStart: 0.3, sideEnd: 0.79, bPillar: 0.85, doors: 2,
    spoiler: 'deck', scoop: 'vents', lamps: 'popup', pods: 2, louvres: false, sideIntake: false, bumperBlack: false, twoTone: false,
    rim: 0x2b2e33, spokes: 6, approach: 0.07, depart: 0.08, quarterNum: false,
  },
  // 雪线 4T: tall four-door 4WD saloon, hood scoop, gold wheels, big wing.
  sedan: {
    front: 0.5,
    keys: [[0, 0.5, 0.97, 7], [0.04, 0.55, 0.99, 7], [0.29, 0.64, 1, 6], [0.41, 1, 1, 3.6], [0.69, 0.985, 1, 3.6], [0.82, 0.72, 1, 6], [0.975, 0.71, 0.99, 6], [1, 0.68, 0.98, 6]],
    belt: 0.64, cowl: 0.29, roofF: 0.41, roofR: 0.69, deck: 0.82, sideStart: 0.28, sideEnd: 0.72, bPillar: 0.5, doors: 4,
    spoiler: 'big', scoop: 'hood', lamps: 'rect', pods: 4, louvres: false, sideIntake: false, bumperBlack: false, twoTone: false,
    rim: 0xd4a640, spokes: 6, approach: 0.08, depart: 0.08, quarterNum: false,
  },
  // 赤隼 V6: mid-engined wedge, cab forward, vertical rear screen, louvred engine deck, side intakes.
  wedge: {
    front: 0.44,
    keys: [[0, 0.4, 0.96, 8], [0.04, 0.46, 0.99, 8], [0.25, 0.58, 1, 6], [0.4, 1, 1, 3.4], [0.55, 0.975, 1, 3.4], [0.61, 0.8, 1, 5], [0.96, 0.77, 1, 6], [1, 0.72, 0.98, 6]],
    belt: 0.64, cowl: 0.25, roofF: 0.4, roofR: 0.55, deck: 0.61, sideStart: 0.32, sideEnd: 0.54, bPillar: 2, doors: 2,
    spoiler: 'big', scoop: 'none', lamps: 'round', pods: 4, louvres: true, sideIntake: true, bumperBlack: false, twoTone: false,
    rim: 0x2b2e33, spokes: 8, approach: 0.07, depart: 0.07, quarterNum: false,
  },
};

/**
 * 主角车（疾风 20T）：参考视频里的现代拉力掀背车（WRC / Rally1 那种）。关键点按车身坐标（米）定的，换算成 t：
 * 车头 z 2.165（前悬 0.9，前脸高而钝，机盖前缘 0.82 m）→ 机盖 → A 柱根 z 0.86 → 车顶前沿 z 0.16（风挡倾角约 57°）→ 车顶后沿 z −1.2（正好在后轴上）→
 * 掀背玻璃下沿 z −1.62（掀背陡）→ 车尾 z −1.765（后悬 0.5）。高度是 (y − lift) / H。
 */
const RALLY1: Style = (() => {
  const ovh: [number, number] = [0.9, 0.5];
  const zF = 1.265 + ovh[0];
  const Lr = ovh[0] + 2.53 + ovh[1];
  const t = (z: number): number => +((zF - z) / Lr).toFixed(4);
  const h = (y: number): number => +((y - 0.075) / 1.29).toFixed(4);
  return {
    front: 0.6,
    keys: [
      // [D 第四轮] 车头截面指数调小（3.6→3.1 等），机盖两侧到前翼子板的转角更圆（前 3/4 看不再是硬棱）。
      [0, h(0.82), 0.97, 3.1],
      [t(2.08), h(0.85), 0.985, 3.35],
      [t(1.85), h(0.87), 1, 3.75],
      [t(1.4), h(0.878), 1, 4.4],
      [t(0.86), h(0.897), 1, 4.2],
      [t(0.35), h(1.27), 1, 3.4],
      [t(0.16), h(1.35), 1, 3.1],
      [t(-0.4), h(1.37), 1, 3.1],
      [t(-1.2), h(1.33), 1, 3.3],
      [t(-1.62), h(1.1), 0.99, 3.9],
      [t(-1.7), h(1.075), 0.98, 4.1],
      [1, h(1.05), 0.97, 4.2],
    ],
    belt: 0.645, cowl: t(0.86), roofF: t(0.16), roofR: t(-1.2), deck: t(-1.62),
    sideStart: 0.3, sideEnd: t(-1.24), bPillar: 0.34, doors: 4,
    spoiler: 'roof', scoop: 'roof', lamps: 'led', pods: 4, louvres: false, sideIntake: false, bumperBlack: false, twoTone: false,
    rim: 0xf2f4f6, spokes: 8, approach: 0.085, depart: 0.11, quarterNum: true,
    ovh, roundF: [0.135, 0.72], roundR: [0.06, 0.86], rakeF: 0.1, rakeR: 0.06,
    beltRise: 0.05, beltKink: [t(-0.85), t(-1.22), 0.09], flareK: 1.25, crease: 0.011, archGap: 0.1, edgeR: 0.11, rally1: true,
  };
})();

/** 车型用哪套造型：主角车是现代拉力掀背车，其余按车身类型。 */
const styleOf = (spec: CarSpec): Style => (spec.id === 'jifeng' ? RALLY1 : STYLES[spec.body]);

const CAR_NUMBERS: Record<string, string> = {
  jifeng: '37',
  shanque: '11',
  zhiyuan: '04',
  fengniao: '22',
  xuexian: '07',
  chisun: '88',
};

const ARCH_GAP = 0.135;
const SPACER_F = 0.055;
const SPACER_R = 0.085;
const TUCK = 0.04;
const LEAN_MAX = { roll: 0.055, pitch: 0.038, heave: 0.032 };
const CAMBER_STATIC = 0.028;
const CAMBER_PER_M = 0.48;
const DAMPER = 0xffc23a;
/** 灯的亮度（HDR 倍数）：前灯 / 射灯、尾灯、刹车灯，光晕强度。 */
const LAMP = { front: 3.4, tail: 1.3, brake: 3.2, glow: 1.15, glowTail: 0.35, glowBrake: 0.9 };
const TYRE_COLOR = 0x23262b;
const DARK_COLOR = 0x16181d;
const HALF_PI = Math.PI / 2;

/** Upper-zone angles (radians, 0 = belt, π/2 = roof centre) of the window and pillar edges. */
const PHI = { g0: 0.08, g1: 0.92, rail: 1.0, a0: 1.1, a1: 1.17 };
const vOfPhi = (phi: number): number => 1 + phi / HALF_PI;

export interface CarView {
  root: THREE.Group;
  exhaust: THREE.Vector3;
  tail: THREE.Vector3;
  halfLength: number;
  update(car: CarState, dt: number, lead?: number): void;
  setLights(on: boolean): void;
  setInteriorView?(inside: boolean): void;
  /** [D 第四轮] 车身脏污（0..1，泥 / 雪），截图和调试用；比赛中按里程和打滑自己涨。 */
  setDirt?(mud: number, snow: number): void;
  /** [D 第四轮] 车漆动态反射、脏污的状态（调试用）。 */
  surface?: CarSurface;
  /** [特效 8] 两个尾灯灯组中心（车身坐标，左、右），加速效果从这里出发。 */
  tailLamps?: THREE.Vector3[];
  /** [特效 8] 尾灯 i 现在的世界坐标（跟着这一帧的车身侧倾、俯仰；在 update 之后调）。 */
  tailLampWorld?(i: number, out: THREE.Vector3): THREE.Vector3;
  /** [特效 8] 尾灯额外亮度倍数（1 = 平时；加速放能时 4–6 倍，HDR 给泛光抓）。 */
  setTailBoost?(mult: number): void;
  dispose(): void;
}

/** Where things are inside the body, shared by the exterior crew and the cockpit rig. */
export interface BodyFrame {
  hw: number;
  zFront: number;
  zTail: number;
  cowlZ: number;
  roofFZ: number;
  roofRZ: number;
  /** Hood centre height at the cowl (the dash sits just under it). */
  hoodTop: number;
  belt: number;
  roofTop: number;
  ride: number;
  lift: number;
  floorY: number;
  hipY: number;
  seatZ: number;
  driverX: number;
  /** Steering-wheel centre, driver's eye (car frame, +x = left, +z = forward). */
  wheel: THREE.Vector3;
  eye: THREE.Vector3;
  /** Left A pillar, inner face: foot at the cowl and top at the roof front. */
  aFoot: THREE.Vector3;
  aTop: THREE.Vector3;
  /** 左侧视镜：外壳中心、镜面中心（镜面朝后 −z）、镜面半宽半高。右侧把 x 取反。 */
  mirrorHousing: THREE.Vector3;
  mirrorGlass: THREE.Vector3;
  mirrorHalf: [number, number];
  /** 风挡玻璃（车身中线）：下沿、上沿的点（玻璃外表面）。车内机位可以按它们算风挡的倾角和视野上下沿。 */
  screenFoot: THREE.Vector3;
  screenTop: THREE.Vector3;
  /** 车顶后沿（车身中线，外表面）的 z 和高度：掀背车车顶往后溜，比 roofTop 低。 */
  roofRearY: number;
  /** B 柱（左侧，外表面腰线处）的 z。 */
  bPillarZ: number;
}

/** 侧视镜镜面网格的名字（驾驶舱按名字找到它，车内视角时换成实时镜像）。 */
export const SIDE_MIRROR_LENS = 'sideMirrorLens';

/** 侧视镜外壳尺寸（米）：参考视频里是很大的一只红色圆角壳。 */
const MIRROR_BOX = { w: 0.17, h: 0.1, d: 0.085 };

const V = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z);
const clamp = (x: number, a: number, b: number): number => Math.min(b, Math.max(a, x));
const smooth01 = (x: number): number => {
  const t = clamp(x, 0, 1);
  return t * t * (3 - 2 * t);
};
const softMax = (a: number, b: number, k: number): number => {
  const h = clamp(0.5 + (0.5 * (a - b)) / k, 0, 1);
  return a * h + b * (1 - h) + k * h * (1 - h) * 0.5;
};
const toCssHex = (col: number): string => `#${col.toString(16).padStart(6, '0')}`;

/** Monotone cubic (Fritsch–Carlson) through the points: C1, no overshoot. */
function monotone(xs: number[], ys: number[]): (x: number) => number {
  const n = xs.length;
  const d: number[] = [];
  const m: number[] = new Array(n).fill(0);
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
    const a = m[i] / d[i];
    const b = m[i + 1] / d[i];
    const s = a * a + b * b;
    if (s > 9) {
      const tau = 3 / Math.sqrt(s);
      m[i] = tau * a * d[i];
      m[i + 1] = tau * b * d[i];
    }
  }
  return (x: number): number => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0;
    while (i < n - 2 && x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i];
    const t = (x - xs[i]) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
  };
}

/* ───────────────────────── geometry batching ───────────────────────── */

/** Everything with one material goes into one batch: position, normal, colour and uv, merged at the end. */
export class Batch {
  private readonly parts: THREE.BufferGeometry[] = [];

  /** Add a geometry with one colour (or a colour per vertex from its own local position), optionally transformed. */
  geo(src: THREE.BufferGeometry, col: number | RGB | ((p: THREE.Vector3) => RGB), m?: THREE.Matrix4): void {
    const g = src.index ? src.toNonIndexed() : src;
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    const pos = g.getAttribute('position') as THREE.BufferAttribute;
    const n = pos.count;
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', pos.clone());
    out.setAttribute('normal', (g.getAttribute('normal') as THREE.BufferAttribute).clone());
    const c = new Float32Array(n * 3);
    if (typeof col === 'function') {
      const p = new THREE.Vector3();
      for (let i = 0; i < n; i++) {
        p.fromBufferAttribute(pos, i);
        const rgb = col(p);
        c[i * 3] = rgb[0];
        c[i * 3 + 1] = rgb[1];
        c[i * 3 + 2] = rgb[2];
      }
    } else {
      const rgb = typeof col === 'number' ? lin(col) : col;
      for (let i = 0; i < n; i++) {
        c[i * 3] = rgb[0];
        c[i * 3 + 1] = rgb[1];
        c[i * 3 + 2] = rgb[2];
      }
    }
    out.setAttribute('color', new THREE.BufferAttribute(c, 3));
    const uv = g.getAttribute('uv') as THREE.BufferAttribute | undefined;
    out.setAttribute('uv', uv ? uv.clone() : new THREE.BufferAttribute(new Float32Array(n * 2), 2));
    if (m) out.applyMatrix4(m);
    this.parts.push(out);
    if (g !== src) g.dispose();
    src.dispose();
  }

  /** A flat-shaded triangle soup. */
  soup(s: Soup): void {
    if (s.triangles === 0) return;
    const g = s.build();
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.getAttribute('position').count * 2), 2));
    this.parts.push(g);
  }

  /** Raw arrays (already position, normal, colour, uv). */
  raw(t: Tris): void {
    if (t.count === 0) return;
    this.parts.push(t.build());
  }

  build(): THREE.BufferGeometry {
    if (this.parts.length === 0) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
      g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(9), 3));
      g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(9), 3));
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(6), 2));
      return g;
    }
    const m = mergeGeometries(this.parts) as THREE.BufferGeometry;
    for (const p of this.parts) p.dispose();
    this.parts.length = 0;
    m.computeBoundingSphere();
    return m;
  }
}

/** Non-indexed triangles with per-vertex normal, colour and uv. */
class Tris {
  private p: number[] = [];
  private n: number[] = [];
  private c: number[] = [];
  private u: number[] = [];
  get count(): number {
    return this.p.length / 9;
  }
  vert(p: THREE.Vector3, n: THREE.Vector3, c: RGB, u = 0, v = 0): void {
    this.p.push(p.x, p.y, p.z);
    this.n.push(n.x, n.y, n.z);
    this.c.push(c[0], c[1], c[2]);
    this.u.push(u, v);
  }
  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.p), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(this.n), 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(this.c), 3));
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(this.u), 2));
    return g;
  }
}

const _m4 = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _yAxis = new THREE.Vector3(0, 1, 0);
export const mat = (p: THREE.Vector3, q?: THREE.Quaternion, s?: THREE.Vector3): THREE.Matrix4 =>
  new THREE.Matrix4().compose(p, q ?? new THREE.Quaternion(), s ?? new THREE.Vector3(1, 1, 1));
export const eul = (x: number, y: number, z: number, order: THREE.EulerOrder = 'XYZ'): THREE.Quaternion => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, order));

/** A tube (or any Y-aligned unit-height geometry) between two points. */
export function between(a: THREE.Vector3, b: THREE.Vector3): { m: THREE.Matrix4; len: number } {
  const d = new THREE.Vector3().subVectors(b, a);
  const len = d.length();
  const q = new THREE.Quaternion().setFromUnitVectors(_yAxis, d.multiplyScalar(1 / Math.max(1e-6, len)));
  return { m: mat(new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5), q), len };
}
export function tube(batch: Batch, a: THREE.Vector3, b: THREE.Vector3, r: number, col: number | RGB, seg = 7, r2 = r): void {
  const { m, len } = between(a, b);
  batch.geo(new THREE.CylinderGeometry(r2, r, len, seg, 1, true), col, m);
}
export function capsule(batch: Batch, a: THREE.Vector3, b: THREE.Vector3, r: number, col: number | RGB | ((p: THREE.Vector3) => RGB), seg = 8, sx = 1, sz = 1): void {
  const { m, len } = between(a, b);
  const g = new THREE.CapsuleGeometry(r, Math.max(0.001, len), 2, seg);
  g.scale(sx, 1, sz);
  batch.geo(g, col, m);
}

/* ───────────────────────── the body surface ───────────────────────── */

interface Section {
  z: number;
  bot: number;
  belt: number;
  b: number;
  dip: number;
  w: number;
  n: number;
  flare: number;
}

interface Shape {
  st: Style;
  L: number;
  H: number;
  hw: number;
  WB: number;
  R: number;
  ride: number;
  lift: number;
  zFront: number;
  archR: number;
  archTop: number;
  zOf(t: number): number;
  tOfZ(z: number): number;
  top(t: number): number;
  section(t: number): Section;
  /** Surface point (side +1 = left, −1 = right). */
  S(t: number, v: number, side: number, out?: THREE.Vector3): THREE.Vector3;
  /** Outward unit normal. */
  N(t: number, v: number, side: number, out?: THREE.Vector3): THREE.Vector3;
  /** 端面（前脸 / 车尾）在高度 y 处的 z。 */
  faceZ(front: boolean, y: number): number;
  frame: BodyFrame;
}

function makeShape(spec: CarSpec): Shape {
  const st = styleOf(spec);
  const H = spec.height;
  const hw = spec.width / 2;
  const WB = spec.wheelbase;
  const R = spec.wheelRadius;
  const ride = spec.rideHeight;
  // 车身长度：给了前后悬就按它（主角车，外形比物理尺寸短一点、前悬长），否则用车型长度。
  const L = st.ovh ? st.ovh[0] + WB + st.ovh[1] : spec.length;
  const over = L - WB;
  const zFront = st.ovh ? WB / 2 + st.ovh[0] : WB / 2 + over * st.front;
  const lift = Math.max(0, ride - 0.125);
  const archR = R + (st.archGap ?? ARCH_GAP);
  const archTop = R + archR;
  const zOf = (t: number): number => zFront - t * L;
  const tOfZ = (z: number): number => (zFront - z) / L;
  const kt = st.keys.map((k) => k[0]);
  const fTop = monotone(kt, st.keys.map((k) => k[1] * H + lift));
  const fW = monotone(kt, st.keys.map((k) => k[2]));
  const fN = monotone(kt, st.keys.map((k) => k[3]));
  const beltAbs = st.belt * H + lift;
  const halfF = spec.frontTrackHalf + SPACER_F;
  const halfR = spec.rearTrackHalf + SPACER_R;
  const flareF = Math.max(0.015, halfF + spec.frontTyreWidth / 2 + 0.02 - hw * (1 - TUCK)) * (st.flareK ?? 1);
  const flareR = Math.max(0.015, halfR + spec.rearTyreWidth / 2 + 0.02 - hw * (1 - TUCK)) * (st.flareK ?? 1);
  const [roundTF, roundMinF] = st.roundF ?? [0.055, 0.84];
  const [roundTR, roundMinR] = st.roundR ?? [0.055, 0.84];

  const planRound = (t: number): number => {
    const front = t < 0.5;
    const e = front ? t : 1 - t;
    const T0 = front ? roundTF : roundTR;
    const m = front ? roundMinF : roundMinR;
    if (e >= T0) return 1;
    const u = 1 - e / T0;
    return m + (1 - m) * Math.sqrt(Math.max(0, 1 - u * u));
  };

  const section = (t: number): Section => {
    const z = zOf(t);
    const top = fTop(t);
    const w = hw * fW(t) * planRound(t);
    const n = fN(t);
    let bot = ride;
    let flare = 0;
    let fen = -1;
    for (const [az, fl] of [
      [WB / 2, flareF],
      [-WB / 2, flareR],
    ] as const) {
      const dz = Math.abs(z - az);
      if (dz < archR) bot = Math.max(bot, R + Math.sqrt(archR * archR - dz * dz));
      const u = dz / (archR * 1.5);
      if (u < 1) flare = Math.max(flare, fl * (1 - u * u) * (1 - u * u));
      const uf = dz / (archR * 1.25);
      fen = Math.max(fen, archTop + 0.055 - 0.25 * uf * uf);
    }
    bot = Math.max(bot, ride + st.approach * smooth01(1 - t / 0.08), ride + st.depart * smooth01(1 - (1 - t) / 0.08));
    // 腰线：从 A 柱根往后慢慢抬高（现代掀背车的侧窗下沿往后上扬）。
    let rise = st.beltRise ? st.beltRise * smooth01((t - st.cowl) / (1 - st.cowl)) : 0;
    if (st.beltKink) rise += st.beltKink[2] * smooth01((t - st.beltKink[0]) / (st.beltKink[1] - st.beltKink[0]));
    const beltT = Math.min(beltAbs + rise, top - (st.edgeR ?? 0.075));
    const belt = softMax(beltT, fen, 0.04);
    const topEff = Math.max(top, belt + 0.045);
    return { z, bot: Math.min(bot, belt - 0.05), belt, b: topEff - belt, dip: topEff - top, w, n, flare };
  };

  // 前脸 / 车尾的倾斜：端面在高度 y 处往里收多少（端面底边不动，顶边收 rakeF / rakeR）。
  const yFaceB = [ride + st.approach, ride + st.depart];
  const yFaceT = [fTop(0), fTop(1)];
  const rakeAt = (front: boolean, y: number): number => {
    const k = front ? 0 : 1;
    const r = (front ? st.rakeF : st.rakeR) ?? 0;
    if (!r) return 0;
    return r * clamp((y - yFaceB[k]) / (yFaceT[k] - yFaceB[k]), 0, 1);
  };
  /** 端面在高度 y 处的 z（前脸 / 车尾）。 */
  const faceZ = (front: boolean, y: number): number => (front ? zFront - rakeAt(true, y) : zOf(1) + rakeAt(false, y));
  const RAKE_T = 0.05;
  const rakeZ = (t: number, y: number): number => {
    if (t < RAKE_T && st.rakeF) return -rakeAt(true, y) * (1 - t / RAKE_T) ** 2;
    if (t > 1 - RAKE_T && st.rakeR) return rakeAt(false, y) * (1 - (1 - t) / RAKE_T) ** 2;
    return 0;
  };

  const crease = st.crease ?? 0;
  const lowerX = (sc: Section, s: number): number =>
    sc.w * (s < 0.6 ? 1 - TUCK * ((0.6 - s) / 0.6) ** 2 : 1 - 0.015 * ((s - 0.6) / 0.4) ** 2) +
    sc.flare * (1 - Math.pow(s, 1.5)) +
    // 肩线：腰线下面一道窄的外凸棱（上沿陡、下沿缓），受光后是一条亮线。
    (crease ? crease * Math.exp(-(((s - 0.8) / (s < 0.8 ? 0.09 : 0.045)) ** 2)) : 0);

  const S = (t: number, v: number, side: number, out = new THREE.Vector3()): THREE.Vector3 => {
    const sc = section(clamp(t, 0, 1));
    const tc = clamp(t, 0, 1);
    if (v <= 1) {
      const s = clamp(v, 0, 1);
      const y = sc.bot + (sc.belt - sc.bot) * s;
      return out.set(side * lowerX(sc, s), y, sc.z + rakeZ(tc, y));
    }
    const phi = clamp((v - 1) * HALF_PI, 0, HALF_PI);
    const e = 2 / sc.n;
    // (Exactly 0 on the centre line so the two halves meet without a slit.)
    const C = phi >= HALF_PI - 1e-9 ? 0 : Math.pow(Math.max(0, Math.cos(phi)), e);
    const Sn = Math.pow(Math.sin(phi), e);
    const a = lowerX(sc, 1);
    const y = sc.belt + sc.b * Sn - sc.dip * (1 - C) * (1 - C);
    return out.set(side * a * C, y, sc.z + rakeZ(tc, y));
  };

  const _a = new THREE.Vector3();
  const _b = new THREE.Vector3();
  const _c = new THREE.Vector3();
  const _d = new THREE.Vector3();
  const N = (t: number, v: number, side: number, out = new THREE.Vector3()): THREE.Vector3 => {
    const et = 0.0015;
    const ev = 0.004;
    const t0 = clamp(t - et, 0, 1);
    const t1 = clamp(t + et, 0, 1);
    const v0 = clamp(v - ev, 0, 2);
    const v1 = clamp(v + ev, 0, 2);
    S(t1, v, 1, _a).sub(S(t0, v, 1, _b));
    S(t, v1, 1, _c).sub(S(t, v0, 1, _d));
    out.crossVectors(_a, _c);
    if (out.lengthSq() < 1e-14) out.set(0, 1, 0);
    out.normalize();
    out.x *= side;
    return out;
  };

  // The frame the crew and the cockpit rig are placed in.
  const cowlZ = zOf(st.cowl);
  const hoodTop = fTop(st.cowl);
  const roofTop = fTop((st.roofF + st.roofR) / 2);
  const dashTop = hoodTop - 0.015;
  const driverX = spec.width * 0.168;
  const wheel = V(driverX, dashTop - 0.01, cowlZ - 0.43);
  const eye = V(driverX - 0.02, roofTop - 0.23, wheel.z - 0.38);
  const floorY = ride + 0.04;
  const inset = (p: THREE.Vector3, t: number, v: number): THREE.Vector3 => p.addScaledVector(N(t, v, 1), -0.045);
  // 侧视镜：装在侧窗前角的腰线上，向外伸一截。
  const tMirror = st.cowl + st.sideStart * (st.roofF - st.cowl) + 0.012;
  const mBase = S(tMirror, vOfPhi(0.12), 1);
  const mArm = mBase.clone().addScaledVector(N(tMirror, vOfPhi(0.12), 1), 0.075).add(V(0, 0.03, 0));
  const mirrorHousing = mArm.clone().add(V(0.06, 0.03, -0.01));
  const mirrorGlass = mirrorHousing.clone().add(V(0, 0, -MIRROR_BOX.d / 2 - 0.002));
  const frame: BodyFrame = {
    hw,
    zFront,
    zTail: zOf(1),
    cowlZ,
    roofFZ: zOf(st.roofF),
    roofRZ: zOf(st.roofR),
    hoodTop,
    belt: beltAbs,
    roofTop,
    ride,
    lift,
    floorY,
    hipY: floorY + 0.13,
    seatZ: eye.z - 0.1,
    driverX,
    wheel,
    eye,
    aFoot: inset(S(st.cowl + 0.01, vOfPhi(PHI.rail), 1), st.cowl + 0.01, vOfPhi(PHI.rail)),
    aTop: inset(S(st.roofF - 0.004, vOfPhi(PHI.rail), 1), st.roofF - 0.004, vOfPhi(PHI.rail)),
    mirrorHousing,
    mirrorGlass,
    mirrorHalf: [MIRROR_BOX.w * 0.43, MIRROR_BOX.h * 0.36],
    screenFoot: S(st.cowl + 0.026 / L, 2, 1),
    screenTop: S(st.roofF - 0.026 / L, 2, 1),
    roofRearY: fTop(st.roofR),
    bPillarZ: zOf(st.roofF + st.bPillar * (st.roofR - st.roofF)),
  };

  return { st, L, H, hw, WB, R, ride, lift, zFront, archR, archTop, zOf, tOfZ, top: fTop, section, S, N, faceZ, frame };
}

const frameCache = new Map<string, BodyFrame>();
/** Body landmarks for a car (cached): the cockpit rig places its dash, wheel and eye from these. */
export const bodyFrame = (spec: CarSpec): BodyFrame => {
  let f = frameCache.get(spec.id);
  if (!f) {
    f = makeShape(spec).frame;
    frameCache.set(spec.id, f);
  }
  return f;
};

/* ───────────────────────── wheels ───────────────────────── */

function buildWheelGeos(R: number, tw: number, rimCol: number, spokes: number): { tyre: THREE.BufferGeometry; rim: THREE.BufferGeometry; rimR: number } {
  const hw = tw / 2;
  const rimR = R * 0.66;
  const tyre = new Batch();
  const prof: [number, number][] = [
    [rimR, -hw * 0.8],
    [rimR * 1.07, -hw * 0.95],
    [R * 0.8, -hw * 1.0],
    [R * 0.92, -hw * 0.96],
    [R * 0.975, -hw * 0.86],
    [R * 0.997, -hw * 0.66],
    [R, -hw * 0.25],
    [R, hw * 0.25],
    [R * 0.997, hw * 0.66],
    [R * 0.975, hw * 0.86],
    [R * 0.92, hw * 0.96],
    [R * 0.8, hw * 1.0],
    [rimR * 1.07, hw * 0.95],
    [rimR, hw * 0.8],
  ];
  const lathe = new THREE.LatheGeometry(prof.map(([r, y]) => new THREE.Vector2(r, y)), 20);
  lathe.rotateZ(-HALF_PI);
  const cTread = lin(TYRE_COLOR);
  const cWall = lin(0x2c2f35);
  tyre.geo(lathe, (p) => (Math.abs(p.x) > hw * 0.9 ? cWall : cTread));
  // Gravel tread: two staggered rows of chunky blocks.
  const blocks = Math.round((Math.PI * 2 * R) / 0.1);
  for (let row = 0; row < 2; row++) {
    for (let k = 0; k < blocks; k++) {
      const a = ((k + row * 0.5) / blocks) * Math.PI * 2;
      const q = eul(a, 0, 0);
      const p = V((row ? 1 : -1) * hw * 0.42, Math.cos(a) * (R + 0.004), Math.sin(a) * (R + 0.004));
      // (Box y = radial, z = along the tread.)
      const box = new THREE.BoxGeometry(hw * 0.7, 0.016, 0.05);
      tyre.geo(box, TYRE_COLOR, mat(p, q));
    }
  }

  // 胎侧：外侧一圈凸起的字（两段弧，浅灰），和胎唇一圈细线。
  {
    const cLetter = lin(0x585d66);
    const rL = R * 0.86;
    for (const arc0 of [0.35, Math.PI + 0.35]) {
      for (let k = 0; k < 11; k++) {
        const a = arc0 + k * 0.105;
        const w = k % 3 === 1 ? 0.016 : 0.022;
        tyre.geo(new THREE.BoxGeometry(0.006, 0.03, w), cLetter, mat(V(hw * 0.985, Math.cos(a) * rL, Math.sin(a) * rL), eul(a, 0, 0)));
      }
    }
    const bead = new THREE.TorusGeometry(rimR * 1.1, 0.005, 4, 28);
    bead.rotateY(HALF_PI);
    tyre.geo(bead, lin(0x3a3e45), mat(V(hw * 0.93, 0, 0)));
  }

  const rim = new Batch();
  const rc = lin(rimCol);
  const rDark: RGB = [rc[0] * 0.45, rc[1] * 0.45, rc[2] * 0.45];
  const axisX = eul(0, 0, -HALF_PI);
  // Barrel (seen through the spokes) and the outer lip.
  rim.geo(new THREE.CylinderGeometry(rimR * 0.98, rimR * 0.98, hw * 1.5, 20, 1, true), rDark, mat(V(-hw * 0.08, 0, 0), axisX));
  const lip = new THREE.TorusGeometry(rimR * 0.985, 0.013, 4, 20);
  lip.rotateY(HALF_PI);
  rim.geo(lip, rimCol, mat(V(hw * 0.74, 0, 0)));
  // Brake disc with its dark hat.
  rim.geo(new THREE.CylinderGeometry(rimR * 0.8, rimR * 0.8, 0.026, 22), 0x8d939c, mat(V(-hw * 0.02, 0, 0), axisX));
  rim.geo(new THREE.CylinderGeometry(rimR * 0.42, rimR * 0.42, 0.06, 12), 0x3a3f47, mat(V(hw * 0.05, 0, 0), axisX));
  const faceX = hw * 0.64;
  if (spokes > 0) {
    // 双辐：8 辐的轮毂做成 6 组双辐（参考视频里白色多辐轮毂），其余按辐数做单辐。辐条略带凹面：外端更靠外。
    const twin = spokes >= 8;
    const groups = twin ? 6 : spokes;
    const r0 = rimR * 0.27;
    const r1 = rimR * 0.95;
    const len = r1 - r0;
    for (let k = 0; k < groups; k++) {
      const a0 = (k / groups) * Math.PI * 2;
      for (const off of twin ? [-0.085, 0.085] : [0]) {
        const a = a0 + off;
        const g = new THREE.BoxGeometry(0.02, len, twin ? 0.024 : spokes > 6 ? 0.03 : 0.042);
        const q = eul(a, 0, 0).multiply(eul(0, 0, -0.1));
        const p = V(faceX - 0.004, Math.cos(a) * (r0 + len / 2), Math.sin(a) * (r0 + len / 2));
        rim.geo(g, rimCol, mat(p, q));
      }
      // 辐条根部的小三角加强块。
      if (twin) rim.geo(new THREE.BoxGeometry(0.018, rimR * 0.12, 0.05), rimCol, mat(V(faceX - 0.002, Math.cos(a0) * rimR * 0.33, Math.sin(a0) * rimR * 0.33), eul(a0, 0, 0)));
    }
  } else {
    // Vented dish.
    rim.geo(new THREE.CylinderGeometry(rimR * 0.94, rimR * 0.94, 0.02, 22), rimCol, mat(V(faceX - 0.01, 0, 0), axisX));
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      const c = new THREE.CircleGeometry(rimR * 0.13, 8);
      c.rotateY(HALF_PI);
      rim.geo(c, 0x0c0d10, mat(V(faceX + 0.002, Math.cos(a) * rimR * 0.62, Math.sin(a) * rimR * 0.62)));
    }
  }
  rim.geo(new THREE.CylinderGeometry(rimR * 0.27, rimR * 0.3, 0.05, 12), rimCol, mat(V(faceX, 0, 0), axisX));
  rim.geo(new THREE.CylinderGeometry(rimR * 0.1, rimR * 0.1, 0.06, 8), 0x1b1e24, mat(V(faceX + 0.006, 0, 0), axisX));
  for (let k = 0; k < 5; k++) {
    const a = (k / 5) * Math.PI * 2;
    rim.geo(new THREE.CylinderGeometry(0.009, 0.009, 0.06, 6), 0xd8dde3, mat(V(faceX + 0.004, Math.cos(a) * rimR * 0.18, Math.sin(a) * rimR * 0.18), axisX));
  }
  return { tyre: tyre.build(), rim: rim.build(), rimR };
}

/* ───────────────────────── dynamic parts (suspension, callipers) ───────────────────────── */

/** One mesh whose parts are moved every frame by rewriting their vertices (one draw call for all the links). */
class DynParts {
  readonly geo = new THREE.BufferGeometry();
  private readonly tpl: { pos: Float32Array; nor: Float32Array; off: number }[] = [];
  private pos!: Float32Array;
  private nor!: Float32Array;
  private total = 0;
  private readonly batch = new Batch();
  private readonly nm = new THREE.Matrix3();

  add(g: THREE.BufferGeometry, col: number | RGB): number {
    const ng = g.index ? g.toNonIndexed() : g;
    if (!ng.getAttribute('normal')) ng.computeVertexNormals();
    const pos = new Float32Array((ng.getAttribute('position') as THREE.BufferAttribute).array);
    const nor = new Float32Array((ng.getAttribute('normal') as THREE.BufferAttribute).array);
    this.tpl.push({ pos, nor, off: this.total });
    this.total += pos.length / 3;
    this.batch.geo(ng, col);
    if (ng !== g) g.dispose();
    return this.tpl.length - 1;
  }

  finish(): void {
    const built = this.batch.build();
    this.pos = (built.getAttribute('position') as THREE.BufferAttribute).array as Float32Array;
    this.nor = (built.getAttribute('normal') as THREE.BufferAttribute).array as Float32Array;
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('normal', new THREE.BufferAttribute(this.nor, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('color', built.getAttribute('color'));
    this.geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.5, 0), 3.2);
  }

  set(i: number, m: THREE.Matrix4): void {
    const t = this.tpl[i];
    const e = m.elements;
    this.nm.getNormalMatrix(m);
    const ne = this.nm.elements;
    const P = this.pos;
    const Nn = this.nor;
    const src = t.pos;
    const sn = t.nor;
    let o = t.off * 3;
    for (let k = 0; k < src.length; k += 3) {
      const x = src[k];
      const y = src[k + 1];
      const z = src[k + 2];
      P[o] = e[0] * x + e[4] * y + e[8] * z + e[12];
      P[o + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
      P[o + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
      const nx = sn[k];
      const ny = sn[k + 1];
      const nz = sn[k + 2];
      let ax = ne[0] * nx + ne[3] * ny + ne[6] * nz;
      let ay = ne[1] * nx + ne[4] * ny + ne[7] * nz;
      let az = ne[2] * nx + ne[5] * ny + ne[8] * nz;
      const l = Math.sqrt(ax * ax + ay * ay + az * az) || 1;
      ax /= l;
      ay /= l;
      az /= l;
      Nn[o] = ax;
      Nn[o + 1] = ay;
      Nn[o + 2] = az;
      o += 3;
    }
  }

  commit(): void {
    (this.geo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.getAttribute('normal') as THREE.BufferAttribute).needsUpdate = true;
  }
}

/* ───────────────────────── the builder ───────────────────────── */

export const buildCarMesh = (spec: CarSpec, primary: number, secondary: number, accent: number): CarView => {
  const sh = makeShape(spec);
  const { st, L, hw, WB, R, ride, archR, zOf, tOfZ, S, N, frame: F } = sh;
  const quality = visQuality();
  const rally = st.rally1 === true;
  const isHero = spec.id === 'jifeng';
  const carNum = CAR_NUMBERS[spec.id] ?? '37';

  const baseCol = isHero ? 0xf2f4f6 : primary;
  const tealCol = isHero ? 0x18a6a4 : accent;
  const coralCol = isHero ? 0xe84630 : secondary;
  const rimCol = isHero ? 0xf2f4f6 : st.rim;
  const cBase = lin(baseCol);
  const cLower = lin(st.twoTone ? secondary : baseCol);
  const cDark = lin(DARK_COLOR);
  const cSeam = lin(0x0a0b0e);
  const cTeal = lin(tealCol);
  const cCoral = lin(coralCol);
  const fw = 0.026 / L;

  const paint = new Batch();
  const trim = new Batch();
  const chrome = new Batch();
  const decal = new Batch();
  const lampF = new Batch();
  const lampR = new Batch();
  /** [特效 8] 尾灯灯组中心（车身坐标）。 */
  const tailPts: THREE.Vector3[] = [];
  const glass = new Batch();
  const interior = new Batch();
  const crew = new Batch();
  const mirrorLens = new Batch();
  const glowFront = new Batch();
  const glowRear = new Batch();

  /* ── station grid ── */
  const tB = st.roofF + st.bPillar * (st.roofR - st.roofF);
  const tS0 = st.cowl + st.sideStart * (st.roofF - st.cowl);
  const tS1 = st.sideEnd;
  const hasB = st.bPillar < 1 && tB < tS1 - 0.02;
  const fb = 0.018 / L;
  const tDoor0 = tOfZ(WB / 2 - archR - 0.035);
  const tRearArch = tOfZ(-WB / 2 + archR + 0.02);
  const doorEnd = st.doors === 4 ? Math.min(tRearArch, tS1 + 0.015) : hasB ? tB + fb : tS1 + 0.012;
  const boundaries = [
    0, 1, st.cowl, st.cowl + fw, st.roofF - fw, st.roofF, st.roofR, st.roofR + fw, st.deck - fw, st.deck,
    tS0, tS0 + fw, tS1 - fw, tS1, 0.004, 0.012, 0.024, 0.04, 0.996, 0.988, 0.976, 0.96,
  ];
  if (hasB) boundaries.push(tB - fb, tB + fb);
  const tset: number[] = [...boundaries];
  // 车身沿车长的分格（低画质粗一些）；现代车的车头车尾收圆，两端加密。
  const tStep = quality === 'low' ? 0.022 : 0.0145;
  for (let t = 0.05; t < 0.95; t += tStep) tset.push(t);
  if (rally) for (const t of [0.056, 0.064, 0.072, 0.082, 0.092, 0.935, 0.945, 0.955]) tset.push(t);
  for (const az of [WB / 2, -WB / 2]) {
    // (Finer round the arch so its edge is a clean curve.)
    for (let k = -6; k <= 6; k++) tset.push(tOfZ(az + (k / 6) * archR * 0.999));
  }
  tset.sort((a, b) => a - b);
  const bset = new Set(boundaries.map((b) => Math.round(b * 1e6)));
  const T: number[] = [];
  for (const t of tset) {
    if (t < 0 || t > 1) continue;
    const last = T[T.length - 1];
    if (last !== undefined && t - last < 0.0035) {
      // Keep the boundary of the two.
      if (bset.has(Math.round(t * 1e6))) T[T.length - 1] = t;
      continue;
    }
    T.push(t);
  }
  // 侧围的竖向分格：现代车在肩线（v≈0.8）附近加密，棱才是一条干净的亮线。
  const VS = rally ? [0, 0.05, 0.1, 0.18, 0.28, 0.4, 0.52, 0.63, 0.71, 0.76, 0.8, 0.84, 0.9, 0.95, 1] : [0, 0.07, 0.14, 0.28, 0.42, 0.56, 0.7, 0.84, 1];
  const PH = [0, PHI.g0, 0.3, 0.55, 0.78, PHI.g1, PHI.rail, PHI.a0, PHI.a1, 1.3, 1.42, 1.5, HALF_PI];
  const VV = [...VS, ...PH.slice(1).map(vOfPhi)];

  /* ── shell ── */
  type Cls = 'paint' | 'lower' | 'trim' | 'glass';
  const classify = (tm: number, vm: number): Cls => {
    const inT = (a: number, b: number): boolean => tm > a && tm < b;
    if (vm <= 1) {
      if (vm < (rally ? 0.1 : 0.07)) return 'trim';
      if (st.bumperBlack && (tm < 0.045 || tm > 0.955) && vm < 0.5) return 'trim';
      return st.twoTone && vm < 0.42 ? 'lower' : 'paint';
    }
    const phi = (vm - 1) * HALF_PI;
    // 现代车的 A 柱是黑色的（参考 v021 v066）。
    if (rally && phi >= PHI.rail && phi <= PHI.a0 && inT(st.cowl, st.roofF + fw)) return 'trim';
    if (phi > PHI.a0) {
      if (inT(st.cowl, st.roofF)) return phi > PHI.a1 && inT(st.cowl + fw, st.roofF - fw) ? 'glass' : 'trim';
      if (inT(st.roofR, st.deck)) return phi > PHI.a1 && inT(st.roofR + fw, st.deck - fw) ? 'glass' : 'trim';
      return 'paint';
    }
    // 现代掀背车的后窗更宽：往两侧多包一截（黑框在 0.55–0.78 rad）。
    if (rally && phi > 0.55 && inT(st.roofR, st.deck)) return phi > 0.78 && inT(st.roofR + fw, st.deck - fw) ? 'glass' : 'trim';
    if (phi < PHI.rail && inT(tS0, tS1)) {
      if (hasB && inT(tB - fb, tB + fb)) return 'trim';
      if (phi > PHI.g0 && phi < PHI.g1 && inT(tS0 + fw, tS1 - fw)) return 'glass';
      return 'trim';
    }
    return 'paint';
  };
  {
    const nT = T.length;
    const nV = VV.length;
    const P: THREE.Vector3[] = [];
    const Nm: THREE.Vector3[] = [];
    for (let i = 0; i < nT; i++) {
      for (let j = 0; j < nV; j++) {
        P.push(S(T[i], VV[j], 1));
        Nm.push(N(T[i], VV[j], 1));
      }
    }
    const tris: Record<Cls, Tris> = { paint: new Tris(), lower: new Tris(), trim: new Tris(), glass: new Tris() };
    const col: Record<Cls, RGB> = { paint: cBase, lower: cLower, trim: cDark, glass: [1, 1, 1] };
    const pv = new THREE.Vector3();
    const nv = new THREE.Vector3();
    for (const side of [1, -1]) {
      for (let i = 0; i < nT - 1; i++) {
        for (let j = 0; j < nV - 1; j++) {
          const cls = classify((T[i] + T[i + 1]) / 2, (VV[j] + VV[j + 1]) / 2);
          const out = tris[cls];
          const idx = [i * nV + j, (i + 1) * nV + j, (i + 1) * nV + j + 1, i * nV + j + 1];
          const order = side > 0 ? [0, 1, 2, 0, 2, 3] : [0, 3, 2, 0, 2, 1];
          for (const k of order) {
            const p = P[idx[k]];
            const n = Nm[idx[k]];
            pv.set(p.x * side, p.y, p.z);
            nv.set(n.x * side, n.y, n.z);
            if (cls === 'glass') pv.addScaledVector(nv, -0.006);
            out.vert(pv, nv, col[cls]);
          }
        }
      }
    }
    paint.raw(tris.paint);
    paint.raw(tris.lower);
    trim.raw(tris.trim);
    glass.raw(tris.glass);

    // Nose and tail faces: a ladder across the end section, bumper part black on the 80s cars.
    const capSoup = new Soup();
    const capTrim = new Soup();
    for (const front of [true, false]) {
      const t = front ? 0 : 1;
      const i = front ? 0 : nT - 1;
      const sc = sh.section(t);
      const bumperTop = sc.bot + (sc.belt - sc.bot) * 0.5;
      for (let j = 0; j < nV - 1; j++) {
        const a = P[i * nV + j];
        const b = P[i * nV + j + 1];
        const pL0 = V(a.x, a.y, a.z);
        const pR0 = V(-a.x, a.y, a.z);
        const pL1 = V(b.x, b.y, b.z);
        const pR1 = V(-b.x, b.y, b.z);
        const black = st.bumperBlack && (a.y + b.y) / 2 < bumperTop;
        const target = black || j === 0 ? capTrim : capSoup;
        const c = black || j === 0 ? cDark : VV[j] < 0.42 ? cLower : cBase;
        if (front) target.quad(pR0, pL0, pL1, pR1, c);
        else target.quad(pL0, pR0, pR1, pL1, c);
      }
    }
    paint.soup(capSoup);
    trim.soup(capTrim);

    // Interior skin seen through the glass: door cards and the headliner (inside faces, dark).
    const inner = new Tris();
    const cInner = lin(0x23262d);
    for (const side of [1, -1]) {
      for (let i0 = 0; i0 < nT - 1; i0 += 3) {
        const i1 = Math.min(nT - 1, i0 + 3);
        const tm = (T[i0] + T[i1]) / 2;
        if (tm < st.cowl || tm > Math.max(st.deck, tS1 + 0.02)) continue;
        for (let j = 0; j < nV - 1; j++) {
          const vm = (VV[j] + VV[j + 1]) / 2;
          const phi = vm > 1 ? (vm - 1) * HALF_PI : -1;
          const door = vm > 0.1 && phi < PHI.g0 + 0.02;
          const roof = phi > PHI.rail - 0.05 && tm > st.roofF - 0.01 && tm < st.roofR + 0.01;
          if (!door && !roof) continue;
          const idx = [i0 * nV + j, i1 * nV + j, i1 * nV + j + 1, i0 * nV + j + 1];
          const order = side > 0 ? [0, 3, 2, 0, 2, 1] : [0, 1, 2, 0, 2, 3];
          for (const k of order) {
            const p = P[idx[k]];
            const n = Nm[idx[k]];
            nv.set(-n.x * side, -n.y, -n.z);
            pv.set(p.x * side, p.y, p.z).addScaledVector(nv, 0.03);
            inner.vert(pv, nv, cInner);
          }
        }
      }
    }
    interior.raw(inner);
  }

  /* ── surface overlays: seams, patches, decals ── */
  const _p = new THREE.Vector3();
  const _n = new THREE.Vector3();
  const _e = new THREE.Vector3();
  /** A thin dark line on the surface along v (t fixed) or along t (v fixed). */
  const seam = (side: number, fixed: 't' | 'v', at: number, from: number, to: number, steps: number, target: Tris, c = cSeam, width = 0.0035, lift = 0.0022): void => {
    const pts: THREE.Vector3[] = [];
    const nrm: THREE.Vector3[] = [];
    const wid: THREE.Vector3[] = [];
    for (let k = 0; k <= steps; k++) {
      const x = from + ((to - from) * k) / steps;
      const t = fixed === 't' ? at : x;
      const v = fixed === 't' ? x : at;
      S(t, v, side, _p);
      N(t, v, side, _n);
      // Across the line: the direction of the other parameter.
      if (fixed === 't') S(t + 0.002, v, side, _e).sub(S(t - 0.002, v, side));
      else S(t, v + 0.01, side, _e).sub(S(t, v - 0.01, side));
      _e.addScaledVector(_n, -_e.dot(_n)).normalize().multiplyScalar(width);
      pts.push(_p.clone().addScaledVector(_n, lift));
      nrm.push(_n.clone());
      wid.push(_e.clone());
    }
    for (let k = 0; k < steps; k++) {
      const a0 = pts[k].clone().sub(wid[k]);
      const a1 = pts[k].clone().add(wid[k]);
      const b0 = pts[k + 1].clone().sub(wid[k + 1]);
      const b1 = pts[k + 1].clone().add(wid[k + 1]);
      facingQuad(target, a0, a1, b1, b0, nrm[k], nrm[k + 1], c);
    }
  };
  /** A grid patch of the surface lifted along its normal: a coloured panel or a textured decal. */
  const patch = (
    side: number,
    t0: number,
    t1: number,
    v0: number,
    v1: number,
    nu: number,
    nv: number,
    lift: number,
    target: Tris,
    c: RGB,
    uvFn?: (fu: number, fv: number, p: THREE.Vector3, t: number) => [number, number],
  ): void => {
    const pts: THREE.Vector3[] = [];
    const nrm: THREE.Vector3[] = [];
    const uvs: [number, number][] = [];
    for (let a = 0; a <= nu; a++) {
      for (let b = 0; b <= nv; b++) {
        const t = t0 + ((t1 - t0) * a) / nu;
        const v = v0 + ((v1 - v0) * b) / nv;
        const n = N(t, v, side);
        const sp = S(t, v, side);
        uvs.push(uvFn ? uvFn(a / nu, b / nv, sp, t) : [0, 0]);
        pts.push(sp.addScaledVector(n, lift));
        nrm.push(n);
      }
    }
    for (let a = 0; a < nu; a++) {
      for (let b = 0; b < nv; b++) {
        const k = [a * (nv + 1) + b, (a + 1) * (nv + 1) + b, (a + 1) * (nv + 1) + b + 1, a * (nv + 1) + b + 1];
        facingQuadUv(target, k.map((i) => pts[i]), k.map((i) => nrm[i]), c, k.map((i) => uvs[i]));
      }
    }
  };

  const seams = new Tris();
  const vBelt = 1;
  for (const side of [1, -1]) {
    // Doors: front edge behind the front arch, rear edge at the B pillar or the end of the long door; a sill line.
    const doorEdges = st.doors === 4 ? [tDoor0, tB, doorEnd] : [tDoor0, doorEnd];
    for (const te of doorEdges) seam(side, 't', te, 0.075, vBelt + 0.02, 6, seams);
    seam(side, 'v', 0.075, tDoor0, doorEnd, 16, seams);
    // Door handles: a dark recess under the belt at the rear of each door.
    for (let d = 0; d < doorEdges.length - 1; d++) {
      const te = doorEdges[d + 1] - 0.03;
      patch(side, te - 0.035, te, 0.86, 0.91, 2, 1, 0.0025, seams, lin(0x2a2e36));
    }
    // Hood shut lines along the wings and across the nose; boot / hatch lines at the tail.
    seam(side, 'v', vOfPhi(0.5), 0.02, st.cowl - 0.004, 18, seams);
    seam(side, 'v', vOfPhi(0.5), Math.min(1, st.deck + 0.004), 0.985, 8, seams);
  }
  seamAcross(0.02, vOfPhi(0.5));
  seamAcross(st.cowl - 0.004, vOfPhi(0.5));
  seamAcross(0.985, vOfPhi(0.5));
  function seamAcross(t: number, vFrom: number): void {
    for (const side of [1, -1]) seam(side, 't', t, vFrom, 2, 6, seams);
  }
  trim.raw(seams);

  /* ── livery decals (one atlas) ── */
  const atlas = getLiveryAtlas(carNum, toCssHex(tealCol), toCssHex(coralCol), toCssHex(DARK_COLOR), '#f8fafc', quality === 'high' ? 2 : 1, carAniso(), rally ? 'rally1' : 'classic');
  const dec = new Tris();
  const white: RGB = [1, 1, 1];
  const uvMap = (name: LiveryRect, flipU = false) => {
    const [u0, v0, u1, v1] = liveryUv(name);
    return (fu: number, fv: number): [number, number] => [u0 + (u1 - u0) * (flipU ? 1 - fu : fu), v0 + (v1 - v0) * fv];
  };
  {
    // Doors (between the arches).
    // 主角车：侧面拉花从前轴一直贴到车尾前（z 1.265 → −1.5，和 getLiveryAtlas 的 rally1 布局对应），斜条能从前翼子板画到后翼子板。
    const d0 = rally ? tOfZ(WB / 2) : tOfZ(WB / 2 - archR - 0.02);
    const d1 = rally ? tOfZ(-1.5) : tOfZ(-WB / 2 + archR + 0.02);
    // （现代车侧面有肩线，贴花竖向要多分几格才贴得住曲面。）
    const dv = rally ? 12 : 4;
    patch(1, d0, d1, rally ? 0.11 : 0.1, 0.97, rally ? 36 : 14, dv, 0.004, dec, white, uvMap('sideL'));
    patch(-1, d0, d1, rally ? 0.11 : 0.1, 0.97, rally ? 36 : 14, dv, 0.004, dec, white, uvMap('sideR', true));
    // Roof number (front of the roof = top of the picture; +x = left of the picture).
    const r0 = st.roofF + 3 * fw;
    const r1 = st.roofR - 3 * fw;
    if (r1 > r0) {
      const [u0, v0, u1, v1] = liveryUv('roof');
      const half = Math.abs(S((r0 + r1) / 2, vOfPhi(PHI.a1), 1).x);
      for (const side of [1, -1]) {
        // (u from the real x across the roof, so the number is not stretched by the curve of the section.)
        patch(side, r0, r1, vOfPhi(PHI.a1), 2, 4, 5, 0.004, dec, white, (fu, _fv, p) => [u0 + (u1 - u0) * clamp(0.5 - (0.5 * p.x) / half, 0, 1), v1 - (v1 - v0) * fu]);
      }
    }
    // Hood stripes.
    {
      const [u0, v0, u1, v1] = liveryUv('hood');
      const h0 = 0.05;
      const h1 = st.cowl - 0.012;
      for (const side of [1, -1]) {
        patch(side, h0, h1, vOfPhi(0.95), 2, 6, 5, 0.004, dec, white, (fu, _fv, p) => [u0 + (u1 - u0) * clamp(0.5 - (0.5 * p.x) / (hw * 0.86), 0.01, 0.99), v1 - (v1 - v0) * fu]);
      }
    }
    // Windscreen banner across the top of the glass.
    {
      const [u0, v0, u1, v1] = liveryUv('banner');
      const b1 = st.roofF - fw;
      const b0 = b1 - (st.roofF - st.cowl) * 0.17;
      for (const side of [1, -1]) {
        // (Read from the front: the car's left (+x) is the right of the banner.)
        patch(side, b0, b1, vOfPhi(PHI.a1), 2, 2, 5, -0.003, dec, white, (fu, _fv, p, t) => [
          u0 + (u1 - u0) * clamp(0.5 + (0.5 * p.x) / Math.abs(S(t, vOfPhi(PHI.a1), 1).x), 0, 1),
          v0 + (v1 - v0) * fu,
        ]);
      }
    }
    // Number sticker on the rear quarter glass.
    if (st.quarterNum && hasB) {
      const q0 = tB + fb + fw;
      const q1 = tS1 - 2 * fw;
      if (q1 > q0 + 0.01) {
        patch(1, q0, q1, vOfPhi(0.28), vOfPhi(0.82), 2, 2, -0.003, dec, white, uvMap('quarter'));
        patch(-1, q0, q1, vOfPhi(0.28), vOfPhi(0.82), 2, 2, -0.003, dec, white, uvMap('quarter', true));
      }
    }
  }

  /* ── front and rear faces ── */
  const nose = sh.section(0);
  const tail = sh.section(1);
  const zN = nose.z + 0.004;
  const zT = tail.z - 0.004;
  const capHalf = (front: boolean, y: number): number => {
    // Half width of the end face at height y (scan up the side of the end section).
    const t = front ? 0 : 1;
    let best = 0;
    for (let k = 0; k <= 40; k++) {
      const p = S(t, (k / 40) * 2, 1);
      if (p.y >= y - 0.02 && p.y <= y + 0.02) best = Math.max(best, p.x);
    }
    return best || hw * 0.8;
  };
  const tr = new Soup();
  const ch = new Soup();
  const lf = new Soup();
  const lr = new Soup();
  const pnt = new Soup();
  const box = (s: Soup, c: THREE.Vector3, hx: number, hy: number, hz: number, col: RGB, yaw = 0): void => s.box(c, hx, hy, hz, yaw, col);
  /** Flat rectangle facing +z (front) or −z (rear). */
  const rect = (s: Soup, front: boolean, x0: number, x1: number, y0: number, y1: number, z: number, col: RGB): void => {
    if (front) s.quad(V(x0, y0, z), V(x1, y0, z), V(x1, y1, z), V(x0, y1, z), col);
    else s.quad(V(x1, y0, z), V(x0, y0, z), V(x0, y1, z), V(x1, y1, z), col);
  };
  const disc = (b: Batch, front: boolean, x: number, y: number, z: number, r: number, col: number | RGB, seg = 16): void => {
    const g = new THREE.CircleGeometry(r, seg);
    if (!front) g.rotateY(Math.PI);
    b.geo(g, col, mat(V(x, y, z)));
  };
  const roundedRect = (w: number, h: number, r: number): THREE.Shape => {
    const s = new THREE.Shape();
    const x = -w / 2;
    const y = -h / 2;
    s.moveTo(x + r, y);
    s.lineTo(x + w - r, y);
    s.quadraticCurveTo(x + w, y, x + w, y + r);
    s.lineTo(x + w, y + h - r);
    s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    s.lineTo(x + r, y + h);
    s.quadraticCurveTo(x, y + h, x, y + h - r);
    s.lineTo(x, y + r);
    s.quadraticCurveTo(x, y, x + r, y);
    return s;
  };
  /** A bumper bar: a rounded slab across the end face, bevelled. */
  const bumperBar = (front: boolean, y0: number, y1: number, halfW: number, depth: number, col: RGB, target: Batch): void => {
    const g = new THREE.ExtrudeGeometry(roundedRect(halfW * 2, y1 - y0, Math.min(0.04, (y1 - y0) * 0.45)), {
      depth,
      bevelEnabled: true,
      bevelThickness: 0.018,
      bevelSize: 0.014,
      bevelSegments: 2,
      curveSegments: 4,
    });
    const z0 = front ? zN - depth * 0.55 : zT + depth * 0.55;
    if (!front) g.rotateY(Math.PI);
    target.geo(g, col, mat(V(0, (y0 + y1) / 2, z0)));
  };

  /** 端面上的点：横向 x、高度 y，沿端面往外 off 米（前脸朝 +z，车尾朝 −z）。端面是倾斜的平面（rakeF / rakeR）。 */
  const fpt = (front: boolean, x: number, y: number, off = 0): THREE.Vector3 => V(x, y, sh.faceZ(front, y) + (front ? off : -off));
  /** 端面上的凸多边形（x-y 坐标），自动按朝外的方向绕序，扇形三角化。 */
  const fpoly = (s: Soup, front: boolean, pts: [number, number][], off: number, col: RGB): void => {
    let area = 0;
    for (let k = 0; k < pts.length; k++) {
      const [x0, y0] = pts[k];
      const [x1, y1] = pts[(k + 1) % pts.length];
      area += x0 * y1 - x1 * y0;
    }
    // 从车外看逆时针：前脸（朝 +z，+x 在右）要求面积为正，车尾（朝 −z，+x 在左）要求面积为负。
    const ccw = front ? area > 0 : area < 0;
    const P = (ccw ? pts : [...pts].reverse()).map(([x, y]) => fpt(front, x, y, off));
    for (let k = 1; k < P.length - 1; k++) s.tri(P[0], P[k], P[k + 1], col);
  };
  /** 端面上一条有宽度的直线段（两端点 x-y，宽 w）。 */
  const fstrip = (s: Soup, front: boolean, a: [number, number], b: [number, number], w: number, off: number, col: RGB): void => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l = Math.hypot(dx, dy) || 1;
    const nx = (-dy / l) * (w / 2);
    const ny = (dx / l) * (w / 2);
    fpoly(s, front, [[a[0] - nx, a[1] - ny], [b[0] - nx, b[1] - ny], [b[0] + nx, b[1] + ny], [a[0] + nx, a[1] + ny]], off, col);
  };
  const cGrille = lin(0x0a0b0e);
  const vOf0 = (sc: Section, y: number): number => clamp((y - sc.bot) / (sc.belt - sc.bot), 0, 1);
  const cGrilleBar = lin(0x262a32);

  // Front.
  if (rally) {
    /* 现代拉力车的前脸（参考 v000.5 v021 v045 v066）：整个前脸往后倒；下面一整块梯形黑格栅（横条），两侧黑色进气口，
       中间两道红色斜条；上沿两只细长上挑的 LED 灯眼（白色日行灯条，外端琥珀色）；青绿下唇往前伸；四颗射灯压在格栅上沿。 */
    const yB = nose.bot;
    const yTop = sh.top(0);
    const h0 = yTop - yB;
    const xcAt = (y: number): number => capHalf(true, y);
    const PODS_R = 0.096;
    const PODS_HALF = PODS_R * 2.12 * (st.pods / 2 - 0.5) + PODS_R;
    // 下唇。
    {
      const xl = xcAt(yB + 0.03) * 1.02;
      const g = new THREE.ExtrudeGeometry(roundedRect(xl * 2, 0.028, 0.012), { depth: 0.1, bevelEnabled: false, curveSegments: 3 });
      trim.geo(g, cTeal, mat(V(0, yB + 0.004, sh.faceZ(true, yB) - 0.035)));
      // 下唇下面一条黑色底板。
      box(tr, V(0, yB - 0.012, sh.faceZ(true, yB) - 0.02), xl * 0.94, 0.008, 0.07, cDark);
    }
    // 格栅：梯形，下宽上窄。
    const yG0 = yB + 0.035;
    const yG1 = yB + h0 * 0.58;
    const xg0 = xcAt(yG0 + 0.03) * 0.93;
    const xg1 = xcAt(yG1) * 0.88;
    fpoly(tr, true, [[-xg0, yG0], [xg0, yG0], [xg1, yG1], [-xg1, yG1]], 0.004, cGrille);
    const xAt = (y: number, k = 1): number => (xg0 + ((xg1 - xg0) * (y - yG0)) / (yG1 - yG0)) * k;
    for (let k = 1; k < 9; k++) {
      const y = yG0 + ((yG1 - yG0) * k) / 9;
      const xw = xAt(y, 0.6);
      fpoly(tr, true, [[-xw, y - 0.0045], [xw, y - 0.0045], [xw, y + 0.0045], [-xw, y + 0.0045]], 0.008, cGrilleBar);
    }
    for (const sd of [1, -1]) {
      // 中格栅和两侧进气口之间的分隔条（斜着往外下方，深灰）。
      const fa: [number, number] = [sd * xAt(yG1 - 0.02, 0.64), yG1 - 0.01];
      const fb: [number, number] = [sd * xAt(yG0 + 0.05, 0.7), yG0 + 0.02];
      fstrip(tr, true, fa, fb, 0.04, 0.01, lin(0x30343c));
      // 进气口里的竖向导流片。
      for (let k = 1; k < 4; k++) {
        const f = 0.7 + k * 0.075;
        fstrip(tr, true, [sd * xAt(yG1 - 0.04, f), yG1 - 0.04], [sd * xAt(yG0 + 0.03, f), yG0 + 0.03], 0.008, 0.009, cGrilleBar);
      }
      // 红色斜条：上端靠里、下端靠外。
      fstrip(tr, true, [sd * xAt(yG1, 0.34), yG1 - 0.012], [sd * xAt(yG0, 0.47), yG0 + 0.045], 0.024, 0.012, cCoral);
    }
    // LED 灯眼（参考 v021 v066）：深色灯壳细长、外端上挑，上沿一条粗的白色日行灯条，内端往下一个小钩，外端一点琥珀色；
    // 灯壳和灯条在前脸外沿不停，顺着车身表面包到翼子板侧面（往后约 0.33 m，继续往上挑）。灯是 HDR 亮度，泛光能抓到。
    {
      const yL = yG1 + 0.004;
      const lift = 0.05;
      const hgt = 0.075;
      for (const sd of [1, -1]) {
        // 灯眼内端贴着最外侧射灯的外沿。
        const xi = Math.max(xAt(yG1, 0.5), PODS_HALF + 0.01);
        const xo = xcAt(yL + lift + hgt * 0.5) * 0.995;
        fpoly(tr, true, [[sd * xi, yL], [sd * xo, yL + lift], [sd * xo, yL + lift + hgt * 0.62], [sd * xi, yL + hgt]], 0.006, cGrille);
        // 白色日行灯条（沿灯壳上沿，粗）。
        const dTop = yL + lift + hgt * 0.62 - 0.014;
        fstrip(lf, true, [sd * (xi + 0.012), yL + hgt - 0.015], [sd * xo, dTop], 0.032, 0.009, lin(0xffffff));
        // 内端的小钩。
        fstrip(lf, true, [sd * (xi + 0.014), yL + hgt - 0.015], [sd * (xi + 0.04), yL + 0.008], 0.018, 0.009, lin(0xffffff));
        // 投射透镜。
        for (const f of [0.4, 0.62]) {
          const x = xi + (xo - xi) * f;
          const y = yL + lift * f + 0.022;
          fpoly(ch, true, [[sd * (x - 0.02), y - 0.014], [sd * (x + 0.02), y - 0.014], [sd * (x + 0.02), y + 0.014], [sd * (x - 0.02), y + 0.014]], 0.008, lin(0x9aa4b2));
        }
        glowFront.geo(new THREE.PlaneGeometry((xo - xi) * 1.6, 0.14), 0xffffff, mat(fpt(true, (sd * (xi + xo)) / 2, yL + 0.05, 0.035)));
        // 包到侧面：在车身表面上沿 t 往后铺一条灯壳带和一条白灯条（高度接着前脸外端，继续往上挑）。
        const wrapT = 0.085;
        const N_W = 8;
        const housing: THREE.Vector3[][] = [];
        const led: THREE.Vector3[][] = [];
        const amber: THREE.Vector3[][] = [];
        for (let k = 0; k <= N_W; k++) {
          const t = (wrapT * k) / N_W;
          const sc = sh.section(t);
          const vOf = (y: number): number => clamp((y - sc.bot) / (sc.belt - sc.bot), 0, 1);
          const up = 0.035 * (k / N_W);
          const yLo = yL + lift + up;
          const yHi = yL + lift + hgt * 0.62 + up;
          const at = (y: number, off: number): THREE.Vector3 => {
            const v = vOf(y);
            return S(t, v, sd).addScaledVector(N(t, v, sd), off);
          };
          // 往后越来越细（尖的灯眼尾巴）。
          const taper = 1 - 0.55 * (k / N_W);
          const ym = (yLo + yHi) / 2;
          housing.push([at(ym - ((yHi - yLo) / 2) * taper, 0.005), at(ym + ((yHi - yLo) / 2) * taper, 0.005)]);
          const yd = yHi - 0.016 * taper;
          led.push([at(yd - 0.016 * taper, 0.008), at(yd + 0.016 * taper, 0.008)]);
          if (k <= 2) amber.push([at(yLo + 0.004, 0.008), at(yLo + 0.016, 0.008)]);
        }
        const ribbon = (soup: Soup, rows: THREE.Vector3[][], col: RGB): void => {
          for (let k = 0; k < rows.length - 1; k++) {
            const [a0, a1] = rows[k];
            const [b0, b1] = rows[k + 1];
            // 从车外看逆时针：左侧（sd = 1）t 往后是 −z。两面都画，免得绕序算错。
            soup.quad(a0, b0, b1, a1, col);
            soup.quad(a0, a1, b1, b0, col);
          }
        };
        ribbon(tr, housing, cGrille);
        ribbon(lf, led, lin(0xffffff));
        ribbon(lf, amber, lin(0xf59d2a));
        const side = S(wrapT * 0.5, vOf0(sh.section(wrapT * 0.5), yL + lift + 0.04), sd);
        const gq = new THREE.PlaneGeometry(0.4, 0.12);
        gq.rotateY(sd * HALF_PI);
        glowFront.geo(gq, 0xffffff, mat(side.add(V(sd * 0.03, 0, 0))));
      }
    }
    // 牵引钩。
    trim.geo(new THREE.TorusGeometry(0.034, 0.01, 6, 14), cCoral, mat(fpt(true, xg0 * 0.5, yG0 + 0.03, 0.05)));
    // 机盖销。
    for (const sd of [1, -1]) chrome.geo(new THREE.CylinderGeometry(0.012, 0.012, 0.012, 8), 0xdce3eb, mat(S(0.06, vOfPhi(1.1), sd).add(V(0, 0.004, 0))));
    // 四颗射灯：压在格栅上沿、机盖前缘前面，下面一根黑色横梁。
    {
      const podR = PODS_R;
      const gap = podR * 2.12;
      // 射灯中心略高于灯眼中线（参考 v021）。
      const yP = yG1 + 0.085;
      const zP = sh.faceZ(true, yP) + 0.075;
      box(tr, V(0, yP - podR * 0.62, zP - 0.035), gap * st.pods * 0.5, 0.014, 0.035, cDark);
      for (let k = 0; k < st.pods; k++) {
        const x = (k - (st.pods - 1) / 2) * gap;
        const body = new THREE.CylinderGeometry(podR, podR * 0.82, 0.13, 16, 1, false);
        body.rotateX(HALF_PI);
        trim.geo(body, DARK_COLOR, mat(V(x, yP, zP)));
        const ring = new THREE.TorusGeometry(podR * 0.95, 0.011, 4, 16);
        chrome.geo(ring, 0x2d323b, mat(V(x, yP, zP + 0.066)));
        disc(lampF, true, x, yP, zP + 0.068, podR * 0.88, 0xffffff, 20);
        glowFront.geo(new THREE.PlaneGeometry(podR * 4.6, podR * 4.6), 0xffffff, mat(V(x, yP, zP + 0.085)));
        box(tr, V(x, yP, zP + 0.072), podR * 0.85, 0.005, 0.003, lin(0x2a2e35));
      }
    }
  } else {
    const yB = nose.bot;
    const yTop = nose.belt + nose.b - nose.dip;
    const h0 = yTop - yB;
    const xc = capHalf(true, yB + h0 * 0.55);
    const yBump = yB + h0 * 0.36;
    const lampY0 = yB + h0 * 0.54;
    const lampY1 = yB + h0 * 0.82;
    // Bumper, intake, splitter.
    bumperBar(true, yB + h0 * 0.06, yBump, xc * 0.96, 0.06, st.bumperBlack ? cDark : cBase, st.bumperBlack ? trim : paint);
    rect(tr, true, -xc * 0.42, xc * 0.42, yB + h0 * 0.1, yBump - h0 * 0.06, zN + 0.052, lin(0x0c0d10));
    for (let k = 0; k < 3; k++) box(tr, V(0, yB + h0 * (0.14 + k * 0.06), zN + 0.056), xc * 0.4, 0.006, 0.006, lin(0x343943));
    box(tr, V(0, yB + 0.012, zN + 0.03), xc * 0.98, 0.011, 0.07, cTeal);
    // 主角车：参考视频里的前脸是一整块黑色大格栅，两道红色斜条，青绿下唇。
    if (isHero) {
      rect(tr, true, -xc * 0.86, xc * 0.86, yB + h0 * 0.08, lampY0 - 0.012, zN + 0.062, lin(0x0b0c0f));
      for (let k = 0; k < 7; k++) box(tr, V(0, yB + h0 * (0.12 + k * 0.058), zN + 0.066), xc * 0.84, 0.0055, 0.006, lin(0x2a2f37));
      for (const sd of [1, -1]) {
        trim.geo(new THREE.BoxGeometry(0.022, h0 * 0.42, 0.012), cCoral, mat(V(sd * xc * 0.42, yB + h0 * 0.3, zN + 0.072), eul(0, 0, sd * 0.42)));
      }
    }
    // Grille between the lamps.
    const gW = st.lamps === 'popup' ? xc * 0.6 : xc * 0.36;
    rect(tr, true, -gW, gW, yBump + h0 * 0.04, lampY1, zN + 0.002, lin(0x0c0d10));
    for (let k = 0; k < 4; k++) box(tr, V(0, yBump + h0 * (0.09 + k * 0.1), zN + 0.006), gW * 0.96, 0.007, 0.006, lin(0x30353e));
    box(ch, V(0, lampY1 + 0.004, zN + 0.004), gW, 0.006, 0.006, lin(0xdce3eb));
    // Lamps.
    const lampW = (xc * 0.92 - gW) / 2;
    for (const side of [1, -1]) {
      const cx = side * (gW + lampW + xc * 0.02);
      if (st.lamps !== 'popup') glowFront.geo(new THREE.PlaneGeometry(lampW * 2.8, (lampY1 - lampY0) * 2.6), 0xffffff, mat(V(cx, (lampY0 + lampY1) / 2, zN + 0.03)));
      if (st.lamps === 'rect') {
        rect(ch, true, cx - lampW, cx + lampW, lampY0, lampY1, zN + 0.002, lin(0xc9d0d8));
        rect(lf, true, cx - lampW * 0.9, cx + lampW * 0.9, lampY0 + 0.012, lampY1 - 0.012, zN + 0.005, lin(0xfff3d6));
        rect(tr, true, cx - lampW * 0.05, cx + lampW * 0.05, lampY0 + 0.012, lampY1 - 0.012, zN + 0.007, lin(0x8e959f));
      } else if (st.lamps === 'round') {
        for (const k of [-0.5, 0.5]) {
          disc(chrome, true, cx + k * lampW, (lampY0 + lampY1) / 2, zN + 0.002, (lampY1 - lampY0) * 0.55, 0xc9d0d8, 16);
          disc(lampF, true, cx + k * lampW, (lampY0 + lampY1) / 2, zN + 0.006, (lampY1 - lampY0) * 0.44, 0xfff3d6, 16);
        }
      } else if (st.lamps === 'slim') {
        rect(tr, true, cx - lampW, cx + lampW, lampY0, lampY1, zN + 0.002, lin(0x0c0d10));
        rect(lf, true, cx - lampW * 0.94, cx + lampW * 0.94, lampY1 - (lampY1 - lampY0) * 0.42, lampY1 - 0.01, zN + 0.006, lin(0xfff3d6));
        rect(lf, true, cx - lampW * 0.94, cx - lampW * 0.6, lampY0 + 0.01, lampY1 - 0.01, zN + 0.006, lin(0xfff3d6));
      } else {
        // Pop-ups closed: a slim lamp slot in the bumper top, the flaps are seams on the hood.
        rect(lf, true, cx - lampW * 0.9, cx + lampW * 0.9, lampY0 - 0.01, lampY0 + 0.025, zN + 0.004, lin(0xfff3d6));
      }
      // Amber indicator at the outer corner.
      rect(lf, true, side > 0 ? cx + lampW * 0.55 : cx - lampW * 1.0, side > 0 ? cx + lampW * 1.0 : cx - lampW * 0.55, yBump + 0.012, yBump + 0.042, zN + 0.008, lin(0xf59d2a));
      // Tow hook on the bumper.
      if (side > 0) {
        const tor = new THREE.TorusGeometry(0.034, 0.01, 6, 14);
        trim.geo(tor, cCoral, mat(V(xc * 0.62, yB + h0 * 0.16, zN + 0.075)));
      }
      // Bonnet pins.
      chrome.geo(new THREE.CylinderGeometry(0.012, 0.012, 0.012, 8), 0xdce3eb, mat(S(0.05, vOfPhi(1.1), side).add(V(0, 0.004, 0))));
    }
    // Lamp pods on a bar over the nose.
    if (st.pods > 0) {
      const podR = st.pods > 2 ? 0.098 : 0.12;
      const gap = podR * 2.15;
      const zP = zOf(0.025) + 0.05;
      const yP = sh.top(0.03) + podR * 0.75;
      box(tr, V(0, yP - podR * 0.55, zP - 0.03), gap * st.pods * 0.5, 0.014, 0.025, cDark);
      for (let k = 0; k < st.pods; k++) {
        const x = (k - (st.pods - 1) / 2) * gap;
        const body = new THREE.CylinderGeometry(podR, podR * 0.82, 0.13, 14, 1, false);
        body.rotateX(HALF_PI);
        trim.geo(body, DARK_COLOR, mat(V(x, yP, zP)));
        const ring = new THREE.TorusGeometry(podR * 0.95, 0.011, 4, 14);
        chrome.geo(ring, 0x2d323b, mat(V(x, yP, zP + 0.066)));
        disc(lampF, true, x, yP, zP + 0.068, podR * 0.88, 0xffffff, 20);
        glowFront.geo(new THREE.PlaneGeometry(podR * 4.6, podR * 4.6), 0xffffff, mat(V(x, yP, zP + 0.085)));
        // Cross brace on the lens.
        box(tr, V(x, yP, zP + 0.072), podR * 0.85, 0.005, 0.003, lin(0x2a2e35));
      }
    }
  }

  // Rear.
  let exhaust = V(0, 0, 0);
  if (rally) {
    /* 现代拉力车的车尾（参考 v012 v024 v093）：车尾上沿往前收；上面一条贯穿尾灯（两角是大块灯组），
       中间车牌，下面一整块黑色扩散器（竖向导流片、青绿底条），排气从扩散器里出来。 */
    const yB = tail.bot;
    const yTop = sh.top(1);
    const h0 = yTop - yB;
    const xcAt = (y: number): number => capHalf(false, y);
    // 扩散器。
    const yD1 = yB + h0 * 0.17;
    const xd = xcAt(yB + 0.05) * 0.93;
    fpoly(tr, false, [[-xd, yB - 0.005], [xd, yB - 0.005], [xd * 0.97, yD1], [-xd * 0.97, yD1]], 0.004, cGrille);
    for (let k = 0; k < 6; k++) {
      const x = (k / 5 - 0.5) * xd * 1.5;
      tr.box(fpt(false, x, yB + 0.045, 0.035), 0.007, 0.05, 0.04, 0, cGrilleBar);
    }
    box(tr, V(0, yB - 0.004, sh.faceZ(false, yB) - 0.04), xd, 0.01, 0.05, cTeal);
    // 保险杠两角的黑色竖向出风口。
    for (const sd of [1, -1]) {
      const xv = xcAt(yD1 + 0.08);
      fpoly(tr, false, [[sd * xv * 0.8, yD1 + 0.01], [sd * xv * 0.96, yD1 + 0.01], [sd * xv * 0.96, yD1 + 0.17], [sd * xv * 0.84, yD1 + 0.15]], 0.005, cGrille);
    }
    // 尾灯（参考 v012）：两角各一只粗大的回旋镖形红灯（外端往下勾），中间一根红灯条连起来，底下一条深色饰条。
    const yT0 = yTop - h0 * 0.25;
    const yT1 = yT0 + 0.12;
    const xt = xcAt(yT1) * 0.985;
    const yBar = yT0 + 0.06;
    fpoly(tr, false, [[-xt * 0.6, yBar - 0.02], [xt * 0.6, yBar - 0.02], [xt * 0.6, yBar + 0.02], [-xt * 0.6, yBar + 0.02]], 0.004, cDark);
    fpoly(lr, false, [[-xt * 0.6, yBar - 0.011], [xt * 0.6, yBar - 0.011], [xt * 0.6, yBar + 0.011], [-xt * 0.6, yBar + 0.011]], 0.007, lin(0xff3020));
    for (const sd of [1, -1]) {
      // 灯壳（深色）：内端窄、外端高，外端下面再勾下去一截。
      const P = (pts: [number, number][]): [number, number][] => pts.map(([x, y]) => [sd * x * xt, y]);
      fpoly(tr, false, P([[0.5, yBar - 0.028], [1.0, yT0 - 0.02], [1.0, yT1 + 0.012], [0.5, yBar + 0.03]]), 0.005, cDark);
      fpoly(lr, false, P([[0.52, yBar - 0.02], [0.985, yT0 - 0.008], [0.985, yT1], [0.52, yBar + 0.022]]), 0.007, lin(0xb3160f));
      // 亮红的回旋镖灯条：上沿一笔、外端竖着一笔。
      fstrip(lr, false, [sd * xt * 0.54, yBar + 0.01], [sd * xt * 0.95, yT1 - 0.016], 0.026, 0.009, lin(0xff3a24));
      fstrip(lr, false, [sd * xt * 0.95, yT1 - 0.016], [sd * xt * 0.95, yT0 + 0.006], 0.024, 0.009, lin(0xff3a24));
      fpoly(lr, false, P([[0.62, yBar - 0.016], [0.72, yBar - 0.02], [0.72, yBar - 0.004], [0.62, yBar]]), 0.01, lin(0xffe6da));
      const gq = new THREE.PlaneGeometry(xt * 0.62, 0.26);
      gq.rotateY(Math.PI);
      glowRear.geo(gq, 0xffffff, mat(fpt(false, sd * xt * 0.76, (yT0 + yT1) / 2, 0.025)));
      tailPts.push(fpt(false, sd * xt * 0.8, (yT0 + yT1) / 2, 0.02));
    }
    glowRear.geo(new THREE.PlaneGeometry(xt * 1.2, 0.09).rotateY(Math.PI), 0xffffff, mat(fpt(false, 0, yBar, 0.025)));
    // 车标：抽象几何形（不是任何真实品牌），两道嵌套的山形折线，亮金属色，在灯条下面正中。
    {
      const yc = yBar - 0.05;
      const cLogo = lin(0xdfe5ec);
      for (const [w, hgt, th] of [
        [0.075, 0.034, 0.011],
        [0.045, 0.02, 0.009],
      ] as const) {
        const top: [number, number] = [0, yc + hgt / 2];
        fstrip(ch, false, [-w, yc - hgt / 2], top, th, 0.012, cLogo);
        fstrip(ch, false, top, [w, yc - hgt / 2], th, 0.012, cLogo);
      }
    }
    // 尾门上的竖条纹（借用机盖条纹那一块贴图）：从车牌下面一直到车尾上沿。
    {
      const [u0, v0, u1, v1] = liveryUv('hood');
      const xs = 0.27;
      const ya = yD1 + 0.03;
      const yb = yTop - 0.01;
      const n = V(0, 0, -1);
      const q = [fpt(false, xs, ya, 0.005), fpt(false, -xs, ya, 0.005), fpt(false, -xs, yb, 0.005), fpt(false, xs, yb, 0.005)];
      const uv: [number, number][] = [
        [u0, v0],
        [u1, v0],
        [u1, v1],
        [u0, v1],
      ];
      for (const k of [0, 1, 2, 0, 2, 3]) dec.vert(q[k], n, white, uv[k][0], uv[k][1]);
    }
    // 车牌（尾灯下面，带深色框）。
    {
      const [u0, v0, u1, v1] = liveryUv('plate');
      const py1 = yBar - 0.095;
      const py0 = py1 - 0.1;
      const pw = 0.24;
      fpoly(tr, false, [[-pw - 0.02, py0 - 0.015], [pw + 0.02, py0 - 0.015], [pw + 0.02, py1 + 0.015], [-pw - 0.02, py1 + 0.015]], 0.006, cDark);
      const n = V(0, 0, -1);
      const q = [fpt(false, pw, py0, 0.009), fpt(false, -pw, py0, 0.009), fpt(false, -pw, py1, 0.009), fpt(false, pw, py1, 0.009)];
      const uv: [number, number][] = [
        [u0, v0],
        [u1, v0],
        [u1, v1],
        [u0, v1],
      ];
      for (const k of [0, 1, 2, 0, 2, 3]) dec.vert(q[k], n, white, uv[k][0], uv[k][1]);
    }
    // 排气（扩散器左侧出口）、牵引钩。
    exhaust = fpt(false, -xd * 0.42, yB + 0.06, 0.06);
    const pipe = new THREE.CylinderGeometry(0.05, 0.046, 0.16, 14, 1, true);
    pipe.rotateX(HALF_PI);
    chrome.geo(pipe, 0xcfd7e0, mat(fpt(false, exhaust.x, exhaust.y, 0.02)));
    disc(trim, false, exhaust.x, exhaust.y, sh.faceZ(false, exhaust.y) - 0.05, 0.044, 0x060708, 12);
    trim.geo(new THREE.TorusGeometry(0.034, 0.01, 6, 14), cCoral, mat(fpt(false, xd * 0.6, yB + 0.06, 0.07)));
  } else {
    const yB = tail.bot;
    const yTop = tail.belt + tail.b - tail.dip;
    const h0 = yTop - yB;
    const xc = capHalf(false, yB + h0 * 0.6);
    const yBump = yB + h0 * 0.32;
    const ly0 = yB + h0 * 0.6;
    const ly1 = yB + h0 * 0.78;
    bumperBar(false, yB + h0 * 0.04, yBump, xc * 0.97, 0.06, st.bumperBlack ? cDark : cBase, st.bumperBlack ? trim : paint);
    // Diffuser strip.
    box(tr, V(0, yB + 0.01, zT - 0.03), xc * 0.9, 0.012, 0.06, cTeal);
    // Tail-light cluster: dark garnish across, lamps at the corners.
    rect(tr, false, -xc * 0.94, xc * 0.94, ly0 - 0.012, ly1 + 0.012, zT - 0.002, cDark);
    for (const side of [1, -1]) {
      const x0 = side * xc * 0.36;
      const x1 = side * xc * 0.9;
      const lo = Math.min(x0, x1);
      const hi = Math.max(x0, x1);
      {
        const gq = new THREE.PlaneGeometry((hi - lo) * 1.6, (ly1 - ly0) * 3.2);
        gq.rotateY(Math.PI);
        glowRear.geo(gq, 0xffffff, mat(V((lo + hi) / 2, (ly0 + ly1) / 2, zT - 0.025)));
        tailPts.push(V((lo + hi) / 2, (ly0 + ly1) / 2, zT - 0.02));
      }
      if (st.lamps === 'round') {
        for (const f of [0.3, 0.72]) disc(lampR, false, lo + (hi - lo) * f, (ly0 + ly1) / 2, zT - 0.006, (ly1 - ly0) * 0.48, 0xff2a1a, 14);
      } else {
        rect(lr, false, lo, hi, ly0, ly1, zT - 0.005, lin(0xb3160f));
        rect(lr, false, lo + 0.01, hi - 0.01, ly1 - (ly1 - ly0) * 0.42, ly1 - 0.01, zT - 0.007, lin(0xff3a24));
        rect(lr, false, side > 0 ? lo + 0.01 : hi - 0.06, side > 0 ? lo + 0.06 : hi - 0.01, ly0 + 0.01, ly1 - (ly1 - ly0) * 0.5, zT - 0.007, lin(0xffe6da));
      }
    }
    // 主角车：贯穿式尾灯细条（参考视频的车尾），加在两个尾灯之间。
    if (isHero) {
      rect(lr, false, -xc * 0.4, xc * 0.4, ly1 - 0.03, ly1 - 0.012, zT - 0.006, lin(0xff3020));
      glowRear.geo(new THREE.PlaneGeometry(xc * 1.0, 0.09).rotateY(Math.PI), 0xffffff, mat(V(0, ly1 - 0.021, zT - 0.025)));
    }
    // Plate.
    {
      const [u0, v0, u1, v1] = liveryUv('plate');
      const py0 = yBump + h0 * 0.04;
      const py1 = Math.min(ly0 - 0.03, py0 + 0.12);
      const pw = Math.min(0.24, (py1 - py0) * 2.4);
      const n = V(0, 0, -1);
      const q = [V(pw, py0, zT - 0.008), V(-pw, py0, zT - 0.008), V(-pw, py1, zT - 0.008), V(pw, py1, zT - 0.008)];
      const uv: [number, number][] = [
        [u0, v0],
        [u1, v0],
        [u1, v1],
        [u0, v1],
      ];
      for (const k of [0, 1, 2, 0, 2, 3]) dec.vert(q[k], n, white, uv[k][0], uv[k][1]);
    }
    // Exhaust (right side, under the bumper), tow hook (left).
    exhaust = V(-xc * 0.55, yB + 0.035, zT - 0.06);
    const pipe = new THREE.CylinderGeometry(0.052, 0.048, 0.16, 14, 1, true);
    pipe.rotateX(HALF_PI);
    chrome.geo(pipe, 0xcfd7e0, mat(V(exhaust.x, exhaust.y, zT - 0.02)));
    disc(trim, false, exhaust.x, exhaust.y, zT - 0.05, 0.046, 0x060708, 12);
    trim.geo(new THREE.TorusGeometry(0.034, 0.01, 6, 14), cCoral, mat(V(xc * 0.6, yB + 0.05, zT - 0.07)));
  }

  /* ── wheel wells, mudflaps, underbody ── */
  {
    const well = new Soup();
    for (const [az, half, tw] of [
      [WB / 2, spec.frontTrackHalf + SPACER_F, spec.frontTyreWidth],
      [-WB / 2, spec.rearTrackHalf + SPACER_R, spec.rearTyreWidth],
    ] as const) {
      for (const side of [1, -1]) {
        const wellX = Math.max(0.22, half - tw / 2 - 0.1);
        const seg = 12;
        for (let k = 0; k < seg; k++) {
          const a0 = (k / seg) * Math.PI;
          const a1 = ((k + 1) / seg) * Math.PI;
          const ring = (a: number, x: number): THREE.Vector3 => V(side * x, R + Math.sin(a) * archR, az + Math.cos(a) * archR);
          const zA = az + Math.cos(a0) * archR;
          const zB = az + Math.cos(a1) * archR;
          const xo0 = Math.abs(S(tOfZ(zA), 0, 1).x) - 0.01;
          const xo1 = Math.abs(S(tOfZ(zB), 0, 1).x) - 0.01;
          const p0 = ring(a0, wellX);
          const p1 = ring(a1, wellX);
          const q0 = ring(a0, xo0);
          const q1 = ring(a1, xo1);
          // Liner (seen from below/outside).
          well.quad(p1, p0, q0, q1, cDark);
          well.quad(p0, p1, q1, q0, cDark);
          // Inner wall.
          const b0 = V(p0.x, ride, p0.z);
          const b1 = V(p1.x, ride, p1.z);
          well.quad(b1, b0, p0, p1, cDark);
          well.quad(b0, b1, p1, p0, cDark);
        }
        // Mudflap behind the wheel.
        const front = az > 0;
        const fz = az - archR * 0.92;
        const fy0 = 0.07;
        const fy1 = ride + 0.1;
        const x0 = side * (half - tw / 2);
        const x1 = side * (half + tw * 0.45);
        const flapCol = isHero ? cCoral : front ? cDark : cCoral;
        well.quad(V(x1, fy0, fz), V(x0, fy0, fz), V(x0, fy1, fz), V(x1, fy1, fz), flapCol);
        well.quad(V(x0, fy0, fz), V(x1, fy0, fz), V(x1, fy1, fz), V(x0, fy1, fz), flapCol);
      }
    }
    // Floor pan and sill undersides.
    const floorW = Math.min(spec.frontTrackHalf, spec.rearTrackHalf) - Math.max(spec.frontTyreWidth, spec.rearTyreWidth) / 2 - 0.08;
    const z0 = zOf(0.03);
    const z1 = zOf(0.97);
    well.quad(V(floorW, ride + 0.01, z0), V(-floorW, ride + 0.01, z0), V(-floorW, ride + 0.01, z1), V(floorW, ride + 0.01, z1), cDark);
    for (const side of [1, -1]) {
      const za = WB / 2 - archR;
      const zb = -WB / 2 + archR;
      const xo = S(tOfZ((za + zb) / 2), 0, 1).x;
      const a = V(side * floorW, ride + 0.01, za);
      const b = V(side * floorW, ride + 0.01, zb);
      const c = V(side * xo, ride, zb);
      const d = V(side * xo, ride, za);
      well.quad(a, d, c, b, cDark);
      well.quad(a, b, c, d, cDark);
    }
    // Skid plate under the nose.
    well.box(V(0, ride - 0.012, zOf(0.12)), floorW * 0.9, 0.012, 0.5, 0, lin(0x3a404a));
    trim.soup(well);
  }

  /* ── 现代拉力车：黑色轮拱扩宽（沿轮拱边缘一圈往外翻的黑边，两头一直拉到侧裙 / 保险杠）和侧裙 ── */
  if (rally) {
    const fl = new Soup();
    const SEG = quality === 'low' ? 10 : 18;
    const cLip = lin(0x17191e);
    const A0 = -0.42;
    const A1 = Math.PI + 0.42;
    for (const az of [WB / 2, -WB / 2]) {
      for (const side of [1, -1]) {
        /** 轮拱半径 rad、角度 a 处车身表面上的点，再往外推 out 米。 */
        const onBody = (a: number, rad: number, out: number): THREE.Vector3 => {
          const z = az + Math.cos(a) * rad;
          const y = Math.max(R + Math.sin(a) * rad, ride + 0.012);
          const t = clamp(tOfZ(z), 0, 1);
          const sc = sh.section(t);
          const s = clamp((y - sc.bot) / (sc.belt - sc.bot), 0, 1);
          const p = S(t, s, side);
          p.y = y;
          p.x += side * out;
          return p;
        };
        let prev: THREE.Vector3[] | null = null;
        for (let k = 0; k <= SEG; k++) {
          const a = A0 + ((A1 - A0) * k) / SEG;
          // 外翻的截面：车身上（拱外 7 cm）→ 外沿 → 拱边 → 往里收进轮拱。
          const row = [onBody(a, archR + 0.075, 0.002), onBody(a, archR + 0.022, 0.034), onBody(a, archR - 0.006, 0.036), onBody(a, archR - 0.012, -0.012)];
          if (prev) {
            for (let m = 0; m < 3; m++) {
              fl.quad(prev[m], row[m], row[m + 1], prev[m + 1], cLip);
              fl.quad(prev[m], prev[m + 1], row[m + 1], row[m], cLip);
            }
          }
          prev = row;
        }
      }
    }
    trim.soup(fl);
    // 侧裙：两个轮拱之间一根外凸的黑色圆角条。
    for (const side of [1, -1]) {
      const za = WB / 2 - archR - 0.01;
      const zb = -WB / 2 + archR + 0.01;
      const xo = Math.abs(S(tOfZ((za + zb) / 2), 0, 1).x);
      trim.geo(new RoundedBoxGeometry(0.06, 0.085, za - zb, 2, 0.02), cDark, mat(V(side * (xo + 0.008), ride + 0.04, (za + zb) / 2)));
    }
  }

  /* ── mirrors, scoops, vents, louvres, side intakes ── */
  {
    for (const side of [1, -1]) {
      // 侧视镜：大号圆角壳（主角车红色），黑色支杆，镜面是一块朝后的椭圆（车内视角由驾驶舱盖上实时镜面）。
      const base = S(tS0 + 0.012, vOfPhi(0.12), side);
      const hc = F.mirrorHousing.clone();
      hc.x *= side;
      const gc = F.mirrorGlass.clone();
      gc.x *= side;
      const stalkEnd = V(hc.x - side * 0.05, hc.y - 0.03, hc.z);
      tube(trim, base, stalkEnd, 0.014, DARK_COLOR, 6);
      const housing = new RoundedBoxGeometry(MIRROR_BOX.w, MIRROR_BOX.h, MIRROR_BOX.d, 3, 0.04);
      paint.geo(housing, isHero ? cCoral : cBase, mat(hc));
      // 镜框（黑色）和镜面（暗色，外部视角靠环境反射发亮）。
      const rim = new THREE.CircleGeometry(1, 20);
      rim.scale(F.mirrorHalf[0] + 0.008, F.mirrorHalf[1] + 0.008, 1);
      rim.rotateY(Math.PI);
      trim.geo(rim, DARK_COLOR, mat(V(gc.x, gc.y, gc.z + 0.0005)));
      const lens = new THREE.CircleGeometry(1, 24);
      lens.scale(F.mirrorHalf[0], F.mirrorHalf[1], 1);
      lens.rotateY(Math.PI);
      // （圆片的 uv 本来就是 0..1；车内视角时驾驶舱把这块镜面换成实时画面。）
      mirrorLens.geo(lens, 0xffffff, mat(V(gc.x, gc.y, gc.z - 0.001)));
    }
    if (st.scoop === 'roof' && rally) {
      // 车顶进气口：前低后高的楔形，前面一个黑色进风口。
      const t = st.roofF + (st.roofR - st.roofF) * 0.14;
      const p = S(t, 2, 1);
      const shp = new THREE.Shape();
      shp.moveTo(0, -0.02);
      shp.lineTo(0.3, -0.02);
      shp.quadraticCurveTo(0.26, 0.05, 0.04, 0.052);
      shp.lineTo(0, 0.048);
      shp.closePath();
      const g = new THREE.ExtrudeGeometry(shp, { depth: 0.18, bevelEnabled: true, bevelThickness: 0.01, bevelSize: 0.01, bevelSegments: 2, curveSegments: 4 });
      g.translate(0, 0, -0.09);
      g.rotateY(HALF_PI);
      paint.geo(g, cBase, mat(V(0, p.y, p.z + 0.06)));
      rect(tr, true, -0.085, 0.085, p.y - 0.005, p.y + 0.045, p.z + 0.06 + 0.011, lin(0x07080a));
    } else if (st.scoop === 'roof') {
      const t = st.roofF + (st.roofR - st.roofF) * 0.22;
      const p = S(t, 2, 1);
      const g = new RoundedBoxGeometry(0.2, 0.07, 0.22, 2, 0.03);
      paint.geo(g, cBase, mat(p.clone().add(V(0, 0.02, 0))));
      rect(tr, true, -0.08, 0.08, p.y + 0.0, p.y + 0.045, p.z + 0.112, lin(0x07080a));
    }
    if (rally) {
      // 机盖前部两侧的散热口（深色底，四道横向格栅）。
      const hv = new Tris();
      const t0 = 0.075;
      const t1 = 0.15;
      for (const side of [1, -1]) {
        patch(side, t0, t1, vOfPhi(1.0), vOfPhi(1.3), 4, 3, 0.003, hv, lin(0x0b0c10));
        for (let k = 1; k < 5; k++) seam(side, 't', t0 + ((t1 - t0) * k) / 5, vOfPhi(1.02), vOfPhi(1.28), 3, hv, lin(0x3a3f48), 0.004, 0.005);
      }
      trim.raw(hv);
    } else if (st.scoop === 'hood') {
      const t = st.cowl * 0.55;
      const p = S(t, 2, 1);
      const shp = new THREE.Shape();
      shp.moveTo(-0.2, 0);
      shp.lineTo(0.2, 0);
      shp.lineTo(0.16, 0.075);
      shp.lineTo(-0.16, 0.075);
      shp.closePath();
      const g = new THREE.ExtrudeGeometry(shp, { depth: 0.36, bevelEnabled: true, bevelThickness: 0.015, bevelSize: 0.012, bevelSegments: 2 });
      paint.geo(g, cBase, mat(p.clone().add(V(0, -0.025, -0.2)), eul(0.04, 0, 0)));
      rect(tr, true, -0.15, 0.15, p.y + 0.0, p.y + 0.045, p.z + 0.18, lin(0x07080a));
    } else if (st.scoop === 'vents') {
      for (const side of [1, -1]) {
        const vs = new Tris();
        patch(side, st.cowl * 0.45, st.cowl * 0.8, vOfPhi(0.9), vOfPhi(1.2), 3, 1, 0.003, vs, lin(0x0b0c10));
        trim.raw(vs);
        for (let k = 0; k < 4; k++) {
          const sl = new Tris();
          const t = st.cowl * (0.48 + k * 0.08);
          seam(side, 't', t, vOfPhi(0.92), vOfPhi(1.18), 2, sl, lin(0x40454f), 0.004, 0.005);
          trim.raw(sl);
        }
      }
    }
    if (st.lamps === 'popup') {
      // Pop-up lamp lids: seams on the hood corners.
      const pl = new Tris();
      for (const side of [1, -1]) {
        seam(side, 't', 0.03, vOfPhi(0.55), vOfPhi(1.05), 3, pl);
        seam(side, 't', 0.12, vOfPhi(0.55), vOfPhi(1.05), 3, pl);
        seam(side, 'v', vOfPhi(1.05), 0.03, 0.12, 4, pl);
      }
      trim.raw(pl);
    }
    if (st.louvres) {
      const lv = new Tris();
      for (const side of [1, -1]) {
        for (let k = 0; k < 9; k++) {
          const t = st.deck + 0.04 + k * 0.028;
          seam(side, 't', t, vOfPhi(1.12), 2, 3, lv, lin(0x0b0c10), 0.007, 0.004);
        }
      }
      trim.raw(lv);
    }
    if (st.sideIntake) {
      const si = new Tris();
      const tI1 = tOfZ(-WB / 2 + archR + 0.04);
      const tI0 = tI1 - 0.075;
      for (const side of [1, -1]) {
        patch(side, tI0, tI1, 0.45, 0.92, 3, 2, 0.004, si, lin(0x07080a));
        for (let k = 1; k < 4; k++) seam(side, 't', tI0 + ((tI1 - tI0) * k) / 4, 0.45, 0.92, 2, si, lin(0x3c414a), 0.004, 0.006);
      }
      trim.raw(si);
    }
  }

  /* ── spoilers ── */
  let wingLed: { y: number; z: number; hw: number } | null = null;
  {
    const airfoil = (chord: number, thick: number): THREE.Shape => {
      const s = new THREE.Shape();
      s.moveTo(0, 0);
      s.bezierCurveTo(chord * 0.2, thick * 1.2, chord * 0.6, thick * 1.0, chord, thick * 0.25);
      s.lineTo(chord, 0);
      s.bezierCurveTo(chord * 0.6, -thick * 0.15, chord * 0.2, -thick * 0.35, 0, 0);
      return s;
    };
    /** A wing spanning x, leading edge at z0 (chord runs rearwards), at height y. */
    const wing = (y: number, z0: number, span: number, chord: number, thick: number, col: RGB, target: Batch, aoa = 0.12): void => {
      const g = new THREE.ExtrudeGeometry(airfoil(chord, thick), { depth: span * 2, bevelEnabled: false, curveSegments: 6 });
      // Shape x = chord → car −z; shape y = up; extrusion → car x.
      g.translate(0, 0, -span);
      g.rotateY(HALF_PI);
      target.geo(g, col, mat(V(0, y, z0), eul(aoa, 0, 0)));
    };
    const plate = (x: number, y: number, z: number, h: number, d: number, col: RGB, target: Batch): void => {
      target.geo(new RoundedBoxGeometry(0.014, h, d, 1, 0.006), col, mat(V(x, y, z)));
    };
    if (st.spoiler === 'big') {
      const tm = st.deck + (1 - st.deck) * 0.55;
      const base = sh.top(tm);
      const y = Math.max(base + 0.2, sh.top(st.roofR) - 0.02);
      const z0 = zOf(tm) + 0.12;
      const span = hw * 0.9;
      const chord = 0.26;
      wing(y, z0, span, chord, 0.035, cDark, trim);
      wing(y + 0.06, z0 - chord * 0.75, span, 0.1, 0.018, cBase, paint, 0.35);
      for (const side of [1, -1]) {
        plate(side * (span + 0.007), y + 0.025, z0 - chord * 0.5, 0.12, chord * 1.0, isHero ? cCoral : cDark, isHero ? paint : trim);
        const foot = V(side * span * 0.55, base, z0 - chord * 0.1);
        const head = V(side * span * 0.55, y, z0 - chord * 0.45);
        trim.geo(new RoundedBoxGeometry(0.02, foot.distanceTo(head), 0.09, 1, 0.008), DARK_COLOR, between(foot, head).m);
      }
      wingLed = { y: y + 0.005, z: z0 - chord - 0.002, hw: span * 0.3 };
    } else if (st.spoiler === 'roof') {
      /* 车顶尾翼（参考 v024 v045 v066 v093）：主翼板架在车顶后沿上方、往后伸出掀背，第二片襟翼，两侧大端板（上沿一道红），
         两根支架立在掀背玻璃上。 */
      const zR = zOf(st.roofR);
      const y = sh.top(st.roofR) + 0.06;
      const z0 = zR + 0.08;
      const chord = 0.38;
      const span = hw * 0.96;
      wing(y, z0, span, chord, 0.042, cDark, trim, 0.07);
      wing(y + 0.055, z0 - chord * 0.8, span, 0.13, 0.02, cDark, trim, 0.45);
      for (const side of [1, -1]) {
        const shp = new THREE.Shape();
        shp.moveTo(-0.05, -0.05);
        shp.lineTo(chord + 0.09, -0.16);
        shp.lineTo(chord + 0.12, 0.15);
        shp.quadraticCurveTo(chord * 0.5, 0.14, 0.0, 0.07);
        shp.closePath();
        const g = new THREE.ExtrudeGeometry(shp, { depth: 0.016, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.004, bevelSegments: 1, curveSegments: 5 });
        g.translate(0, 0, -0.008);
        g.rotateY(HALF_PI);
        trim.geo(g, cDark, mat(V(side * (span + 0.008), y, z0)));
        // 端板上沿的红条。
        const top0 = V(side * (span + 0.019), y + 0.082, z0 - 0.02);
        const top1 = V(side * (span + 0.019), y + 0.145, z0 - chord - 0.11);
        trim.geo(new THREE.BoxGeometry(0.004, 0.024, top0.distanceTo(top1)), cCoral, mat(top0.clone().lerp(top1, 0.5), new THREE.Quaternion().setFromUnitVectors(V(0, 0, 1), top1.clone().sub(top0).normalize())));
        // 支架：从掀背玻璃上立起来，托住主翼板下面。
        const tFoot = st.roofR + (st.deck - st.roofR) * 0.32;
        const foot = V(side * span * 0.36, sh.top(tFoot) - 0.03, zOf(tFoot));
        const head = V(side * span * 0.36, y - 0.005, z0 - chord * 0.55);
        trim.geo(new RoundedBoxGeometry(0.018, foot.distanceTo(head), 0.12, 1, 0.007), DARK_COLOR, between(foot, head).m);
      }
      wingLed = { y: y + 0.012, z: z0 - chord - 0.004, hw: span * 0.22 };
    } else if (st.spoiler === 'hatch') {
      const z0 = zOf(st.roofR) + 0.02;
      const y = sh.top(st.roofR) + 0.015;
      const span = hw * 0.82;
      wing(y, z0, span, 0.26, 0.03, cBase, paint, 0.3);
      for (const side of [1, -1]) plate(side * (span + 0.007), y - 0.02, z0 - 0.13, 0.08, 0.26, cDark, trim);
      wingLed = { y: y - 0.02, z: z0 - 0.235, hw: span * 0.25 };
    } else if (st.spoiler === 'duck') {
      const t = 0.975;
      const y = sh.top(t);
      const s = new THREE.Shape();
      s.moveTo(0, 0);
      s.lineTo(0.2, 0);
      s.lineTo(0.22, 0.07);
      s.quadraticCurveTo(0.1, 0.03, 0, 0.0);
      const g = new THREE.ExtrudeGeometry(s, { depth: hw * 1.8, bevelEnabled: true, bevelThickness: 0.01, bevelSize: 0.008, bevelSegments: 1 });
      g.translate(0, 0, -hw * 0.9);
      g.rotateY(HALF_PI);
      paint.geo(g, cBase, mat(V(0, y - 0.01, zOf(t) + 0.16)));
    } else {
      // Deck wing on short posts at the end of the glass hatch.
      const t = 0.955;
      const y = sh.top(t) + 0.09;
      const z0 = zOf(t) + 0.1;
      const span = hw * 0.9;
      wing(y, z0, span, 0.2, 0.03, isHero ? cDark : cBase, isHero ? trim : paint, 0.18);
      for (const side of [1, -1]) {
        plate(side * (span + 0.007), y + 0.01, z0 - 0.1, 0.1, 0.22, cDark, trim);
        trim.geo(new THREE.BoxGeometry(0.018, 0.1, 0.06), DARK_COLOR, mat(V(side * span * 0.6, y - 0.05, z0 - 0.08)));
      }
      wingLed = { y: y + 0.004, z: z0 - 0.202, hw: span * 0.3 };
    }
    if (wingLed) {
      lr.box(V(0, wingLed.y, wingLed.z), wingLed.hw, 0.008, 0.006, 0, lin(0xff2c1c));
    }
  }

  /* ── cabin: dash, seats, roll cage, wheel; the crew ── */
  {
    const cCage = lin(isHero ? 0xd8dee6 : 0xb9c0c9);
    const cSeat = lin(0x1c1f25);
    const dashW = hw * 0.86;
    // Dash and firewall.
    interior.geo(new RoundedBoxGeometry(dashW * 2, 0.22, 0.42, 1, 0.05), 0x1a1d22, mat(V(0, F.hoodTop - 0.13, F.cowlZ - 0.14)));
    interior.geo(new THREE.BoxGeometry(dashW * 2, 0.5, 0.04), 0x15171c, mat(V(0, F.floorY + 0.28, F.cowlZ + 0.05)));
    // Rear bulkhead.
    const zBack = zOf(Math.max(st.roofR, tS1) + 0.01);
    interior.geo(new THREE.BoxGeometry(dashW * 2, sh.top(st.roofR) - F.floorY - 0.1, 0.03), 0x15171c, mat(V(0, (sh.top(st.roofR) + F.floorY) / 2 - 0.05, zBack)));
    // Floor.
    interior.geo(new THREE.BoxGeometry(dashW * 2, 0.02, F.cowlZ - zBack), 0x24272d, mat(V(0, F.floorY, (F.cowlZ + zBack) / 2)));
    // Transmission tunnel.
    interior.geo(new RoundedBoxGeometry(0.22, 0.2, F.cowlZ - zBack, 1, 0.05), 0x1c1f25, mat(V(0, F.floorY + 0.08, (F.cowlZ + zBack) / 2)));
    // Seats.
    for (const x of [F.driverX, -F.driverX]) {
      const back = new RoundedBoxGeometry(0.46, 0.68, 0.1, 1, 0.04);
      interior.geo(back, (p) => (Math.abs(p.x) > 0.17 ? cTeal : cSeat), mat(V(x, F.hipY + 0.34, F.seatZ - 0.16), eul(-0.2, 0, 0)));
      interior.geo(new RoundedBoxGeometry(0.44, 0.1, 0.44, 1, 0.035), cSeat, mat(V(x, F.hipY - 0.06, F.seatZ + 0.06)));
    }
    // Roll cage.
    const ry = F.roofTop - 0.07;
    const cx = hw * 0.8;
    const zHoop = F.seatZ - 0.36;
    const zFrontHoop = F.cowlZ - 0.12;
    for (const side of [1, -1]) {
      const footB = V(side * cx, F.floorY, zHoop);
      const topB = V(side * cx * 0.86, ry, zHoop);
      tube(interior, footB, topB, 0.022, cCage);
      const aFoot = V(side * F.aFoot.x, F.aFoot.y - 0.1, zFrontHoop);
      const aTop = V(side * Math.abs(F.aTop.x), F.aTop.y - 0.02, F.aTop.z);
      tube(interior, aFoot, aTop, 0.02, cCage);
      tube(interior, aTop, topB, 0.02, cCage);
      // Door bars.
      tube(interior, V(side * cx, F.floorY + 0.25, zHoop), V(side * cx * 0.98, F.belt - 0.05, zFrontHoop + 0.05), 0.018, cCage);
      tube(interior, V(side * cx, F.belt - 0.08, zHoop), V(side * cx * 0.98, F.floorY + 0.2, zFrontHoop + 0.05), 0.018, cCage);
      // Rear stays.
      tube(interior, topB, V(side * cx * 0.8, F.floorY + 0.1, zBack + 0.05), 0.02, cCage);
    }
    tube(interior, V(cx * 0.86, ry, zHoop), V(-cx * 0.86, ry, zHoop), 0.022, cCage);
    tube(interior, V(cx * 0.86, ry, zHoop), V(-cx, F.floorY + 0.05, zHoop), 0.02, cCage);
    tube(interior, V(Math.abs(F.aTop.x), F.aTop.y - 0.02, F.aTop.z), V(-Math.abs(F.aTop.x), F.aTop.y - 0.02, F.aTop.z), 0.02, cCage);
    // Steering wheel and column.
    const wq = eul(0.22, 0, 0);
    const wr = new THREE.TorusGeometry(0.15, 0.017, 6, 18);
    interior.geo(wr, 0x111317, mat(F.wheel, wq));
    interior.geo(new THREE.BoxGeometry(0.28, 0.03, 0.012), 0x2c313b, mat(F.wheel, wq));
    tube(interior, F.wheel, F.wheel.clone().add(V(0, -0.06, 0.25)), 0.03, 0x1a1d22);

    /* The crew：② 人 包（src/game/vis/crew）。两个人合成一个带变形目标的几何体，仍是 crew 这一个网格、一次绘制：
       crew 合批这里留空，等下面 mk() 建好 crew 网格（本函数返回之后的微任务里）再把几何体换进去，并挂上逐帧的小动作。 */
    const person = (x: number, driver: boolean): void => {
      const kit = seatedCrewKit(crew, { frame: F, hero: isHero, teal: tealCol, coral: coralCol, base: baseCol });
      kit.add(x, driver);
      // （影子车会把材质换掉，所以认不出材质时按「空合批只有 3 个顶点」认。）
      if (!driver) queueMicrotask(() => kit.bind(meshes.find((m) => m.material === crewMat) ?? meshes.find((m) => m.geometry.getAttribute('position').count === 3)));
    };
    person(F.driverX, true);
    person(-F.driverX, false);
  }

  /* ── build the static meshes ── */
  const root = new THREE.Group();
  const body = new THREE.Group();
  const cabinHidden = new THREE.Group();
  paint.soup(pnt);
  trim.soup(tr);
  chrome.soup(ch);
  lampF.soup(lf);
  lampR.soup(lr);
  decal.raw(dec);

  // 车漆：高画质用带清漆层的物理材质（清漆反射环境贴图 scene.environment，底漆略粗糙），其余档普通 PBR。
  const paintMat =
    quality === 'high'
      ? new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.4, metalness: 0.04, clearcoat: 1, clearcoatRoughness: 0.06, envMapIntensity: 1.0 })
      : new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.3, metalness: 0.1, envMapIntensity: 1.0 });
  const trimMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.68, metalness: 0.12 });
  const chromeMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.2, metalness: 0.9 });
  const decalOpts = { map: atlas, alphaTest: 0.5, roughness: 0.38, metalness: 0.04, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 };
  const decalMat = quality === 'high' ? new THREE.MeshPhysicalMaterial({ ...decalOpts, clearcoat: 1, clearcoatRoughness: 0.06 }) : new THREE.MeshStandardMaterial({ ...decalOpts, roughness: 0.32 });
  const lampFMat = new THREE.MeshBasicMaterial({ vertexColors: true });
  const lampRMat = new THREE.MeshBasicMaterial({ vertexColors: true });
  // 玻璃：现代车的玻璃颜色深一些（参考里隔着风挡只看得到车手的轮廓）。
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x0f1a27, roughness: 0.06, metalness: 0.35, transparent: true, opacity: rally ? 0.68 : 0.55, envMapIntensity: 1.6, side: THREE.DoubleSide });
  const interiorMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.78, metalness: 0.15 });
  const crewMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.62, metalness: 0.05 });
  const mk = (b: Batch, m: THREE.Material, parent: THREE.Object3D, shadow = true): THREE.Mesh => {
    const mesh = new THREE.Mesh(b.build(), m);
    mesh.castShadow = shadow;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  };
  // [D 第四轮] 脏污 + 动态反射：注入到车漆、饰件、拉花、玻璃、轮毂的材质里（不加网格）。
  const surf = makeCarSurface({ zFront: zOf(0), zTail: zOf(1), hw, axleF: WB / 2, axleR: -WB / 2, archR, roofTop: F.roofTop, ride });
  surf.patch(paintMat, 'body');
  surf.patch(trimMat, 'body');
  surf.patch(decalMat, 'body');
  surf.patch(glassMat, 'glass');
  const meshes = [
    mk(paint, paintMat, body),
    mk(trim, trimMat, body),
    mk(chrome, chromeMat, body, false),
    mk(decal, decalMat, body, false),
    mk(lampF, lampFMat, body, false),
    mk(lampR, lampRMat, body, false),
    mk(glass, glassMat, cabinHidden, false),
    mk(interior, interiorMat, cabinHidden, false),
    mk(crew, crewMat, cabinHidden, false),
  ];
  body.add(cabinHidden);
  root.add(body);
  surf.attachReflector(meshes[0], root);
  // 侧视镜镜面：单独一个网格（外部视角是亮金属镜面；车内视角由 CockpitRig 换成实时镜像材质）。
  const lensMat = new THREE.MeshStandardMaterial({ vertexColors: true, color: 0x9aa6b4, roughness: 0.05, metalness: 1 });
  const lensMesh = mk(mirrorLens, lensMat, body, false);
  lensMesh.name = SIDE_MIRROR_LENS;
  {
    const anchor = new THREE.Object3D();
    anchor.position.copy(F.mirrorGlass).add(V(0, 0, -0.004));
    body.add(anchor);
    lensMesh.userData.anchor = anchor;
  }
  meshes.push(lensMesh);
  // 灯的光晕（叠加混合的着色器方片；影子车会自动藏掉着色器材质）。
  const glowMatF = makeGlowMaterial(0xfff0d6, LAMP.glow);
  const glowMatR = makeGlowMaterial(0xff2a18, LAMP.glowTail);
  const glowF = new THREE.Mesh(glowFront.build(), glowMatF);
  const glowR = new THREE.Mesh(glowRear.build(), glowMatR);
  for (const g of [glowF, glowR]) {
    g.renderOrder = 3;
    body.add(g);
    meshes.push(g);
  }

  /* ── wheels ── */
  const wf = buildWheelGeos(R, spec.frontTyreWidth, rimCol, st.spokes);
  const wr = spec.rearTyreWidth === spec.frontTyreWidth ? wf : buildWheelGeos(R, spec.rearTyreWidth, rimCol, st.spokes);
  const tyreMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0.02 });
  // 轮毂是烤漆（白色光面），不是镀铬；刹车盘的颜色在顶点色里。
  const rimMat =
    quality === 'high'
      ? new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.34, metalness: 0.12, clearcoat: 0.8, clearcoatRoughness: 0.1, side: THREE.DoubleSide })
      : new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.3, metalness: 0.18, side: THREE.DoubleSide });
  surf.patch(rimMat, 'wheel');
  const wheels: THREE.Group[] = [];
  const spins: THREE.Group[] = [];
  for (let i = 0; i < 4; i++) {
    const holder = new THREE.Group();
    const mirror = new THREE.Group();
    const spin = new THREE.Group();
    const g = i < 2 ? wf : wr;
    const left = i % 2 === 0;
    const tyre = new THREE.Mesh(g.tyre, tyreMat);
    const rim = new THREE.Mesh(g.rim, rimMat);
    tyre.castShadow = true;
    tyre.receiveShadow = true;
    rim.castShadow = true;
    spin.add(tyre, rim);
    if (!left) mirror.scale.x = -1;
    mirror.add(spin);
    holder.add(mirror);
    root.add(holder);
    wheels.push(holder);
    spins.push(spin);
  }

  /* ── suspension links and brake callipers: one dynamic mesh ── */
  const dyn = new DynParts();
  const unit = (g: THREE.BufferGeometry): THREE.BufferGeometry => g.translate(0, 0.5, 0);
  const springTpl = (() => {
    const s = new Soup();
    const turns = 5.5;
    const seg = 9;
    const rad = 0.062;
    const c = lin(DAMPER);
    const steps = Math.round(turns * seg);
    for (let k = 0; k < steps; k++) {
      const a0 = (k / seg) * Math.PI * 2;
      const a1 = ((k + 1) / seg) * Math.PI * 2;
      const y0 = k / steps;
      const y1 = (k + 1) / steps;
      const h = 0.35 / turns;
      const p0 = V(Math.cos(a0) * rad, y0, Math.sin(a0) * rad);
      const p1 = V(Math.cos(a1) * rad, y1, Math.sin(a1) * rad);
      const p2 = V(Math.cos(a1) * rad, y1 + h, Math.sin(a1) * rad);
      const p3 = V(Math.cos(a0) * rad, y0 + h, Math.sin(a0) * rad);
      s.quad(p0, p3, p2, p1, c);
      s.quad(p0, p1, p2, p3, c);
    }
    return s.build();
  })();
  const parts: { lo: number; up: number; spring: number; damper: number; shaft: number; cal: number }[] = [];
  const calCol = isHero ? coralCol : st.rim === 0xd4a640 ? 0xc8202a : 0xd8402a;
  for (let i = 0; i < 4; i++) {
    parts.push({
      lo: dyn.add(unit(new THREE.BoxGeometry(0.046, 1, 0.07)), DARK_COLOR),
      up: dyn.add(unit(new THREE.BoxGeometry(0.04, 1, 0.06)), DARK_COLOR),
      spring: dyn.add(springTpl.clone(), DAMPER),
      damper: dyn.add(unit(new THREE.CylinderGeometry(0.04, 0.04, 1, 8)), coralCol),
      shaft: dyn.add(unit(new THREE.CylinderGeometry(0.014, 0.014, 1, 6)), 0xe2e6ec),
      cal: dyn.add(new RoundedBoxGeometry(0.05, 0.15, 0.075, 1, 0.012), calCol),
    });
  }
  springTpl.dispose();
  dyn.finish();
  const suspMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.4 });
  const susp = new THREE.Mesh(dyn.geo, suspMat);
  susp.castShadow = true;
  susp.frustumCulled = false;
  root.add(susp);

  const mounts = [0, 1, 2, 3].map((i) => {
    const side = i % 2 === 0 ? 1 : -1;
    const front = i < 2;
    const az = front ? WB / 2 : -WB / 2;
    const half = front ? spec.frontTrackHalf + SPACER_F : spec.rearTrackHalf + SPACER_R;
    const tw = front ? spec.frontTyreWidth : spec.rearTyreWidth;
    const topY = Math.min(sh.archTop - 0.04, R * 2 + 0.12);
    const rimR = (front ? wf : wr).rimR;
    return {
      side,
      az,
      half,
      tw,
      rimR,
      lower: V(side * 0.24, R * 0.62, az),
      upper: V(side * 0.3, R * 1.55, az),
      top: V(side * Math.max(0.3, half - tw / 2 - 0.16), topY, az + (front ? -0.06 : -0.16)),
    };
  });

  const _d = new THREE.Vector3();
  const _a = new THREE.Vector3();
  const _b = new THREE.Vector3();
  const _sm = new THREE.Matrix4();
  const _sq = new THREE.Quaternion();
  const _ss = new THREE.Vector3();
  const _cal = new THREE.Matrix4();
  const span = (part: number, a: THREE.Vector3, b: THREE.Vector3, len?: number): void => {
    _d.subVectors(b, a);
    const l = _d.length();
    if (l > 1e-6) _sq.setFromUnitVectors(_yAxis, _d.multiplyScalar(1 / l));
    _ss.set(1, len ?? l, 1);
    _sm.compose(a, _sq, _ss);
    dyn.set(part, _sm);
  };
  const layoutLinks = (i: number): void => {
    const m = mounts[i];
    const pr = parts[i];
    const holder = wheels[i];
    const hub = holder.position;
    const inboard = m.tw / 2 + 0.05;
    _a.set(hub.x - m.side * inboard, hub.y - R * 0.32, hub.z);
    span(pr.lo, m.lower, _a);
    _a.set(hub.x - m.side * inboard, hub.y + R * 0.36, hub.z);
    span(pr.up, m.upper, _a);
    _b.set(hub.x - m.side * (inboard + 0.03), hub.y - R * 0.05, hub.z + (m.az < 0 ? -0.1 : 0));
    span(pr.spring, _b, m.top);
    span(pr.shaft, _b, m.top);
    span(pr.damper, _b, m.top, Math.min(0.24, _b.distanceTo(m.top) * 0.62));
    // Calliper: on the holder (steers and cambers with the wheel, does not spin), behind the top of the disc.
    holder.updateMatrix();
    const ang = 0.75;
    _cal.makeTranslation(m.side * -m.tw * 0.01, Math.cos(ang) * m.rimR * 0.66, -Math.sin(ang) * m.rimR * 0.66);
    _cal.premultiply(holder.matrix).multiply(_m4.makeRotationX(HALF_PI - ang));
    dyn.set(pr.cal, _cal);
  };

  const inv = new THREE.Quaternion();
  const tmp = new THREE.Vector3();
  const lean = { roll: 0, pitch: 0, heave: 0 };
  const spinQ = new THREE.Quaternion();
  let lit = true;
  let braking = false;
  let tailMult = 1;
  // 灯是 HDR 亮度（>1），后期泛光只抓这些和太阳、雪面高光。射灯和前灯另有一层朝前的光晕片。
  const applyLamps = (): void => {
    lampFMat.color.setScalar(lit ? LAMP.front : 0.45);
    // [特效 8] 加速：灯本体按倍数冲高（刹车灯亮度为底，回旋镖形状仍是灯本身画出来的），光晕片只涨一半，免得糊成一团。
    const tb = tailMult > 1.01 ? LAMP.tail * tailMult : 0;
    lampRMat.color.setScalar(Math.max(tb, braking ? LAMP.brake : lit ? LAMP.tail : 0.4));
    glowF.visible = lit;
    glowMatR.uniforms.uStrength.value = (braking ? LAMP.glowBrake : LAMP.glowTail) * (1 + (tailMult - 1) * 0.5);
  };
  applyLamps();

  for (let i = 0; i < 4; i++) {
    const m = mounts[i];
    wheels[i].position.set(m.side * m.half, R, m.az);
    wheels[i].rotation.set(0, 0, m.side * CAMBER_STATIC);
    layoutLinks(i);
  }
  dyn.commit();

  return {
    root,
    exhaust,
    tail: V(0, tail.belt, tail.z),
    halfLength: L / 2,
    update(car: CarState, dt: number, lead = 0): void {
      root.position.copy(car.position).addScaledVector(car.velocity, lead);
      root.quaternion.copy(car.quaternion);
      const wv = car.angularVelocity;
      const wl = wv.length() * lead;
      if (wl > 1e-6) root.quaternion.premultiply(spinQ.setFromAxisAngle(tmp.copy(wv).normalize(), wl));
      inv.copy(car.quaternion).invert();

      const w4 = car.wheels;
      const extra = LOOK.bodyMotion - 1;
      const rollT = -((w4[0].suspensionTravel + w4[2].suspensionTravel - w4[1].suspensionTravel - w4[3].suspensionTravel) * 0.5) / (spec.frontTrackHalf + spec.rearTrackHalf);
      const pitchT = ((w4[0].suspensionTravel + w4[1].suspensionTravel - w4[2].suspensionTravel - w4[3].suspensionTravel) * 0.5) / WB;
      const heaveT = -(w4[0].suspensionTravel + w4[1].suspensionTravel + w4[2].suspensionTravel + w4[3].suspensionTravel) * 0.25;
      const k = Math.min(1, (dt || 0.016) * 14);
      lean.roll += (clamp(rollT * extra, -LEAN_MAX.roll, LEAN_MAX.roll) - lean.roll) * k;
      lean.pitch += (clamp(pitchT * extra, -LEAN_MAX.pitch, LEAN_MAX.pitch) - lean.pitch) * k;
      lean.heave += (clamp(heaveT * extra * 0.6, -LEAN_MAX.heave, LEAN_MAX.heave) - lean.heave) * k;
      body.rotation.set(lean.pitch, 0, lean.roll);
      body.position.y = lean.heave;

      for (let i = 0; i < 4; i++) {
        const w = car.wheels[i];
        const m = mounts[i];
        const hub = wheels[i].position;
        tmp.copy(w.worldPos).sub(car.position).applyQuaternion(inv);
        if (Number.isFinite(tmp.x) && tmp.lengthSq() > 0.01) hub.copy(tmp);
        hub.x += m.side * (i < 2 ? SPACER_F : SPACER_R);
        const shellDy = lean.heave + Math.sin(lean.roll) * hub.x - Math.sin(lean.pitch) * hub.z;
        const maxY = sh.archTop + shellDy - 0.035 - R;
        if (hub.y > maxY) hub.y = maxY;
        const bump = clamp(hub.y - R, -0.22, 0.12);
        wheels[i].rotation.set(0, w.steerAngle, m.side * (CAMBER_STATIC + CAMBER_PER_M * bump), 'YXZ');
        spins[i].rotation.x = w.spinAngle;
        layoutLinks(i);
      }
      dyn.commit();
      surf.update(car, dt);
      const br = car.engine.brake > 0.05 || !!car.engine.autoBrake || !!car.engine.handbrake;
      if (br !== braking) {
        braking = br;
        applyLamps();
      }
    },
    setLights(on: boolean): void {
      lit = on;
      applyLamps();
    },
    setInteriorView(inside: boolean): void {
      cabinHidden.visible = !inside;
    },
    setDirt(m: number, sn: number): void {
      surf.setDirt(m, sn);
    },
    surface: surf,
    tailLamps: tailPts,
    tailLampWorld(i: number, out: THREE.Vector3): THREE.Vector3 {
      const p = tailPts[i] ?? tailPts[0];
      if (!p) return out.set(0, 0.8, -2).applyQuaternion(root.quaternion).add(root.position);
      return out.copy(p).applyEuler(body.rotation).add(body.position).applyQuaternion(root.quaternion).add(root.position);
    },
    setTailBoost(mult: number): void {
      const m = Math.max(1, mult);
      if (Math.abs(m - tailMult) < 0.01) return;
      tailMult = m;
      applyLamps();
    },
    dispose(): void {
      surf.dispose();
      for (const m of meshes) m.geometry.dispose();
      for (const g of [wf.tyre, wf.rim]) g.dispose();
      if (wr !== wf) for (const g of [wr.tyre, wr.rim]) g.dispose();
      dyn.geo.dispose();
      for (const m of [paintMat, trimMat, chromeMat, decalMat, lampFMat, lampRMat, glassMat, interiorMat, crewMat, tyreMat, rimMat, suspMat, lensMat, glowMatF, glowMatR]) m.dispose();
    },
  };
};

/** Quad on a surface, wound to face along its normal. */
function facingQuad(target: Tris, a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, na: THREE.Vector3, nb: THREE.Vector3, col: RGB): void {
  facingQuadUv(target, [a, b, c, d], [na, na, nb, nb], col, [
    [0, 0],
    [0, 0],
    [0, 0],
    [0, 0],
  ]);
}
const _f1 = new THREE.Vector3();
const _f2 = new THREE.Vector3();
function facingQuadUv(target: Tris, p: THREE.Vector3[], n: THREE.Vector3[], col: RGB, uv: [number, number][]): void {
  _f1.subVectors(p[1], p[0]);
  _f2.subVectors(p[2], p[0]);
  const flip = _f1.cross(_f2).dot(n[0]) < 0;
  const order = flip ? [0, 2, 1, 0, 3, 2] : [0, 1, 2, 0, 2, 3];
  for (const k of order) target.vert(p[k], n[k], col, uv[k][0], uv[k][1]);
}

let shadowTex: THREE.CanvasTexture | null = null;
export const shadowTexture = (): THREE.CanvasTexture => {
  if (shadowTex) return shadowTex;
  const cv = document.createElement('canvas');
  cv.width = 64;
  cv.height = 128;
  const g = cv.getContext('2d') as CanvasRenderingContext2D;
  // [修] 原来是 rgba(20,14,30)：贴图没标 sRGB，按线性色画出来是一块偏紫的淡色方片（跳台腾空时车下很显眼）。
  // 改成纯黑、软边（接触阴影 / 环境遮蔽的样子），并标成 sRGB。
  g.filter = 'blur(5px)';
  g.fillStyle = 'rgba(0,0,0,0.62)';
  const r = 16;
  g.beginPath();
  g.moveTo(8 + r, 8);
  g.arcTo(56, 8, 56, 120, r);
  g.arcTo(56, 120, 8, 120, r);
  g.arcTo(8, 120, 8, 8, r);
  g.arcTo(8, 8, 56, 8, r);
  g.closePath();
  g.fill();
  shadowTex = new THREE.CanvasTexture(cv);
  shadowTex.colorSpace = THREE.SRGBColorSpace;
  return shadowTex;
};

export const INK_COLOUR = INK;
