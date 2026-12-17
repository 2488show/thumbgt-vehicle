/**
 * [镜头] 第 7 轮：镜头效果的开关、强度和画质档（景深、环境光遮蔽、体积光、调色查找表、胶片颗粒、相机动态模糊、抗锯齿）。
 *
 * - `LENS`：可调的数值（调参面板 id 见报告 7 · 镜头），和逐项开关（调试用，浏览器控制台里 `__lens.on.dof = false` 立刻生效）。
 * - `LENS_TIER`：各画质档开什么、多少采样。
 * - `blueNoise()`：32×32 蓝噪声（void-and-cluster，开局算一次，约 1 ms），给体积光步进起点和环境光遮蔽的采样旋转做抖动。
 * - `lutTextures()`：三张调色查找表（秋林 / 雪林 / 木屋村），`public/assets/lut/*.png`，由 tools/art/fitlut.py 拟合。
 */
import * as THREE from 'three';
import type { VisQuality } from '../quality';

export const LENS = {
  /** 逐项开关（调试用；关掉的效果不占全屏处理次数）。 */
  on: { dof: true, ao: true, vol: true, lut: true, grain: true, mblur: true, aa: true, vig: true },
  /** lens.dof：景深强度（最大模糊半径的倍数）。0 = 关。 */
  dof: 1,
  /** lens.dofFocus：对焦范围（米）：对焦距离前后这么远以内完全清楚（追车时让整台车清楚）。 */
  dofRange: 3,
  /** lens.ao：屏幕空间环境光遮蔽强度。 */
  ao: 1,
  /** lens.vol：体积光强度（乘赛道预设里的 shafts）。 */
  vol: 1,
  /** lens.lut：调色查找表强度（0 = 不用，1 = 完全用拟合的）。 */
  lut: 0.85,
  /** lens.grain：胶片颗粒（显示空间的振幅）。 */
  grain: 0.014,
  /** lens.mblur：相机动态模糊（快门比例）。 */
  mblur: 0.5,
  /** 调试视图：'' 正常；'ao' 看遮蔽；'coc' 看弥散圆（红 = 远处模糊，绿 = 近处模糊）；'vol' 看体积光。 */
  debug: '' as '' | 'ao' | 'coc' | 'vol',
};

export interface LensTier {
  /** 环境光遮蔽采样数（0 = 关）。 */
  ao: number;
  /** 景深聚集采样数（0 = 关）。 */
  dof: number;
  /** 体积光步数（0 = 关）。 */
  vol: number;
  /** 动态模糊采样数（0 = 关，退回旧的径向模糊）。 */
  mblur: number;
  /** 环境光遮蔽、体积光是否做深度感知的上采样（4 次取样；否则 1 次线性取样）。 */
  bilateral: boolean;
  grain: boolean;
}

export const LENS_TIER: Record<VisQuality, LensTier> = {
  high: { ao: 12, dof: 24, vol: 16, mblur: 6, bilateral: true, grain: true },
  mid: { ao: 6, dof: 12, vol: 10, mblur: 4, bilateral: false, grain: true },
  low: { ao: 0, dof: 0, vol: 0, mblur: 0, bilateral: false, grain: false },
};

/* ───────────── 蓝噪声 ───────────── */

let noiseTex: THREE.DataTexture | null = null;

/** void-and-cluster 生成 n×n 蓝噪声（值 0..255 均匀分布、空间上互相远离）。 */
function makeBlueNoise(n: number): Uint8Array {
  const N = n * n;
  const sigma = 1.5;
  // 环绕的高斯核（按 dx、dy 查表）。
  const kern = new Float32Array(N);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const dx = Math.min(x, n - x);
      const dy = Math.min(y, n - y);
      kern[y * n + x] = Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma));
    }
  }
  const energy = new Float32Array(N);
  const on = new Uint8Array(N);
  const splat = (i: number, s: number): void => {
    const px = i % n;
    const py = (i / n) | 0;
    for (let y = 0; y < n; y++) {
      const ky = ((y - py + n) % n) * n;
      const row = y * n;
      for (let x = 0; x < n; x++) energy[row + x] += s * kern[ky + ((x - px + n) % n)];
    }
  };
  const extreme = (wantOn: number, max: boolean): number => {
    let best = -1;
    let bv = max ? -1e9 : 1e9;
    for (let i = 0; i < N; i++) {
      if (on[i] !== wantOn) continue;
      const e = energy[i];
      if (max ? e > bv : e < bv) {
        bv = e;
        best = i;
      }
    }
    return best;
  };
  // 初始图案：固定种子的伪随机 10%。
  let seed = 12345;
  const rnd = (): number => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
  const ones = Math.max(1, Math.round(N * 0.1));
  for (let k = 0; k < ones; ) {
    const i = Math.floor(rnd() * N);
    if (on[i]) continue;
    on[i] = 1;
    splat(i, 1);
    k++;
  }
  // 松弛：最挤的点挪到最空的地方，直到不动。
  for (let it = 0; it < N; it++) {
    const c = extreme(1, true);
    on[c] = 0;
    splat(c, -1);
    const v = extreme(0, false);
    if (v === c) {
      on[c] = 1;
      splat(c, 1);
      break;
    }
    on[v] = 1;
    splat(v, 1);
  }
  const rank = new Int32Array(N);
  const proto = on.slice();
  const protoE = energy.slice();
  // 第一阶段：从初始图案里依次去掉最挤的点，排名从 ones-1 往下。
  for (let r = ones - 1; r >= 0; r--) {
    const c = extreme(1, true);
    on[c] = 0;
    splat(c, -1);
    rank[c] = r;
  }
  // 第二、三阶段：从初始图案开始，依次往最空的地方加点。
  on.set(proto);
  energy.set(protoE);
  for (let r = ones; r < N; r++) {
    const v = extreme(0, false);
    on[v] = 1;
    splat(v, 1);
    rank[v] = r;
  }
  const out = new Uint8Array(N);
  for (let i = 0; i < N; i++) out[i] = Math.floor((rank[i] * 256) / N);
  return out;
}

export function blueNoise(): THREE.DataTexture {
  if (noiseTex) return noiseTex;
  const n = 32;
  const data = makeBlueNoise(n);
  const t = new THREE.DataTexture(data, n, n, THREE.RedFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  noiseTex = t;
  return t;
}

/* ───────────── 调色查找表 ───────────── */

/** 查找表边长（PNG 是 SIZE² × SIZE 的横条：x = r + b × SIZE，y = g，第 0 行在上）。 */
export const LUT_SIZE = 32;
export const LUT_NAMES = ['autumn', 'snow', 'village'] as const;

let luts: THREE.Texture[] | null = null;

/** 三张查找表（异步加载；没加载完时是 1×1 的占位，权重照样算，但 Post 会看 `lutReady` 跳过）。 */
export function lutTextures(): THREE.Texture[] {
  if (luts) return luts;
  const loader = new THREE.TextureLoader();
  const base = (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/';
  luts = LUT_NAMES.map((name) => {
    const t = loader.load(
      `${base}assets/lut/${name}.png`,
      (tex) => {
        tex.userData.ready = true;
      },
      undefined,
      () => {
        // 没有这张查找表：就当没有（权重照算，Post 跳过）。
      },
    );
    t.flipY = false;
    t.colorSpace = THREE.NoColorSpace;
    t.minFilter = t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = false;
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    return t;
  });
  return luts;
}

// 调试：控制台里改 __lens 立刻生效。
(globalThis as { __lens?: typeof LENS }).__lens = LENS;
