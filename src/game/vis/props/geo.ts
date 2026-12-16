/**
 * 物品的几何拼装：把盒子、倒角盒、圆柱、四边形拼成一个带顶点色和图集 uv 的几何体（非索引，平面着色的低多边形风格）。
 *
 * 模型坐标约定：x 沿路前进方向，y 向上，z 指向路的右侧（= −left）。
 * 放在路右侧（side = −1）时，−z 朝向路面；放在左侧时绕 y 转 180°（见 place.ts）。
 */
import * as THREE from 'three';
import { UV, type UvRect } from './atlas';

const _m = new THREE.Matrix4();
const _n = new THREE.Matrix3();
const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

export type ColorLike = number | THREE.Color;

export class GeoBuilder {
  readonly pos: number[] = [];
  readonly nor: number[] = [];
  readonly uv: number[] = [];
  readonly col: number[] = [];

  get triangles(): number {
    return this.pos.length / 9;
  }

  /**
   * 加入一个现成的几何体。`uvRect` 给出图集区域：`fit` = 把几何体自己的 0..1 uv 映射进去，`solid` = 全部取区域中心
   * （纯色部件），`flat`：重算法线成平面着色。
   */
  add(geo: THREE.BufferGeometry, m: THREE.Matrix4, color: ColorLike, uvRect: UvRect = UV.white, mode: 'fit' | 'solid' = 'solid', flat = true): this {
    const g = geo.index ? geo.toNonIndexed() : geo;
    if (flat) g.computeVertexNormals();
    const p = g.getAttribute('position');
    const n = g.getAttribute('normal');
    const t = g.getAttribute('uv');
    _n.getNormalMatrix(m);
    _c.set(color as THREE.ColorRepresentation);
    const cu = (uvRect[0] + uvRect[2]) / 2;
    const cv = (uvRect[1] + uvRect[3]) / 2;
    for (let i = 0; i < p.count; i++) {
      _v.fromBufferAttribute(p, i).applyMatrix4(m);
      this.pos.push(_v.x, _v.y, _v.z);
      _v.fromBufferAttribute(n, i).applyMatrix3(_n).normalize();
      this.nor.push(_v.x, _v.y, _v.z);
      if (mode === 'fit' && t) {
        this.uv.push(uvRect[0] + t.getX(i) * (uvRect[2] - uvRect[0]), uvRect[1] + t.getY(i) * (uvRect[3] - uvRect[1]));
      } else this.uv.push(cu, cv);
      this.col.push(_c.r, _c.g, _c.b);
    }
    if (g !== geo) g.dispose();
    return this;
  }

  /** 盒子：中心 (x,y,z)，尺寸 (w,h,d)，绕 y 旋转 ry（以及可选 rx、rz）。 */
  box(x: number, y: number, z: number, w: number, h: number, d: number, color: ColorLike, uvRect: UvRect = UV.white, mode: 'fit' | 'solid' = 'solid', ry = 0, rx = 0, rz = 0): this {
    const g = new THREE.BoxGeometry(w, h, d);
    this.add(g, trs(x, y, z, rx, ry, rz), color, uvRect, mode);
    g.dispose();
    return this;
  }

  /**
   * 倒角盒（有体积感的木桩、柱子、墙）：四条竖棱和顶面四边倒角，44 个三角形（RoundedBox 要 108 个）。
   * 中心 (x,y,z)，尺寸 (w,h,d)，倒角 r。
   */
  bevelBox(x: number, y: number, z: number, w: number, h: number, d: number, r: number, color: ColorLike, uvRect: UvRect = UV.white, mode: 'fit' | 'solid' = 'solid', ry = 0, rx = 0, rz = 0): this {
    const g = chamferBoxGeo(w, h, d, Math.min(r, w / 2 - 1e-3, d / 2 - 1e-3, h / 2 - 1e-3));
    this.add(g, trs(x, y, z, rx, ry, rz), color, uvRect, mode);
    g.dispose();
    return this;
  }

  /** 竖直圆柱：底面中心 (x,y,z)，高 h。`smooth` 用圆滑法线（金属杆），否则平面着色。 */
  cyl(x: number, y: number, z: number, rTop: number, rBot: number, h: number, seg: number, color: ColorLike, uvRect: UvRect = UV.white, mode: 'fit' | 'solid' = 'solid', smooth = false, rx = 0, rz = 0, ry = 0, open = false): this {
    const g = new THREE.CylinderGeometry(rTop, rBot, h, seg, 1, open);
    g.translate(0, h / 2, 0);
    this.add(g, trs(x, y, z, rx, ry, rz), color, uvRect, mode, !smooth);
    g.dispose();
    return this;
  }

  /** 两点之间的圆柱（原木、斜撑、电线）。 */
  rod(a: THREE.Vector3, b: THREE.Vector3, r: number, seg: number, color: ColorLike, uvRect: UvRect = UV.white, mode: 'fit' | 'solid' = 'solid', smooth = false): this {
    const len = a.distanceTo(b);
    const g = new THREE.CylinderGeometry(r, r, len, seg, 1, false);
    const dir = _v.subVectors(b, a).normalize();
    _q.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    const mid = a.clone().add(b).multiplyScalar(0.5);
    _m.compose(mid, _q, _s.set(1, 1, 1));
    this.add(g, _m, color, uvRect, mode, !smooth);
    g.dispose();
    return this;
  }

  /** 两点之间的方条（栏杆横木、桁架杆件）。up：截面的“上”方向参考。 */
  beam(a: THREE.Vector3, b: THREE.Vector3, w: number, h: number, color: ColorLike, uvRect: UvRect = UV.white, mode: 'fit' | 'solid' = 'solid', up = new THREE.Vector3(0, 1, 0)): this {
    const len = a.distanceTo(b);
    const g = new THREE.BoxGeometry(len, h, w);
    const xAxis = new THREE.Vector3().subVectors(b, a).normalize();
    let zAxis = new THREE.Vector3().crossVectors(xAxis, up);
    if (zAxis.lengthSq() < 1e-6) zAxis = new THREE.Vector3().crossVectors(xAxis, new THREE.Vector3(1, 0, 0));
    zAxis.normalize();
    const yAxis = new THREE.Vector3().crossVectors(zAxis, xAxis).normalize();
    const mid = a.clone().add(b).multiplyScalar(0.5);
    const m = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis).setPosition(mid);
    this.add(g, m, color, uvRect, mode);
    g.dispose();
    return this;
  }

  /** 四边形 a b c d（逆时针为正面），uv 按 a=(u0,v0) b=(u1,v0) c=(u1,v1) d=(u0,v1)。twoSided：背面也加一片。 */
  quad(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, color: ColorLike, r: UvRect = UV.white, twoSided = false, backColor?: ColorLike, backUv?: UvRect): this {
    _c.set(color as THREE.ColorRepresentation);
    const n = new THREE.Vector3().crossVectors(new THREE.Vector3().subVectors(b, a), new THREE.Vector3().subVectors(d, a)).normalize();
    const put = (p: THREE.Vector3, u: number, v: number, nn: THREE.Vector3, cc: THREE.Color): void => {
      this.pos.push(p.x, p.y, p.z);
      this.nor.push(nn.x, nn.y, nn.z);
      this.uv.push(u, v);
      this.col.push(cc.r, cc.g, cc.b);
    };
    const c0 = _c.clone();
    put(a, r[0], r[1], n, c0);
    put(b, r[2], r[1], n, c0);
    put(c, r[2], r[3], n, c0);
    put(a, r[0], r[1], n, c0);
    put(c, r[2], r[3], n, c0);
    put(d, r[0], r[3], n, c0);
    if (twoSided) {
      const nb = n.clone().negate();
      const cb = new THREE.Color().set((backColor ?? color) as THREE.ColorRepresentation);
      const rb = backUv ?? [r[2], r[1], r[0], r[3]];
      put(b, rb[0], rb[1], nb, cb);
      put(a, rb[2], rb[1], nb, cb);
      put(d, rb[2], rb[3], nb, cb);
      put(b, rb[0], rb[1], nb, cb);
      put(d, rb[2], rb[3], nb, cb);
      put(c, rb[0], rb[3], nb, cb);
    }
    return this;
  }

  /** 三角形（逆时针为正面）。 */
  tri(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, color: ColorLike, r: UvRect = UV.white): this {
    _c.set(color as THREE.ColorRepresentation);
    const n = new THREE.Vector3().crossVectors(new THREE.Vector3().subVectors(b, a), new THREE.Vector3().subVectors(c, a)).normalize();
    const cu = (r[0] + r[2]) / 2;
    const cv = (r[1] + r[3]) / 2;
    for (const p of [a, b, c]) {
      this.pos.push(p.x, p.y, p.z);
      this.nor.push(n.x, n.y, n.z);
      this.uv.push(cu, cv);
      this.col.push(_c.r, _c.g, _c.b);
    }
    return this;
  }

  /** 把另一个拼装器的内容加进来（可带变换）。 */
  merge(o: GeoBuilder, m?: THREE.Matrix4): this {
    if (!m) {
      this.pos.push(...o.pos);
      this.nor.push(...o.nor);
    } else {
      _n.getNormalMatrix(m);
      for (let i = 0; i < o.pos.length; i += 3) {
        _v.set(o.pos[i], o.pos[i + 1], o.pos[i + 2]).applyMatrix4(m);
        this.pos.push(_v.x, _v.y, _v.z);
        _v.set(o.nor[i], o.nor[i + 1], o.nor[i + 2]).applyMatrix3(_n).normalize();
        this.nor.push(_v.x, _v.y, _v.z);
      }
    }
    this.uv.push(...o.uv);
    this.col.push(...o.col);
    return this;
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

/** 平移 + 欧拉旋转（YXZ 顺序：先绕 y 转朝向）。 */
export function trs(x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1): THREE.Matrix4 {
  _e.set(rx, ry, rz, 'YXZ');
  _q.setFromEuler(_e);
  return new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), _q, new THREE.Vector3(sx, sy, sz));
}

/** 线性空间颜色（与 three 的颜色管理一致：十六进制按 sRGB 解读）。 */
export const col = (hex: number): THREE.Color => new THREE.Color(hex);

/** 倒角盒几何（非索引）：八边形截面的柱体，顶面向内收 r 形成一圈斜面。 */
export function chamferBoxGeo(w: number, h: number, d: number, r: number): THREE.BufferGeometry {
  const hw = w / 2;
  const hd = d / 2;
  const y0 = -h / 2;
  const y1 = h / 2 - r;
  const y2 = h / 2;
  // 八边形（逆时针，从上往下看）
  const ring = (inset: number): [number, number][] => [
    [hw - r - inset, -hd + inset],
    [hw - inset, -hd + r + inset],
    [hw - inset, hd - r - inset],
    [hw - r - inset, hd - inset],
    [-hw + r + inset, hd - inset],
    [-hw + inset, hd - r - inset],
    [-hw + inset, -hd + r + inset],
    [-hw + r + inset, -hd + inset],
  ];
  const o = ring(0);
  const t = ring(r);
  const pos: number[] = [];
  const uv: number[] = [];
  const per = o.map((p, i) => Math.hypot(o[(i + 1) % 8][0] - p[0], o[(i + 1) % 8][1] - p[1]));
  const total = per.reduce((a, b) => a + b, 0);
  let acc = 0;
  const v3 = (p: [number, number], y: number): number[] => [p[0], y, p[1]];
  const tri = (a: number[], b: number[], c: number[], ua: number[], ub: number[], uc: number[]): void => {
    pos.push(...a, ...b, ...c);
    uv.push(...ua, ...ub, ...uc);
  };
  for (let i = 0; i < 8; i++) {
    const j = (i + 1) % 8;
    const u0 = acc / total;
    const u1 = (acc + per[i]) / total;
    acc += per[i];
    // 侧面（法线朝外：从外面看逆时针 a b c d = 底i 底j 顶j 顶i 反过来）
    const a = v3(o[i], y0);
    const b = v3(o[j], y0);
    const c = v3(o[j], y1);
    const dd = v3(o[i], y1);
    tri(a, dd, c, [u0, 0], [u0, 0.95], [u1, 0.95]);
    tri(a, c, b, [u0, 0], [u1, 0.95], [u1, 0]);
    // 顶部斜面
    const e = v3(t[i], y2);
    const f = v3(t[j], y2);
    tri(dd, e, f, [u0, 0.95], [u0, 1], [u1, 1]);
    tri(dd, f, c, [u0, 0.95], [u1, 1], [u1, 0.95]);
  }
  // 顶面、底面（扇形）
  const tu = (p: [number, number]): number[] => [(p[0] + hw) / w, (p[1] + hd) / d];
  for (let i = 1; i < 7; i++) {
    tri(v3(t[0], y2), v3(t[i + 1], y2), v3(t[i], y2), tu(t[0]), tu(t[i + 1]), tu(t[i]));
    tri(v3(o[0], y0), v3(o[i], y0), v3(o[i + 1], y0), tu(o[0]), tu(o[i]), tu(o[i + 1]));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}
