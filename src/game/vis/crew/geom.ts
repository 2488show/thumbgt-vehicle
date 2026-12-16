/**
 * ② 人：造人用的小工具。
 *
 * `Acc` 把很多小几何体攒成一个非索引几何体（位置、法线、顶点色、uv），每个三角形可以按「面中心」取一个颜色
 * （条纹边缘干净，不会糊成渐变），每个顶点带一个「部件号」，供变形目标（morph target）把头、躯干等刚体部件
 * 整块转动：所有人还是一个网格、一次绘制。
 *
 * 颜色一律用线性空间的 RGB（和 CarMesh 的 `lin()` 一致）。
 */
import * as THREE from 'three';

export type RGB = [number, number, number];
export type ColorSpec = RGB | number | ((p: THREE.Vector3, n: THREE.Vector3, uv: THREE.Vector2) => RGB);

/** sRGB 十六进制 → 线性 RGB。 */
export const lin = (hex: number): RGB => {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
};
export const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const scale = (a: RGB, k: number): RGB => [a[0] * k, a[1] * k, a[2] * k];

export const V = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z);
export const clamp = (x: number, a: number, b: number): number => Math.min(b, Math.max(a, x));
export const mat = (p: THREE.Vector3, q?: THREE.Quaternion, s?: THREE.Vector3): THREE.Matrix4 =>
  new THREE.Matrix4().compose(p, q ?? new THREE.Quaternion(), s ?? new THREE.Vector3(1, 1, 1));
export const eul = (x: number, y: number, z: number, order: THREE.EulerOrder = 'XYZ'): THREE.Quaternion => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, order));
const _up = new THREE.Vector3(0, 1, 0);
/** 把沿 Y 的单位高度几何体摆到 a→b 之间。 */
export function between(a: THREE.Vector3, b: THREE.Vector3): { m: THREE.Matrix4; len: number; q: THREE.Quaternion } {
  const d = new THREE.Vector3().subVectors(b, a);
  const len = d.length();
  const q = new THREE.Quaternion().setFromUnitVectors(_up, d.multiplyScalar(1 / Math.max(1e-6, len)));
  return { m: mat(new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5), q), len, q };
}

const _p = new THREE.Vector3();
const _n = new THREE.Vector3();
const _c = new THREE.Vector3();
const _cn = new THREE.Vector3();
const _nm = new THREE.Matrix3();
const _uv = new THREE.Vector2();
const _cuv = new THREE.Vector2();

const toRGB = (col: ColorSpec, p: THREE.Vector3, n: THREE.Vector3, uv: THREE.Vector2): RGB => (typeof col === 'function' ? col(p, n, uv) : typeof col === 'number' ? lin(col) : col);

export class Acc {
  readonly p: number[] = [];
  readonly n: number[] = [];
  readonly c: number[] = [];
  readonly u: number[] = [];
  readonly part: number[] = [];

  get triangles(): number {
    return this.p.length / 9;
  }

  /**
   * 加一个几何体。颜色函数拿到的是几何体自己的局部坐标（变换前）。
   * faceCol = true：每个三角形按面中心取一个颜色（条纹干净）；false：逐顶点取色。
   */
  geo(src: THREE.BufferGeometry, col: ColorSpec, m?: THREE.Matrix4, part = 0, faceCol = false): void {
    const g = src.index ? src.toNonIndexed() : src;
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    const pos = g.getAttribute('position') as THREE.BufferAttribute;
    const nor = g.getAttribute('normal') as THREE.BufferAttribute;
    const uv = g.getAttribute('uv') as THREE.BufferAttribute | undefined;
    if (m) _nm.getNormalMatrix(m);
    const count = pos.count;
    for (let i = 0; i < count; i += 3) {
      let faceRGB: RGB | null = null;
      if (faceCol && typeof col === 'function') {
        _c.set(0, 0, 0);
        _cn.set(0, 0, 0);
        _cuv.set(0, 0);
        for (let k = 0; k < 3; k++) {
          _c.add(_p.fromBufferAttribute(pos, i + k));
          _cn.add(_n.fromBufferAttribute(nor, i + k));
          if (uv) _cuv.add(_uv.fromBufferAttribute(uv, i + k));
        }
        _c.multiplyScalar(1 / 3);
        _cuv.multiplyScalar(1 / 3);
        _cn.normalize();
        faceRGB = col(_c, _cn, _cuv);
      }
      for (let k = 0; k < 3; k++) {
        _p.fromBufferAttribute(pos, i + k);
        _n.fromBufferAttribute(nor, i + k);
        if (uv) _uv.fromBufferAttribute(uv, i + k);
        else _uv.set(0, 0);
        const rgb = faceRGB ?? toRGB(col, _p, _n, _uv);
        if (m) {
          _p.applyMatrix4(m);
          _n.applyMatrix3(_nm).normalize();
        }
        this.p.push(_p.x, _p.y, _p.z);
        this.n.push(_n.x, _n.y, _n.z);
        this.c.push(rgb[0], rgb[1], rgb[2]);
        if (uv) this.u.push(uv.getX(i + k), uv.getY(i + k));
        else this.u.push(0, 0);
        this.part.push(part);
      }
    }
    if (g !== src) g.dispose();
    src.dispose();
  }

  /** 一个三角形（已在目标坐标系）。 */
  tri(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, na: THREE.Vector3, nb: THREE.Vector3, nc: THREE.Vector3, rgb: RGB, part = 0): void {
    for (const [q, nn] of [
      [a, na],
      [b, nb],
      [c, nc],
    ] as const) {
      this.p.push(q.x, q.y, q.z);
      this.n.push(nn.x, nn.y, nn.z);
      this.c.push(rgb[0], rgb[1], rgb[2]);
      this.u.push(0, 0);
      this.part.push(part);
    }
  }

  /**
   * 生成几何体。targets：每个变形目标给每个部件号一个刚体变换（没列出的部件不动），
   * 结果是相对变形（morphTargetsRelative），影响值 0..1 线性叠加。
   */
  build(targets: Map<number, THREE.Matrix4>[] = []): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    const P = new Float32Array(this.p);
    const N = new Float32Array(this.n);
    g.setAttribute('position', new THREE.BufferAttribute(P, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(N, 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(this.c), 3));
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(this.u), 2));
    if (targets.length) {
      const mp: THREE.BufferAttribute[] = [];
      const mn: THREE.BufferAttribute[] = [];
      const nm = new THREE.Matrix3();
      for (const t of targets) {
        const dp = new Float32Array(P.length);
        const dn = new Float32Array(N.length);
        const nms = new Map<number, THREE.Matrix3>();
        for (const [k, m] of t) nms.set(k, nm.clone().getNormalMatrix(m));
        for (let i = 0; i < this.part.length; i++) {
          const m = t.get(this.part[i]);
          if (!m) continue;
          _p.set(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
          _c.copy(_p).applyMatrix4(m).sub(_p);
          dp[i * 3] = _c.x;
          dp[i * 3 + 1] = _c.y;
          dp[i * 3 + 2] = _c.z;
          _n.set(N[i * 3], N[i * 3 + 1], N[i * 3 + 2]);
          _cn.copy(_n).applyMatrix3(nms.get(this.part[i]) as THREE.Matrix3).normalize().sub(_n);
          dn[i * 3] = _cn.x;
          dn[i * 3 + 1] = _cn.y;
          dn[i * 3 + 2] = _cn.z;
        }
        mp.push(new THREE.BufferAttribute(dp, 3));
        mn.push(new THREE.BufferAttribute(dn, 3));
      }
      g.morphAttributes.position = mp;
      g.morphAttributes.normal = mn;
      g.morphTargetsRelative = true;
    }
    g.computeBoundingSphere();
    // 变形后最多偏出几厘米：包围球放大一点，免得被错误剔除。
    if (g.boundingSphere) g.boundingSphere.radius += 0.15;
    return g;
  }
}

/** 绕 pivot 的刚体旋转矩阵。 */
export function rotAbout(pivot: THREE.Vector3, q: THREE.Quaternion, t?: THREE.Vector3): THREE.Matrix4 {
  const m = new THREE.Matrix4().makeTranslation(pivot.x, pivot.y, pivot.z);
  m.multiply(new THREE.Matrix4().makeRotationFromQuaternion(q));
  m.multiply(new THREE.Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
  if (t) m.premultiply(new THREE.Matrix4().makeTranslation(t.x, t.y, t.z));
  return m;
}

/**
 * 「放样」：沿一串截面（中心、半宽 a、半深 b、超椭圆指数 e）做一个闭合的体，
 * 截面平面法向沿 dir（默认 +Y）。头尾各封一个扇面。返回局部坐标几何体（含 uv：u 绕一圈，v 沿长度）。
 */
export interface Ring {
  c: THREE.Vector3;
  a: number;
  b: number;
  e?: number;
}
export function loft(rings: Ring[], sides: number, capStart = true, capEnd = true): THREE.BufferGeometry {
  const pos: number[] = [];
  const uvs: number[] = [];
  const idx: number[] = [];
  const R = rings.length;
  for (let r = 0; r < R; r++) {
    const g = rings[r];
    const e = g.e ?? 2;
    for (let s = 0; s <= sides; s++) {
      const th = (s / sides) * Math.PI * 2;
      const cs = Math.cos(th);
      const sn = Math.sin(th);
      // 超椭圆：e 越大越方。
      const x = Math.sign(cs) * Math.pow(Math.abs(cs), 2 / e) * g.a;
      const z = Math.sign(sn) * Math.pow(Math.abs(sn), 2 / e) * g.b;
      pos.push(g.c.x + x, g.c.y, g.c.z + z);
      uvs.push(s / sides, r / (R - 1));
    }
  }
  const row = sides + 1;
  for (let r = 0; r < R - 1; r++)
    for (let s = 0; s < sides; s++) {
      const a = r * row + s;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  const addCap = (r: number, flip: boolean): void => {
    const g = rings[r];
    const ci = pos.length / 3;
    pos.push(g.c.x, g.c.y, g.c.z);
    uvs.push(0.5, r / (R - 1));
    for (let s = 0; s < sides; s++) {
      const a = r * row + s;
      if (flip) idx.push(ci, a, a + 1);
      else idx.push(ci, a + 1, a);
    }
  };
  if (capStart) addCap(0, true);
  if (capEnd) addCap(R - 1, false);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/**
 * 沿一条折线做圆管（袖子、腿），半径逐点给出。frameUp 决定截面的「0 角」朝向：
 * 条纹画在 angle≈0 一侧（拿 frameUp 当「外侧」）。用平行移动标架，弯折处不扭。
 * 返回局部坐标几何体，uv.x = 绕一圈 0..1（0 在 frameUp 方向），uv.y = 沿长度（米）。
 */
export function sweep(path: THREE.Vector3[], radii: number[], sides: number, frameUp: THREE.Vector3, capStart = true, capEnd = true): THREE.BufferGeometry {
  const n = path.length;
  const pos: number[] = [];
  const uvs: number[] = [];
  const idx: number[] = [];
  const T: THREE.Vector3[] = [];
  for (let i = 0; i < n; i++) {
    const a = path[Math.max(0, i - 1)];
    const b = path[Math.min(n - 1, i + 1)];
    T.push(new THREE.Vector3().subVectors(b, a).normalize());
  }
  let nrm = frameUp.clone().addScaledVector(T[0], -frameUp.dot(T[0]));
  if (nrm.lengthSq() < 1e-8) nrm.set(1, 0, 0).addScaledVector(T[0], -T[0].x);
  nrm.normalize();
  let along = 0;
  const bin = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    if (i > 0) {
      // 平行移动：把上一个法向投影到新切线的法平面。
      nrm = nrm.addScaledVector(T[i], -nrm.dot(T[i])).normalize();
      along += path[i].distanceTo(path[i - 1]);
    }
    bin.crossVectors(T[i], nrm).normalize();
    for (let s = 0; s <= sides; s++) {
      const th = (s / sides) * Math.PI * 2;
      const r = radii[i];
      const x = Math.cos(th) * r;
      const y = Math.sin(th) * r;
      pos.push(path[i].x + nrm.x * x + bin.x * y, path[i].y + nrm.y * x + bin.y * y, path[i].z + nrm.z * x + bin.z * y);
      uvs.push(s / sides, along);
    }
  }
  const row = sides + 1;
  for (let r = 0; r < n - 1; r++)
    for (let s = 0; s < sides; s++) {
      const a = r * row + s;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      idx.push(a, b, c, b, d, c);
    }
  const cap = (r: number, flip: boolean): void => {
    const ci = pos.length / 3;
    pos.push(path[r].x, path[r].y, path[r].z);
    uvs.push(0.5, r === 0 ? 0 : along);
    for (let s = 0; s < sides; s++) {
      const a = r * row + s;
      if (flip) idx.push(ci, a + 1, a);
      else idx.push(ci, a, a + 1);
    }
  };
  if (capStart) cap(0, true);
  if (capEnd) cap(n - 1, false);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/** 两段折线中间插一段圆弧（肘部、膝盖），返回更密的点列。 */
export function bentPath(a: THREE.Vector3, j: THREE.Vector3, b: THREE.Vector3, n1: number, n2: number, round = 0.06): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  const da = a.distanceTo(j);
  const db = b.distanceTo(j);
  const ra = Math.min(round, da * 0.4);
  const rb = Math.min(round, db * 0.4);
  const p0 = j.clone().lerp(a, ra / Math.max(1e-6, da));
  const p1 = j.clone().lerp(b, rb / Math.max(1e-6, db));
  for (let i = 0; i < n1; i++) out.push(a.clone().lerp(p0, i / n1));
  // 二次贝塞尔过渡。
  const k = 5;
  for (let i = 0; i < k; i++) {
    const t = i / k;
    out.push(
      new THREE.Vector3()
        .copy(p0)
        .multiplyScalar((1 - t) * (1 - t))
        .addScaledVector(j, 2 * t * (1 - t))
        .addScaledVector(p1, t * t),
    );
  }
  for (let i = 0; i <= n2; i++) out.push(p1.clone().lerp(b, i / n2));
  return out;
}
