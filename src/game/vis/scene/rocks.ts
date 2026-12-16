/**
 * 石头：切面块状（低多边形、硬边），顶面偏亮（日晒、浮土），底部偏暗。
 * - rockGeometry：路边的散石、河里的石头；
 * - slabGeometry：岩石露头和崖壁用的大块（竖着的、带斜切面的板块，参考视频 v040 那种棱角分明的山体）。
 * 顶点颜色只放明暗，色相（暖灰、雪地里偏蓝）交给实例颜色。
 */
import * as THREE from 'three';
import { GeoBuilder, type RGB } from './geo';

const fract = (x: number): number => x - Math.floor(x);
/** 按方向哈希（同一个位置的顶点得到同一个值，切面不裂开）。 */
const h3 = (v: THREE.Vector3, seed: number): number => fract(Math.sin(v.x * 12.9898 + v.y * 78.233 + v.z * 37.719 + seed * 3.17) * 43758.5453);

const shadeFace = (n: THREE.Vector3, top: number): RGB => {
  // 向上的面亮、侧面中、朝下暗；top 是额外提亮顶面（浮土 / 积雪）。
  const k = 0.62 + 0.3 * Math.max(0, n.y) + top * Math.max(0, n.y - 0.55) - 0.18 * Math.max(0, -n.y);
  return [k, k, k];
};

const build = (src: THREE.BufferGeometry, seed: number, sx: number, sy: number, sz: number, jitter: number, top: number, snowTop: boolean): THREE.BufferGeometry => {
  const pa = src.getAttribute('position');
  const b = new GeoBuilder();
  const vs: THREE.Vector3[] = [];
  for (let i = 0; i < pa.count; i++) {
    const v = new THREE.Vector3().fromBufferAttribute(pa, i);
    const j = 1 - jitter + 2 * jitter * h3(v, seed);
    // 量化一点，让面更像“切”出来的
    vs.push(new THREE.Vector3(v.x * sx * j, v.y * sy * j, v.z * sz * j));
  }
  // 底部压平埋进地里
  let minY = Infinity;
  for (const v of vs) minY = Math.min(minY, v.y);
  for (const v of vs) if (v.y < minY + 0.25 * sy) v.y = minY + 0.25 * sy + (v.y - minY - 0.25 * sy) * 0.2;
  const n = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const snow: RGB = [0.84, 0.87, 0.92];
  for (let i = 0; i < vs.length; i += 3) {
    const A = vs[i];
    const B = vs[i + 1];
    const C = vs[i + 2];
    n.crossVectors(e1.subVectors(B, A), e2.subVectors(C, A)).normalize();
    const col = snowTop && n.y > 0.55 ? snow : shadeFace(n, top);
    b.tri(A, B, C, n, n, n, col, col, col, snowTop && n.y > 0.55 ? 0 : 1, 0, 0, 0);
  }
  return b.build();
};

/** 散石：12/20 面体抖动后压扁。detail 0 约 20 面，1 约 80 面。 */
export const rockGeometry = (seed: number, detail: 0 | 1 = 0, snowTop = false): THREE.BufferGeometry => {
  const src = seed % 2 ? new THREE.IcosahedronGeometry(1, detail) : new THREE.DodecahedronGeometry(1, detail);
  const g = build(src, seed, 1, 0.62, 0.85, 0.22, 0.25, snowTop);
  src.dispose();
  return g;
};

/** 岩石露头的大块：竖长的切面块，上面斜切。 */
export const slabGeometry = (seed: number, snowTop = false): THREE.BufferGeometry => {
  const src = new THREE.DodecahedronGeometry(1, 0);
  // 拉高，一侧削平成崖面
  const g = build(src, seed, 0.9, 1.45, 0.62, 0.18, 0.35, snowTop);
  src.dispose();
  return g;
};
