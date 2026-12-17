/**
 * 树、灌木、草、蕨、倒木、落叶、雪堆的几何生成函数（两张图和塞拉隆达共用）。
 *
 * 第四轮（植被包）重做：树冠不再是硬朗的面片锥体，而是「针叶 / 叶团卡片簇」：
 *  - 每层枝是一圈从树干伸出、向下垂的枝条卡片（贴 cards.ts 图集里的松枝，透明测试），里面一个暗色的实心小锥体撑住体积
 *    （远处 mip 以后卡片变稀时林子也不透）；
 *  - 卡片的法线不是面法线，而是以树冠中心为球心的球面法线：整棵树像一团柔和受光的体积，看不出一片片卡片；
 *  - 顶点颜色是「顶点 AO」：靠近树干、下层、里面暗，外缘、上层亮；
 *  - 颜色色相由实例颜色给（同一个模型可以是偏蓝深绿松树，也可以是橙黄落叶松）；
 *  - aSnow：卡片 / 实心锥向上的那一面的积雪权重（雪林材质里变白）。
 * 顶点颜色只放明暗（灰度）；树干 aTint = 0 不被染色。
 */
import * as THREE from 'three';
import { GeoBuilder, type RGB, rand32, linRGB, scaleRGB } from './geo';
import { cardUV, type CardRegion } from './cards';

const V = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z);
const gray = (v: number): RGB => [v, v, v];
const fract = (x: number): number => x - Math.floor(x);

const TRUNK = linRGB(0x5a4030);
const TRUNK_DARK = linRGB(0x3e2c22);

const trunk = (b: GeoBuilder, r0: number, h: number, sides: number, taper = 0.45, tex = true): void => {
  b.bark = tex ? 1 : 0;
  b.card = 0;
  for (let i = 0; i < sides; i++) {
    const a0 = (i / sides) * Math.PI * 2;
    const a1 = ((i + 1) / sides) * Math.PI * 2;
    const p0 = V(Math.cos(a0) * r0, 0, Math.sin(a0) * r0);
    const p1 = V(Math.cos(a1) * r0, 0, Math.sin(a1) * r0);
    const q0 = V(Math.cos(a0) * r0 * taper, h, Math.sin(a0) * r0 * taper);
    const q1 = V(Math.cos(a1) * r0 * taper, h, Math.sin(a1) * r0 * taper);
    b.flatTri(p0, q1, p1, TRUNK_DARK, 0, 0, TRUNK, TRUNK);
    b.flatTri(p0, q0, q1, TRUNK_DARK, 0, 0, TRUNK, TRUNK);
  }
  b.bark = 0;
};

/**
 * 一张弯曲的卡片：从 base 沿 dir 伸出 len 米，宽 width（沿 side 方向），分 segs 段，梢部按 droop 下垂。
 * 法线由 nrm(p) 给（球面法线），颜色由 ao(p, t) 给，风幅由 wind(p) 给。
 * 正面朝 side × dir 的“上”方（积雪用 gl_FrontFacing 区分上下表面）。
 */
const card = (
  b: GeoBuilder,
  region: CardRegion,
  base: THREE.Vector3,
  dir: THREE.Vector3,
  side: THREE.Vector3,
  len: number,
  width: number,
  droop: number,
  segs: number,
  nrm: (p: THREE.Vector3) => THREE.Vector3,
  ao: (p: THREE.Vector3, t: number) => number,
  wind: (p: THREE.Vector3) => number,
  snow = 0,
): void => {
  b.card = 1;
  const pts: THREE.Vector3[] = [];
  for (let s = 0; s <= segs; s++) {
    const t = s / segs;
    pts.push(base.clone().addScaledVector(dir, len * t).add(V(0, -droop * t * t, 0)));
  }
  // 卡片上表面朝上：保证 (side × dir).y >= 0，否则把 side 反过来
  const up = new THREE.Vector3().crossVectors(side, dir);
  const sd = up.y < 0 ? side.clone().multiplyScalar(-1) : side.clone();
  const geoUp = new THREE.Vector3().crossVectors(sd, dir).normalize();
  b.snow = snow * Math.max(0, geoUp.y);
  const hw = width * 0.5;
  for (let s = 0; s < segs; s++) {
    const t0 = s / segs;
    const t1 = (s + 1) / segs;
    const A = pts[s].clone().addScaledVector(sd, -hw);
    const B = pts[s].clone().addScaledVector(sd, hw);
    const C = pts[s + 1].clone().addScaledVector(sd, hw);
    const D = pts[s + 1].clone().addScaledVector(sd, -hw);
    const uA = cardUV(region, 0, t0);
    const uB = cardUV(region, 1, t0);
    const uC = cardUV(region, 1, t1);
    const uD = cardUV(region, 0, t1);
    const g = (p: THREE.Vector3, t: number): RGB => gray(ao(p, t));
    // 逆时针（从上表面看）：A → B → C、A → C → D（(B−A)×(C−A) = side×dir，朝上）
    b.triUV(A, B, C, nrm(A), nrm(B), nrm(C), g(A, t0), g(B, t0), g(C, t1), 1, wind(A), wind(B), wind(C), uA, uB, uC);
    b.triUV(A, C, D, nrm(A), nrm(C), nrm(D), g(A, t0), g(C, t1), g(D, t1), 1, wind(A), wind(C), wind(D), uA, uC, uD);
  }
  b.card = 0;
  b.snow = 0;
};

export interface PineOpts {
  seed: number;
  /** 总高（米）。 */
  height: number;
  /** 最下层枝的半径（米）。 */
  radius: number;
  /** 层数。 */
  tiers: number;
  /** 每层的枝条卡片数。 */
  branches?: number;
  /** 每张枝条卡片分几段（1 = 平板，2 = 中间一折下垂）。 */
  segs?: number;
  /** 有积雪权重（雪林）。 */
  snow?: boolean;
  /** 稀疏（落叶松）：层少枝稀，树冠更细。 */
  sparse?: boolean;
  /** 远处简化版。 */
  far?: boolean;
}

/** 针叶卡片簇松树：每层一圈下垂的枝条卡片 + 一个暗的实心小锥，球面法线，顶点 AO。 */
export const pineGeometry = (o: PineOpts): THREE.BufferGeometry => {
  const r = rand32(o.seed);
  const b = new GeoBuilder();
  const H = o.height;
  const T = o.tiers;
  const nB = o.branches ?? (o.far ? 5 : 8);
  const segs = o.segs ?? (o.far ? 1 : 2);
  const R0 = o.radius;
  const baseY = H * (o.sparse ? 0.22 : 0.14);
  trunk(b, R0 * (o.far ? 0.1 : 0.085), H * 0.7, o.far ? 3 : 5, 0.4, !o.far);
  // 树冠椭球（球面法线的球心和半径）
  const cy = baseY + (H - baseY) * 0.42;
  const ry = (H - baseY) * 0.62;
  const nrm = (p: THREE.Vector3): THREE.Vector3 => V(p.x / R0, (p.y - cy) / ry + 0.35, p.z / R0);
  const wind = (p: THREE.Vector3): number => 0.04 + 0.5 * Math.max(0, p.y / H) ** 2 + 0.12 * Math.hypot(p.x, p.z) / R0;
  const span = H - baseY;
  // 树心：一根从下层枝到树梢的暗色细长锥（层与层的缝里看进去是暗的树心，而不是透过去的天）
  if (!o.far) {
    const k = 6;
    const cr = R0 * (o.sparse ? 0.3 : 0.42);
    const y0 = baseY;
    const apex = V(0, baseY + span * 0.92, 0);
    for (let i = 0; i < k; i++) {
      const a0 = (i / k) * Math.PI * 2;
      const a1 = ((i + 1) / k) * Math.PI * 2;
      const p0 = V(Math.cos(a0) * cr, y0, Math.sin(a0) * cr);
      const p1 = V(Math.cos(a1) * cr, y0, Math.sin(a1) * cr);
      const fn = new THREE.Vector3().subVectors(p1, apex).cross(new THREE.Vector3().subVectors(p0, apex));
      const outward = fn.x * (p0.x + p1.x) + fn.z * (p0.z + p1.z) > 0;
      const [qa, qb] = outward ? [p1, p0] : [p0, p1];
      b.snow = 0;
      b.tri(apex, qa, qb, nrm(apex), nrm(qa), nrm(qb), gray(0.4), gray(0.26), gray(0.26), 1, wind(apex), wind(qa), wind(qb));
    }
  }
  for (let t = 0; t < T; t++) {
    const f = T === 1 ? 0 : t / (T - 1);
    const y = baseY + span * 0.86 * Math.pow(f, 0.9);
    const rr = R0 * (1 - f * 0.82) * (0.9 + r() * 0.2);
    const droop = rr * (0.32 + r() * 0.16);
    const twist = r() * Math.PI * 2;
    const lv = 0.7 + 0.3 * f;
    // 实心小锥（暗）：撑住体积，远处卡片变稀时也不透（近处只在下面几层，上层靠树心）
    if (o.far || f < 0.5) {
      const k = o.far ? 5 : 6;
      // 近处的实心锥小而暗（只当“树冠里面的阴影”），远处的大一些（卡片 mip 以后变稀时撑住轮廓）
      const cr = rr * (o.far ? 0.78 : 0.48);
      const apex = V(0, y + rr * (o.far ? 0.95 : 0.32), 0);
      b.card = 0;
      for (let i = 0; i < k; i++) {
        const a0 = twist + (i / k) * Math.PI * 2;
        const a1 = twist + ((i + 1) / k) * Math.PI * 2;
        const p0 = V(Math.cos(a0) * cr, y - droop * 0.35, Math.sin(a0) * cr);
        const p1 = V(Math.cos(a1) * cr, y - droop * 0.35, Math.sin(a1) * cr);
        // 外表面为正面（积雪看 gl_FrontFacing）
        const fn = new THREE.Vector3().subVectors(p1, apex).cross(new THREE.Vector3().subVectors(p0, apex)).normalize();
        const outward = fn.x * (p0.x + p1.x) + fn.z * (p0.z + p1.z) > 0;
        const [qa, qb] = outward ? [p1, p0] : [p0, p1];
        b.snow = o.snow ? Math.abs(fn.y) * 0.55 : 0;
        const c = gray((o.far ? 0.5 : 0.34) * lv);
        b.tri(apex, qa, qb, nrm(apex), nrm(qa), nrm(qb), gray(0.55 * lv), c, c, 1, wind(apex), wind(qa), wind(qb));
      }
      b.snow = 0;
    }
    // 枝条卡片
    const n = Math.max(3, Math.round(nB * (1 - f * 0.45)));
    for (let k = 0; k < n; k++) {
      const a = twist + ((k + (r() - 0.5) * 0.5) / n) * Math.PI * 2;
      const d = V(Math.cos(a), 0.05 + r() * 0.1, Math.sin(a)).normalize();
      // 横向：水平、绕枝条轴随机滚一点，侧面看过去卡片不是一条线
      const roll = (r() - 0.5) * 0.9;
      const side = V(-Math.sin(a), 0, Math.cos(a)).multiplyScalar(Math.cos(roll)).add(V(0, Math.sin(roll), 0));
      // 奇数号枝条落在本层和下一层之间（错层）：层与层之间不再露一道缝
      const half = k % 2 === 1 && t > 0 ? (span * 0.86) / Math.max(1, T - 1) * 0.5 : 0;
      const base = V(Math.cos(a) * R0 * 0.06, y + rr * 0.08 - half, Math.sin(a) * R0 * 0.06);
      const len = rr * (1.0 + r() * 0.25) * (half > 0 ? 1.12 : 1);
      const width = rr * (o.sparse ? 0.85 : 1.25) * (0.85 + r() * 0.3);
      const ao = (p: THREE.Vector3, tt: number): number => {
        const radial = Math.min(1, Math.hypot(p.x, p.z) / Math.max(0.3, rr));
        return lv * (0.5 + 0.55 * radial) * (0.86 + 0.14 * tt);
      };
      card(b, 'pine', base, d, side, len, width, droop, segs, nrm, ao, wind, o.snow ? 1 : 0);
    }
  }
  // 树梢：两张交叉的竖卡片
  {
    const topY = baseY + span * 0.86;
    const h = H - topY + 0.3;
    for (let k = 0; k < 2; k++) {
      const a = (k / 2) * Math.PI + r();
      const side = V(Math.cos(a), 0, Math.sin(a));
      const w = R0 * 0.32;
      card(b, 'pine', V(0, topY - 0.25, 0), V(0, 1, 0), side, h, w, 0, 1, nrm, (_p, tt) => 0.85 + 0.2 * tt, wind, 0);
    }
  }
  return b.build();
};

/** 阔叶树（秋天的橙黄红）：树干 + 几根粗枝 + 一团团叶片卡片（每团三张交叉卡片），实心小团撑体积，球面法线。 */
export const broadleafGeometry = (seed: number, height: number, far = false): THREE.BufferGeometry => {
  const r = rand32(seed);
  const b = new GeoBuilder();
  const crownY = height * 0.62;
  const crownR = height * 0.3;
  trunk(b, height * 0.045, height * 0.6, far ? 3 : 5, 0.5, !far);
  const nrm = (p: THREE.Vector3): THREE.Vector3 => V(p.x / crownR, ((p.y - crownY) / crownR) * 0.85 + 0.3, p.z / crownR);
  const wind = (p: THREE.Vector3): number => 0.06 + 0.3 * Math.max(0, p.y / height);
  const ao = (p: THREE.Vector3): number => {
    const d = Math.hypot(p.x, (p.y - crownY) * 0.9, p.z) / crownR;
    return 0.48 + 0.55 * Math.min(1, d) + 0.12 * Math.max(0, (p.y - crownY) / crownR);
  };
  // 实心小团
  const ico = new THREE.IcosahedronGeometry(1, 0);
  const pa = ico.getAttribute('position');
  const core = (c: THREE.Vector3, s: number): void => {
    for (let i = 0; i < pa.count; i += 3) {
      const vs = [0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(pa, i + k).multiplyScalar(s).add(c));
      const cc = vs.map((p) => gray(ao(p) * 0.6));
      b.tri(vs[0], vs[1], vs[2], nrm(vs[0]), nrm(vs[1]), nrm(vs[2]), cc[0], cc[1], cc[2], 1, wind(vs[0]), wind(vs[1]), wind(vs[2]));
    }
  };
  core(V(0, crownY, 0), crownR * 0.55);
  const clumps = far ? 4 : 11;
  for (let k = 0; k < clumps; k++) {
    const a = r() * Math.PI * 2;
    const el = (r() - 0.35) * 1.4;
    const d = crownR * (k === 0 ? 0.1 : 0.55 + r() * 0.35);
    const c = V(Math.cos(a) * Math.cos(el) * d, crownY + Math.sin(el) * d * 0.85, Math.sin(a) * Math.cos(el) * d);
    const s = crownR * (0.75 + r() * 0.35);
    const cards = far ? 2 : 3;
    for (let j = 0; j < cards; j++) {
      // 随机朝向的交叉卡片（以团中心为中心）
      const ax = V(r() - 0.5, (r() - 0.5) * 0.6, r() - 0.5).normalize();
      const side = new THREE.Vector3().crossVectors(ax, V(r() - 0.5, r() - 0.5, r() - 0.5)).normalize();
      const dir = new THREE.Vector3().crossVectors(side, ax).normalize();
      card(b, 'leaf', c.clone().addScaledVector(dir, -s * 0.5), dir, side, s, s, 0, 1, nrm, (p) => ao(p), wind);
    }
  }
  ico.dispose();
  return b.build();
};

/** 灌木：贴地的几团叶片卡片 + 实心小团。 */
export const bushGeometry = (seed: number, size = 1, lowCount = false): THREE.BufferGeometry => {
  const r = rand32(seed);
  const b = new GeoBuilder();
  const cy = size * 0.45;
  const nrm = (p: THREE.Vector3): THREE.Vector3 => V(p.x, (p.y - cy) * 1.2 + size * 0.35, p.z);
  const wind = (p: THREE.Vector3): number => 0.08 * Math.min(1, p.y / size);
  const ao = (p: THREE.Vector3): number => 0.45 + 0.6 * Math.min(1, Math.hypot(p.x, p.y - cy * 0.6, p.z) / (size * 0.75));
  const ico = new THREE.IcosahedronGeometry(1, 0);
  const pa = ico.getAttribute('position');
  for (let i = 0; i < pa.count; i += 3) {
    const vs = [0, 1, 2].map((k) => {
      const v = new THREE.Vector3().fromBufferAttribute(pa, i + k);
      return V(v.x * size * 0.45, Math.max(0, cy * 0.8 + v.y * size * 0.32), v.z * size * 0.45);
    });
    b.tri(vs[0], vs[1], vs[2], nrm(vs[0]), nrm(vs[1]), nrm(vs[2]), gray(0.35), gray(0.4), gray(0.4), 1, 0, 0, 0);
  }
  ico.dispose();
  const clumps = lowCount ? 3 : 5;
  for (let k = 0; k < clumps; k++) {
    const a = (k / clumps) * Math.PI * 2 + r();
    const d = k === 0 ? 0 : size * (0.3 + r() * 0.2);
    const c = V(Math.cos(a) * d, cy + (r() - 0.3) * size * 0.3, Math.sin(a) * d);
    const s = size * (0.75 + r() * 0.3);
    for (let j = 0; j < 2; j++) {
      const ax = V(r() - 0.5, 0.2 + r() * 0.5, r() - 0.5).normalize();
      const side = new THREE.Vector3().crossVectors(ax, V(r() - 0.5, r() - 0.5, r() - 0.5)).normalize();
      const dir = new THREE.Vector3().crossVectors(side, ax).normalize();
      card(b, 'leaf', c.clone().addScaledVector(dir, -s * 0.5), dir, side, s, s, 0, 1, nrm, (p) => ao(p), wind);
    }
  }
  return b.build();
};

/**
 * 草丛：几张竖着、向外弯的草丛卡片（每张贴几十片草叶），星形排开；法线偏上（整丛受光一致，不会一片片闪）。
 * 根暗梢亮靠贴图 + 顶点色；风幅按高度。`tall` 的高干草穗是同一张图拉高。
 */
export const grassGeometry = (seed: number, opts: { cards: number; height: number; width: number; segs?: number; lean?: number }): THREE.BufferGeometry => {
  const r = rand32(seed);
  const b = new GeoBuilder();
  const segs = opts.segs ?? 2;
  const H = opts.height;
  const nrm = (p: THREE.Vector3): THREE.Vector3 => V(p.x * 0.5, 1, p.z * 0.5);
  const wind = (p: THREE.Vector3): number => Math.max(0, p.y / H) ** 1.5;
  for (let k = 0; k < opts.cards; k++) {
    const a = (k / opts.cards) * Math.PI + (r() - 0.5) * 0.6;
    const side = V(Math.cos(a), 0, Math.sin(a));
    const off = V((r() - 0.5) * opts.width * 0.35, 0, (r() - 0.5) * opts.width * 0.35);
    const h = H * (0.7 + r() * 0.5);
    // 向外倾一点（垂直于卡片的方向），分段弯
    const outward = V(-Math.sin(a), 0, Math.cos(a)).multiplyScalar((r() < 0.5 ? -1 : 1) * (opts.lean ?? 0.25));
    const dir = V(outward.x, 1, outward.z).normalize();
    card(b, 'grass', V(off.x, -0.02, off.z), dir, side, h, opts.width * (0.8 + r() * 0.4), h * 0.12, segs, nrm, (_p, t) => 0.45 + 0.45 * t, wind);
  }
  return b.build();
};

/** 蕨：一圈向外拱起、梢部下垂的羽状叶卡片。 */
export const fernGeometry = (seed: number, size = 1, fronds = 7): THREE.BufferGeometry => {
  const r = rand32(seed);
  const b = new GeoBuilder();
  const nrm = (p: THREE.Vector3): THREE.Vector3 => V(p.x * 0.6, 1, p.z * 0.6);
  const wind = (p: THREE.Vector3): number => 0.4 * Math.min(1, Math.hypot(p.x, p.z) / size);
  for (let k = 0; k < fronds; k++) {
    const a = (k / fronds) * Math.PI * 2 + (r() - 0.5) * 0.5;
    const dir = V(Math.cos(a), 0.9 + r() * 0.5, Math.sin(a)).normalize();
    const side = V(-Math.sin(a), 0, Math.cos(a));
    const len = size * (0.8 + r() * 0.4);
    card(b, 'fern', V(0, 0, 0), dir, side, len, len * 0.55, len * 0.75, 3, nrm, (_p, t) => 0.5 + 0.55 * t, wind);
  }
  return b.build();
};

/** 倒木：躺倒的六棱木头（贴树皮），两头切面浅色，带一两根断枝。 */
export const logGeometry = (seed: number, length = 4.5, radius = 0.28): THREE.BufferGeometry => {
  const r = rand32(seed);
  const b = new GeoBuilder();
  const k = 6;
  const ring = (x: number, rad: number): THREE.Vector3[] => {
    const out: THREE.Vector3[] = [];
    for (let i = 0; i < k; i++) {
      const a = (i / k) * Math.PI * 2;
      out.push(V(x, rad + Math.sin(a) * rad, Math.cos(a) * rad));
    }
    return out;
  };
  const r0 = ring(-length / 2, radius);
  const r1 = ring(length / 2, radius * 0.8);
  b.bark = 1;
  for (let i = 0; i < k; i++) {
    const j = (i + 1) % k;
    // 树皮投影是绕 y 轴的圆柱：倒木横躺，纹理会是横向的，看上去像顺着木头的纹
    b.flatTri(r0[i], r1[j], r1[i], TRUNK, 0, 0);
    b.flatTri(r0[i], r0[j], r1[j], TRUNK_DARK, 0, 0, TRUNK, TRUNK);
  }
  b.bark = 0;
  const cut = linRGB(0xb08a60);
  const c0 = V(-length / 2, radius, 0);
  const c1 = V(length / 2, radius * 0.8, 0);
  for (let i = 0; i < k; i++) {
    const j = (i + 1) % k;
    b.flatTri(c0, r0[j], r0[i], cut, 0, 0);
    b.flatTri(c1, r1[i], r1[j], cut, 0, 0);
  }
  // 断枝
  for (let n = 0; n < 2; n++) {
    const x = (r() - 0.5) * length * 0.6;
    const a = r() * Math.PI;
    const p0 = V(x, radius * 1.6, 0);
    const p1 = V(x + 0.3, radius * 1.6 + 0.6 + r() * 0.4, Math.cos(a) * 0.3);
    const w = 0.05;
    b.flatTri(V(p0.x - w, p0.y, p0.z), V(p1.x, p1.y, p1.z), V(p0.x + w, p0.y, p0.z), TRUNK_DARK, 0, 0);
    b.flatTri(V(p0.x, p0.y, p0.z - w), V(p1.x, p1.y, p1.z), V(p0.x, p0.y, p0.z + w), TRUNK_DARK, 0, 0);
  }
  return b.build();
};

/** 落叶：地上一小片零散的小三角，平铺。 */
export const leafLitterGeometry = (seed: number, radius = 0.9, count = 16): THREE.BufferGeometry => {
  const r = rand32(seed);
  const b = new GeoBuilder();
  const up = V(0, 1, 0);
  for (let i = 0; i < count; i++) {
    const a = r() * Math.PI * 2;
    const d = Math.sqrt(r()) * radius;
    const cx = Math.cos(a) * d;
    const cz = Math.sin(a) * d;
    const s = 0.06 + r() * 0.07;
    const rot = r() * Math.PI * 2;
    const y = 0.025 + r() * 0.02;
    const p = (k: number): THREE.Vector3 => V(cx + Math.cos(rot + (k * Math.PI * 2) / 3) * s, y, cz + Math.sin(rot + (k * Math.PI * 2) / 3) * s * 0.6);
    const c = gray(0.7 + r() * 0.4);
    b.tri(p(0), p(2), p(1), up, up, up, c, c, c, 1, 0, 0, 0);
  }
  return b.build();
};

/** 雪堆：压扁的切面半球，边缘不规则。 */
export const snowMoundGeometry = (seed: number): THREE.BufferGeometry => {
  const b = new GeoBuilder();
  const ico = new THREE.IcosahedronGeometry(1, 1);
  const pa = ico.getAttribute('position');
  for (let i = 0; i < pa.count; i += 3) {
    const vs = [0, 1, 2].map((k) => {
      const v = new THREE.Vector3().fromBufferAttribute(pa, i + k);
      const j = 0.85 + 0.25 * fract(Math.sin(v.x * 21.7 + v.z * 13.3 + seed) * 5531.3);
      return V(v.x * j, Math.max(-0.05, v.y * 0.42 * j), v.z * j);
    });
    if (vs.every((v) => v.y <= -0.04)) continue;
    const nrm = (p: THREE.Vector3): THREE.Vector3 => V(p.x * 0.6, 1, p.z * 0.6);
    const col = (p: THREE.Vector3): RGB => (p.y > 0.12 ? [1, 1, 1] : scaleRGB([0.86, 0.9, 1], 1));
    b.tri(vs[0], vs[1], vs[2], nrm(vs[0]), nrm(vs[1]), nrm(vs[2]), col(vs[0]), col(vs[1]), col(vs[2]), 1, 0, 0, 0);
  }
  ico.dispose();
  return b.build();
};
