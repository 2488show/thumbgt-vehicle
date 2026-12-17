/**
 * 树、灌木、草、落叶、雪堆的几何生成函数（两张图和塞拉隆达共用）。
 *
 * 顶点颜色只放明暗（灰度），色相交给实例颜色（setColorAt）：同一个松树模型可以是偏蓝深绿、也可以是秋天的橙黄落叶松，
 * 一种模型一次绘制。树干、积雪的顶点 aTint=0，不被染色。
 * 法线：树冠用“从树干往外再往上”的软法线，低角度阳光下是一团有体积的树，而不是一块块硬切面。
 */
import * as THREE from 'three';
import { GeoBuilder, type RGB, rand32, linRGB, scaleRGB } from './geo';

const V = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z);
const gray = (v: number): RGB => [v, v, v];

const TRUNK = linRGB(0x5a4030);
const TRUNK_DARK = linRGB(0x3e2c22);
const SNOW = linRGB(0xeef3fa);
const SNOW_SHADE = linRGB(0xc9d8ec);

export interface PineOpts {
  seed: number;
  /** 总高（米）。 */
  height: number;
  /** 最下层枝的半径（米）。 */
  radius: number;
  /** 层数。 */
  tiers: number;
  /** 每层边缘的枝尖数。 */
  tips?: number;
  /** 枝层上有积雪。 */
  snow?: boolean;
  /** 稀疏（落叶松）：层与层之间露缝，缺口更深。 */
  sparse?: boolean;
  /** 远处简化版：枝尖少。 */
  far?: boolean;
  /** 单独做下底面（材质是单面时才需要）。 */
  underside?: boolean;
}

/** 层叠锥体的松树：每层是一圈参差的枝尖（星形锥面），尖端下垂，层层相叠。 */
export const pineGeometry = (o: PineOpts): THREE.BufferGeometry => {
  const r = rand32(o.seed);
  const b = new GeoBuilder();
  const H = o.height;
  const T = o.tiers;
  const n = o.tips ?? (o.far ? 5 : 9);
  const trunkTop = H * 0.62;
  const trunkR = o.radius * (o.far ? 0.1 : 0.085);
  const baseY = H * (o.sparse ? 0.2 : 0.13);
  // 树干（五棱柱，远处三棱）
  {
    const k = o.far ? 3 : 5;
    b.bark = o.far ? 0 : 1;
    for (let i = 0; i < k; i++) {
      const a0 = (i / k) * Math.PI * 2;
      const a1 = ((i + 1) / k) * Math.PI * 2;
      const p0 = V(Math.cos(a0) * trunkR, 0, Math.sin(a0) * trunkR);
      const p1 = V(Math.cos(a1) * trunkR, 0, Math.sin(a1) * trunkR);
      const q0 = V(Math.cos(a0) * trunkR * 0.45, trunkTop, Math.sin(a0) * trunkR * 0.45);
      const q1 = V(Math.cos(a1) * trunkR * 0.45, trunkTop, Math.sin(a1) * trunkR * 0.45);
      b.flatTri(p0, q1, p1, TRUNK_DARK, 0, 0, TRUNK, TRUNK);
      b.flatTri(p0, q0, q1, TRUNK_DARK, 0, 0, TRUNK, TRUNK);
    }
    b.bark = 0;
  }
  const up = V(0, 1, 0);
  const span = H - baseY;
  const tierH = (span / T) * (o.sparse ? 1.35 : 1.85);
  for (let t = 0; t < T; t++) {
    const f = T === 1 ? 0 : t / (T - 1);
    const yb = baseY + (span - tierH) * Math.pow(f, 0.92);
    const ya = Math.min(H, yb + tierH * (t === T - 1 ? 1.25 : 1));
    const rr = o.radius * (1 - f * 0.8) * (0.9 + r() * 0.2);
    const droop = rr * (0.18 + r() * 0.14);
    const twist = r() * Math.PI * 2;
    const apex = V((r() - 0.5) * 0.08 * rr, ya, (r() - 0.5) * 0.08 * rr);
    // 边缘：枝尖和缺口交替
    const rim: THREE.Vector3[] = [];
    const isTip: boolean[] = [];
    for (let k = 0; k < n * 2; k++) {
      const a = twist + (k / (n * 2)) * Math.PI * 2 + (r() - 0.5) * 0.25;
      const tip = k % 2 === 0;
      const rad = tip ? rr * (0.92 + r() * 0.2) : rr * (o.sparse ? 0.5 : 0.68) * (0.9 + r() * 0.2);
      const y = tip ? yb - droop * (0.7 + r() * 0.6) : yb + droop * 0.4;
      rim.push(V(Math.cos(a) * rad, y, Math.sin(a) * rad));
      isTip.push(tip);
    }
    // 明暗：越靠上越亮，枝尖亮、缺口暗、里面暗。
    const lv = 0.78 + f * 0.26;
    const cApex = gray(lv * 0.8);
    const wA = 0.05 + 0.45 * (ya / H) ** 2;
    for (let k = 0; k < rim.length; k++) {
      const p = rim[k];
      const q = rim[(k + 1) % rim.length];
      const np = V(p.x, 0, p.z).normalize().multiplyScalar(1).add(V(0, 0.75, 0));
      const nq = V(q.x, 0, q.z).normalize().multiplyScalar(1).add(V(0, 0.75, 0));
      const cp = gray(lv * (isTip[k] ? 1.08 : 0.74));
      const cq = gray(lv * (isTip[(k + 1) % rim.length] ? 1.08 : 0.74));
      const wp = wA + (isTip[k] ? 0.12 : 0.05) * (0.4 + f);
      const wq = wA + (isTip[(k + 1) % rim.length] ? 0.12 : 0.05) * (0.4 + f);
      b.tri(apex, q, p, up, nq, np, cApex, cq, cp, 1, wA, wq, wp);
      if (!o.far && o.underside) {
        // 下底面：从树干上一点到边缘，暗色（默认不做：树的材质是双面的，背面就是下底面）
        const hub = V(0, yb + tierH * 0.28, 0);
        const dn = V(0, -1, 0);
        b.tri(hub, p, q, dn, V(p.x, -0.3, p.z), V(q.x, -0.3, q.z), gray(0.42), gray(0.6 * lv), gray(0.6 * lv), 1, wA * 0.6, wp, wq);
      }
    }
    if (o.snow) {
      // 积雪：贴着上表面的一层白（比枝层小一圈，略浮起），边缘有点蓝影。
      const cap = 0.8 - r() * 0.12;
      const lift = 0.06 + rr * 0.02;
      const capRim = rim.map((p) => {
        const q = new THREE.Vector3().lerpVectors(apex, p, cap);
        q.y += lift;
        return q;
      });
      const capApex = apex.clone();
      capApex.y += lift * 0.5;
      for (let k = 0; k < capRim.length; k++) {
        const p = capRim[k];
        const q = capRim[(k + 1) % capRim.length];
        const np = V(p.x * 0.35, 1, p.z * 0.35);
        const nq = V(q.x * 0.35, 1, q.z * 0.35);
        b.tri(capApex, q, p, up, nq, np, SNOW, isTip[(k + 1) % rim.length] ? SNOW_SHADE : SNOW, isTip[k] ? SNOW_SHADE : SNOW, 0, wA, wA, wA);
      }
    }
  }
  return b.build();
};

/** 球团状的阔叶树（秋天的橙黄树）：树干 + 几团切面球，软法线从每团的中心往外。 */
export const broadleafGeometry = (seed: number, height: number, far = false, snow = false): THREE.BufferGeometry => {
  const r = rand32(seed);
  const b = new GeoBuilder();
  const tr = height * 0.045;
  const trunkH = height * 0.55;
  b.bark = far ? 0 : 1;
  for (let i = 0; i < (far ? 3 : 5); i++) {
    const k = far ? 3 : 5;
    const a0 = (i / k) * Math.PI * 2;
    const a1 = ((i + 1) / k) * Math.PI * 2;
    const p0 = V(Math.cos(a0) * tr, 0, Math.sin(a0) * tr);
    const p1 = V(Math.cos(a1) * tr, 0, Math.sin(a1) * tr);
    const q0 = V(Math.cos(a0) * tr * 0.5, trunkH, Math.sin(a0) * tr * 0.5);
    const q1 = V(Math.cos(a1) * tr * 0.5, trunkH, Math.sin(a1) * tr * 0.5);
    b.flatTri(p0, q1, p1, TRUNK_DARK, 0, 0, TRUNK, TRUNK);
    b.flatTri(p0, q0, q1, TRUNK_DARK, 0, 0, TRUNK, TRUNK);
  }
  b.bark = 0;
  const ico = new THREE.IcosahedronGeometry(1, 0);
  const pa = ico.getAttribute('position');
  const blobs = far ? 2 : 9;
  const crownY = height * 0.62;
  const crownR = height * 0.27;
  for (let k = 0; k < blobs; k++) {
    const a = r() * Math.PI * 2;
    const d = k === 0 ? 0 : crownR * (0.35 + r() * 0.35);
    const c = V(Math.cos(a) * d, crownY + (k === 0 ? 0 : (r() - 0.3) * crownR * 0.9), Math.sin(a) * d);
    const s = crownR * (k === 0 ? 0.8 : 0.42 + r() * 0.28);
    const sy = s * (0.85 + r() * 0.25);
    const verts: THREE.Vector3[] = [];
    for (let i = 0; i < pa.count; i++) {
      const v = new THREE.Vector3().fromBufferAttribute(pa, i);
      // 顶点按方向哈希抖一抖，边缘不规则
      const j = 0.82 + 0.3 * fract(Math.sin(v.x * 12.9898 + v.y * 78.233 + v.z * 37.719 + seed) * 43758.5);
      verts.push(V(c.x + v.x * s * j, c.y + v.y * sy * j, c.z + v.z * s * j));
    }
    const idx = ico.index;
    const count = idx ? idx.count : pa.count;
    for (let i = 0; i < count; i += 3) {
      const ia = idx ? idx.getX(i) : i;
      const ib = idx ? idx.getX(i + 1) : i + 1;
      const ic = idx ? idx.getX(i + 2) : i + 2;
      const A = verts[ia];
      const B = verts[ib];
      const C = verts[ic];
      const shade = (p: THREE.Vector3): RGB => gray(0.62 + 0.42 * Math.min(1, Math.max(0, (p.y - (crownY - crownR)) / (crownR * 2))));
      // 一半软法线（从团中心往外）一半面法线：既有体积又看得出切面
      const fn = new THREE.Vector3().subVectors(C, B).cross(new THREE.Vector3().subVectors(A, B)).normalize();
      const nrm = (p: THREE.Vector3): THREE.Vector3 => V(p.x - c.x, (p.y - c.y) * 0.8 + s * 0.3, p.z - c.z).normalize().add(fn.clone().multiplyScalar(0.45));
      const w = (p: THREE.Vector3): number => 0.08 + 0.22 * Math.max(0, p.y / height);
      b.tri(A, B, C, nrm(A), nrm(B), nrm(C), shade(A), shade(B), shade(C), 1, w(A), w(B), w(C));
      if (snow && A.y > c.y && B.y > c.y && C.y > c.y) {
        const l = 0.05;
        b.tri(V(A.x, A.y + l, A.z), V(B.x, B.y + l, B.z), V(C.x, C.y + l, C.z), up0, up0, up0, SNOW, SNOW, SNOW, 0, w(A), w(B), w(C));
      }
    }
  }
  ico.dispose();
  return b.build();
};
const up0 = V(0, 1, 0);
const fract = (x: number): number => x - Math.floor(x);

/** 灌木：贴地的几团小切面球，比阔叶树矮胖。 */
export const bushGeometry = (seed: number, size = 1): THREE.BufferGeometry => {
  const r = rand32(seed);
  const b = new GeoBuilder();
  const ico = new THREE.IcosahedronGeometry(1, 0);
  const pa = ico.getAttribute('position');
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * Math.PI * 2 + r();
    const d = k === 0 ? 0 : 0.35 * size;
    const c = V(Math.cos(a) * d, 0.3 * size + r() * 0.1 * size, Math.sin(a) * d);
    const s = size * (k === 0 ? 0.6 : 0.42 + r() * 0.12);
    const verts: THREE.Vector3[] = [];
    for (let i = 0; i < pa.count; i++) {
      const v = new THREE.Vector3().fromBufferAttribute(pa, i);
      const j = 0.8 + 0.35 * fract(Math.sin(v.x * 17.1 + v.y * 41.3 + v.z * 9.7 + seed + k) * 9631.7);
      verts.push(V(c.x + v.x * s * j, Math.max(0, c.y + v.y * s * 0.75 * j), c.z + v.z * s * j));
    }
    for (let i = 0; i < verts.length; i += 3) {
      const A = verts[i];
      const B = verts[i + 1];
      const C = verts[i + 2];
      const nrm = (p: THREE.Vector3): THREE.Vector3 => V(p.x - c.x, p.y - c.y + s * 0.5, p.z - c.z);
      const sh = (p: THREE.Vector3): RGB => gray(0.55 + 0.5 * Math.min(1, p.y / (size * 0.8)));
      const w = (p: THREE.Vector3): number => 0.08 * Math.min(1, p.y / size);
      b.tri(A, B, C, nrm(A), nrm(B), nrm(C), sh(A), sh(B), sh(C), 1, w(A), w(B), w(C));
    }
  }
  ico.dispose();
  return b.build();
};

/**
 * 草丛：一簇细叶（每片两段，向外弯），根部暗、尖亮；法线偏上，阳光下整簇是亮的，不会一片片闪。
 * `tall` 是秋天高高的干草穗。
 */
export const grassGeometry = (seed: number, opts: { blades: number; height: number; spread: number; width?: number; segs?: number }): THREE.BufferGeometry => {
  const r = rand32(seed);
  const b = new GeoBuilder();
  const segs = opts.segs ?? 2;
  const w0 = opts.width ?? 0.05;
  for (let i = 0; i < opts.blades; i++) {
    const a = r() * Math.PI * 2;
    const rb = Math.sqrt(r()) * opts.spread;
    const bx = Math.cos(a) * rb;
    const bz = Math.sin(a) * rb;
    const h = opts.height * (0.55 + r() * 0.6);
    const lean = (0.2 + r() * 0.5) * h;
    const la = a + (r() - 0.5) * 1.2;
    const lx = Math.cos(la);
    const lz = Math.sin(la);
    // 叶片的宽度方向：和倾倒方向垂直
    const px = -lz;
    const pz = lx;
    const nUp = V(lx * 0.35, 1, lz * 0.35);
    let prevL = V(bx - px * w0, 0, bz - pz * w0);
    let prevR = V(bx + px * w0, 0, bz + pz * w0);
    for (let s = 1; s <= segs; s++) {
      const t = s / segs;
      const off = lean * t * t;
      const y = h * (t - 0.12 * t * t);
      const ww = w0 * (1 - t) * 1.0;
      const cx = bx + lx * off;
      const cz = bz + lz * off;
      const cPrev = gray(0.42 + 0.58 * ((s - 1) / segs));
      const cNow = gray(0.42 + 0.58 * t);
      const wPrev = ((s - 1) / segs) ** 1.5;
      const wNow = t ** 1.5;
      if (s < segs) {
        const L = V(cx - px * ww, y, cz - pz * ww);
        const R = V(cx + px * ww, y, cz + pz * ww);
        b.tri(prevL, prevR, R, nUp, nUp, nUp, cPrev, cPrev, cNow, 1, wPrev, wPrev, wNow);
        b.tri(prevL, R, L, nUp, nUp, nUp, cPrev, cNow, cNow, 1, wPrev, wNow, wNow);
        prevL = L;
        prevR = R;
      } else {
        const tip = V(cx, y, cz);
        b.tri(prevL, prevR, tip, nUp, nUp, nUp, cPrev, cPrev, cNow, 1, wPrev, wPrev, wNow);
      }
    }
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
