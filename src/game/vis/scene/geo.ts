/**
 * 景包的小工具：可写自定义法线的三角形汤、确定性随机数、颜色换算。
 *
 * 和 toon.ts 的 Soup 不同，这里每个顶点可以有自己的法线（树冠用“从树干往外”的法线，看起来是软的体积而不是硬切面），
 * 另外带两个植被用的顶点属性：
 *  - aTint：1 表示这个顶点吃实例颜色（树冠、草叶），0 表示不吃（树干、积雪）；
 *  - aWind：风吹的幅度（树梢、草尖大，根部 0）。
 */
import * as THREE from 'three';

export type RGB = [number, number, number];

const _c = new THREE.Color();
/** sRGB 十六进制 → 线性 rgb（顶点颜色用线性）。 */
export const linRGB = (hex: number): RGB => {
  _c.setHex(hex);
  return [_c.r, _c.g, _c.b];
};
export const mixRGB = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const scaleRGB = (a: RGB, k: number): RGB => [a[0] * k, a[1] * k, a[2] * k];

/** mulberry32：给定种子的确定性随机数。 */
export const rand32 = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/** 整数格点哈希 → [0,1)。 */
export const hash2 = (x: number, z: number, seed = 0): number => {
  let h = Math.imul(Math.floor(x) | 0, 374761393) ^ Math.imul(Math.floor(z) | 0, 668265263) ^ Math.imul(seed | 0, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

/** 平滑值噪声，输出约 -1..1。 */
export const vnoise = (x: number, z: number, seed = 0): number => {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  let fx = x - ix;
  let fz = z - iz;
  fx = fx * fx * (3 - 2 * fx);
  fz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz, seed);
  const b = hash2(ix + 1, iz, seed);
  const c = hash2(ix, iz + 1, seed);
  const d = hash2(ix + 1, iz + 1, seed);
  return ((a + (b - a) * fx) * (1 - fz) + (c + (d - c) * fx) * fz) * 2 - 1;
};

/** 分形噪声（3 层），约 -1..1。 */
export const fbm = (x: number, z: number, seed = 0): number => vnoise(x, z, seed) * 0.57 + vnoise(x * 2.03, z * 2.03, seed + 17) * 0.29 + vnoise(x * 4.1, z * 4.1, seed + 41) * 0.14;

export const smoothstep = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export class GeoBuilder {
  private pos: number[] = [];
  private nor: number[] = [];
  private col: number[] = [];
  private tint: number[] = [];
  private wind: number[] = [];
  private barkA: number[] = [];
  private uvA: number[] = [];
  private cardA: number[] = [];
  private snowA: number[] = [];
  /** 之后加的顶点是不是树干（aBark，树干材质贴 bark_pine）。 */
  bark = 0;
  /** [植被] 之后加的顶点是不是贴图卡片（aCard = 1：按 uv 采样针叶 / 叶片 / 草贴图并做透明测试；0：实心）。 */
  card = 0;
  /** [植被] 之后加的顶点的积雪权重（aSnow，雪林材质里向上的面变白）。 */
  snow = 0;
  /** [植被] 下一个顶点的 uv（卡片用）。 */
  private u = 0;
  private v = 0;
  setUV(u: number, v: number): void {
    this.u = u;
    this.v = v;
  }

  get triangles(): number {
    return this.pos.length / 9;
  }

  /** 一个顶点：位置、法线（会归一化）、颜色、是否吃实例颜色、风幅。 */
  vert(p: THREE.Vector3, n: THREE.Vector3, c: RGB, tint: number, wind: number): void {
    this.pos.push(p.x, p.y, p.z);
    const l = Math.hypot(n.x, n.y, n.z) || 1;
    this.nor.push(n.x / l, n.y / l, n.z / l);
    this.col.push(c[0], c[1], c[2]);
    this.tint.push(tint);
    this.wind.push(wind);
    this.barkA.push(this.bark);
    this.uvA.push(this.u, this.v);
    this.cardA.push(this.card);
    this.snowA.push(this.snow);
  }

  /** [植被] 带 uv 的三角形（卡片）：每个顶点给位置、法线、颜色、风幅、uv。 */
  triUV(
    a: THREE.Vector3,
    b: THREE.Vector3,
    c: THREE.Vector3,
    na: THREE.Vector3,
    nb: THREE.Vector3,
    nc: THREE.Vector3,
    ca: RGB,
    cb: RGB,
    cc: RGB,
    tint: number,
    wa: number,
    wb: number,
    wc: number,
    ua: [number, number],
    ub: [number, number],
    uc: [number, number],
  ): void {
    this.setUV(ua[0], ua[1]);
    this.vert(a, na, ca, tint, wa);
    this.setUV(ub[0], ub[1]);
    this.vert(b, nb, cb, tint, wb);
    this.setUV(uc[0], uc[1]);
    this.vert(c, nc, cc, tint, wc);
    this.setUV(0, 0);
  }

  /** 平面三角形（法线取面法线）。a-b-c 逆时针为正面。 */
  flatTri(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, col: RGB, tint = 1, wind = 0, colB?: RGB, colC?: RGB): void {
    const n = _n.subVectors(c, b).cross(_m.subVectors(a, b)).normalize();
    this.vert(a, n, col, tint, wind);
    this.vert(b, n, colB ?? col, tint, wind);
    this.vert(c, n, colC ?? col, tint, wind);
  }

  /** 直接给每个顶点的法线、颜色、风幅。 */
  tri(
    a: THREE.Vector3,
    b: THREE.Vector3,
    c: THREE.Vector3,
    na: THREE.Vector3,
    nb: THREE.Vector3,
    nc: THREE.Vector3,
    ca: RGB,
    cb: RGB,
    cc: RGB,
    tint: number,
    wa: number,
    wb: number,
    wc: number,
  ): void {
    this.vert(a, na, ca, tint, wa);
    this.vert(b, nb, cb, tint, wb);
    this.vert(c, nc, cc, tint, wc);
  }

  /** 把一个已有几何体（非索引或索引）按矩阵变换后并进来，统一颜色。 */
  addGeometry(g: THREE.BufferGeometry, m: THREE.Matrix4, col: RGB, tint: number, wind: number, flat = true): void {
    const src = g.index ? g.toNonIndexed() : g;
    const p = src.getAttribute('position');
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    for (let i = 0; i < p.count; i += 3) {
      a.fromBufferAttribute(p, i).applyMatrix4(m);
      b.fromBufferAttribute(p, i + 1).applyMatrix4(m);
      c.fromBufferAttribute(p, i + 2).applyMatrix4(m);
      if (flat) this.flatTri(a, b, c, col, tint, wind);
    }
    if (src !== g) src.dispose();
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('aTint', new THREE.Float32BufferAttribute(this.tint, 1));
    g.setAttribute('aWind', new THREE.Float32BufferAttribute(this.wind, 1));
    g.setAttribute('aBark', new THREE.Float32BufferAttribute(this.barkA, 1));
    g.setAttribute('aCUv', new THREE.Float32BufferAttribute(this.uvA, 2));
    g.setAttribute('aCard', new THREE.Float32BufferAttribute(this.cardA, 1));
    g.setAttribute('aSnow', new THREE.Float32BufferAttribute(this.snowA, 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}
const _n = new THREE.Vector3();
const _m = new THREE.Vector3();
