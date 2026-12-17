/**
 * [植被] 路边的大块崖面和土坡断面（参考 v009 v031 v040 v045 一侧那种暗褐色、大切面的崖壁）。
 *
 * 做法：沿路边一列列“柱”（每个路面采样点一根：底在路边护栏线上，顶在崖顶），每根柱分几行，
 * 中间行按低频噪声往外 / 往里推、上下错一点，再按三角形面法线平着着色（flatTri）——
 * 就是一整面连着的、大块切面的崖壁，而不是一排排的方块。
 * 颜色按面朝向：朝上的面亮（浮土、雪林是积雪），竖直面暗褐，朝下的面更暗；再叠岩石贴图（材质里按面的平面投影）。
 * 底行、顶行和原来的路肩 / 崖顶草坡完全对齐（不改 heightAt 的形状），所以和地形、路边物品自然衔接。
 */
import * as THREE from 'three';
import { GeoBuilder, type RGB, linRGB, mixRGB, vnoise } from './geo';

export interface CutCol {
  /** 底（路边护栏线上，和路面同高）。 */
  base: THREE.Vector3;
  /** 顶（崖顶、接上面的草坡）。 */
  top: THREE.Vector3;
  /** 水平朝外（离开路）的单位向量。 */
  out: THREE.Vector3;
  /** 沿路的距离（噪声用）。 */
  s: number;
}

export type CutKind = 'rock' | 'earth' | 'snowrock';

const PAL: Record<CutKind, { up: RGB; wallA: RGB; wallB: RGB; down: RGB }> = {
  // 暗褐色崖面。[收尾] 暖阳下读出来偏橙（尺子彩度 +11.7），降饱和往灰褐走：
  // 竖直面 #5c4a40 / #6d5749 → #5a4f49 / #675b53，朝上 #857262 → #7d7268，朝下 #403229 → #3e3531
  rock: { up: linRGB(0x7d7268), wallA: linRGB(0x5a4f49), wallB: linRGB(0x675b53), down: linRGB(0x3e3531) },
  // 土坡断面：红褐土 + 深色根须带
  earth: { up: linRGB(0x7e6a44), wallA: linRGB(0x7a5038), wallB: linRGB(0x66432e), down: linRGB(0x4a3224) },
  // 雪林：蓝灰岩，朝上的面是雪
  snowrock: { up: linRGB(0xe4ecf6), wallA: linRGB(0x5f6a7a), wallB: linRGB(0x707b8b), down: linRGB(0x464f5c) },
};

const _n = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();

export class CutBuilder {
  private readonly b = new GeoBuilder();
  triangles = 0;

  /**
   * 一段连续的崖面 / 土坡。rows：分几行；amp：中间行往外 / 往里推的幅度（米）；inward：最多往路这边推多少（米）。
   */
  addRun(cols: CutCol[], kind: CutKind, rows: number, amp: number, seed: number, inward = 0.15): void {
    if (cols.length < 2) return;
    const pal = PAL[kind];
    const grid: THREE.Vector3[][] = cols.map((c) => {
      const out: THREE.Vector3[] = [];
      const h = c.top.y - c.base.y;
      for (let k = 0; k <= rows; k++) {
        const f = k / rows;
        const p = new THREE.Vector3().lerpVectors(c.base, c.top, f);
        if (k > 0 && k < rows) {
          // 低频噪声：相邻几根柱一起鼓、一起凹，切面才大
          const n = vnoise(c.s / 7.5 + k * 1.37, k * 3.1 + seed, 5) * 0.75 + vnoise(c.s / 2.6, k * 7.7 + seed, 6) * 0.25;
          const push = Math.max(-inward, n * amp * Math.sin(f * Math.PI));
          p.addScaledVector(c.out, push);
          p.y += vnoise(c.s / 5.1, k * 2.3 + seed, 7) * 0.1 * h;
        }
        out.push(p);
      }
      return out;
    });
    const tri = (p: THREE.Vector3, q: THREE.Vector3, r: THREE.Vector3, outDir: THREE.Vector3, s: number): void => {
      // 正面朝路（法线和“朝外”相反）
      _n.subVectors(q, p).cross(_a.subVectors(r, p));
      if (_n.dot(outDir) > 0) {
        const t = q;
        q = r;
        r = t;
        _n.multiplyScalar(-1);
      }
      _n.normalize();
      const ny = _n.y;
      const wall = mixRGB(pal.wallA, pal.wallB, 0.5 + 0.5 * vnoise(s / 4.3, p.y / 3.1, 9));
      let col = ny > 0 ? mixRGB(wall, pal.up, Math.min(1, Math.max(0, (ny - 0.35) / 0.4))) : mixRGB(wall, pal.down, Math.min(1, -ny / 0.6));
      // 底部一圈暗（贴地、潮湿）
      const low = Math.min(1, Math.max(0, (p.y + q.y + r.y) / 3 - _b.y));
      col = mixRGB(col, pal.down, 0.35 * (1 - Math.min(1, low / 0.8)));
      this.b.flatTri(p, q, r, col, kind === 'snowrock' && ny > 0.55 ? 0 : 1, 0);
      this.triangles++;
    };
    for (let i = 0; i + 1 < cols.length; i++) {
      const g0 = grid[i];
      const g1 = grid[i + 1];
      const outDir = cols[i].out;
      _b.copy(cols[i].base);
      for (let k = 0; k < rows; k++) {
        // 交替对角线方向：切面更乱，不是一排排同样的三角形
        if ((i + k) % 2 === 0) {
          tri(g0[k], g1[k], g1[k + 1], outDir, cols[i].s);
          tri(g0[k], g1[k + 1], g0[k + 1], outDir, cols[i].s);
        } else {
          tri(g0[k], g1[k], g0[k + 1], outDir, cols[i].s);
          tri(g1[k], g1[k + 1], g0[k + 1], outDir, cols[i].s);
        }
      }
    }
  }

  build(): THREE.BufferGeometry | null {
    if (!this.triangles) return null;
    return this.b.build();
  }
}
