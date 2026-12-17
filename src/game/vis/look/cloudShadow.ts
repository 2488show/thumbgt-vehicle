/**
 * [天] 地面云影 + 云用的噪声贴图。
 *
 * 天上的云（sky.ts 的头顶云层）和地上的云影用同一张噪声、同一个风、同一个云层高度：
 * 地面上一点沿太阳方向往上找到云层平面上的点，取那里的云密度，所以地上的影子和天上的云是对得上的。
 *
 * 给别的包用（他们的材质归他们，只要一行）：
 *   import { applyCloudShadow } from '../look/cloudShadow';
 *   applyCloudShadow(mat);            // 在 mat.onBeforeCompile 设好之后调用；会把原来的 onBeforeCompile 和 customProgramCacheKey 串起来
 * 或者在自己的 onBeforeCompile 里最后调用 `patchCloudShadow(sh)`，再在 customProgramCacheKey 里加上 `cloudShadowKey()`。
 * 只对有光照的内置材质有效（MeshStandard / Physical / Lambert / Phong / Toon）：云影只压暗「太阳直射」那一部分，
 * 天光、环境光不变，所以阴影里不会更黑，只是阳光被云挡住。
 *
 * 数值每帧由天空（sky.ts 里天空球的 onBeforeRender）写入，别的地方不用 update。
 */
import * as THREE from 'three';
import { onQualityChange, visQuality } from '../quality';

/* ───────── 噪声贴图（256²，四个通道，四方无缝） ───────── */

const N = 256;
let noiseTex: THREE.DataTexture | null = null;

/** 可平铺的值噪声：period 个格子一圈。 */
const makeLattice = (period: number, seed: number): Float32Array => {
  const a = new Float32Array(period * period);
  let s = seed * 9301 + 49297;
  for (let i = 0; i < a.length; i++) {
    s = (s * 9301 + 49297) % 233280;
    a[i] = s / 233280;
  }
  return a;
};
const tileNoise = (lat: Float32Array, period: number, x: number, y: number): number => {
  // x, y：0..1 一圈
  const fx = x * period;
  const fy = y * period;
  const ix = Math.floor(fx);
  const iy = Math.floor(fy);
  let tx = fx - ix;
  let ty = fy - iy;
  tx = tx * tx * (3 - 2 * tx);
  ty = ty * ty * (3 - 2 * ty);
  const x0 = ((ix % period) + period) % period;
  const y0 = ((iy % period) + period) % period;
  const x1 = (x0 + 1) % period;
  const y1 = (y0 + 1) % period;
  const a = lat[y0 * period + x0];
  const b = lat[y0 * period + x1];
  const c = lat[y1 * period + x0];
  const d = lat[y1 * period + x1];
  return a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty;
};
/** 分形噪声：base 个格子起步，每层频率 ×2（保证还是整数，平铺不断）。 */
const fbm = (lats: Float32Array[], base: number, x: number, y: number, billow = false): number => {
  let v = 0;
  let w = 0.5;
  let tot = 0;
  for (let o = 0; o < lats.length; o++) {
    let n = tileNoise(lats[o], base << o, x, y);
    if (billow) n = 1 - Math.abs(2 * n - 1);
    v += n * w;
    tot += w;
    w *= 0.5;
  }
  return v / tot;
};
/** 可平铺的细胞噪声（到最近点的距离，取反）：积云「花菜头」的鼓包。 */
const cellular = (cells: number, seed: number, x: number, y: number): number => {
  const fx = x * cells;
  const fy = y * cells;
  const ix = Math.floor(fx);
  const iy = Math.floor(fy);
  let best = 9;
  for (let j = -1; j <= 1; j++)
    for (let i = -1; i <= 1; i++) {
      const cx = ix + i;
      const cy = iy + j;
      const wx = ((cx % cells) + cells) % cells;
      const wy = ((cy % cells) + cells) % cells;
      const h1 = Math.sin((wx * 127.1 + wy * 311.7 + seed) * 1.0) * 43758.5453;
      const h2 = Math.sin((wx * 269.5 + wy * 183.3 + seed) * 1.0) * 43758.5453;
      const px = cx + (h1 - Math.floor(h1));
      const py = cy + (h2 - Math.floor(h2));
      const d = (px - fx) * (px - fx) + (py - fy) * (py - fy);
      if (d < best) best = d;
    }
  return 1 - Math.min(1, Math.sqrt(best));
};

/**
 * R：云的大形（fbm，4 格起步 5 层）；G：翻涌的细节（billow fbm，16 格起步）；
 * B：鼓包（细胞噪声两层）；A：很低频的起伏（2 格起步，给云量的大范围变化）。
 */
export const getCloudNoise = (): THREE.DataTexture => {
  if (noiseTex) return noiseTex;
  const data = new Uint8Array(N * N * 4);
  const lR = [0, 1, 2, 3, 4].map((o) => makeLattice(4 << o, 11 + o));
  const lG = [0, 1, 2, 3].map((o) => makeLattice(16 << o, 31 + o));
  const lA = [0, 1, 2].map((o) => makeLattice(2 << o, 71 + o));
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const u = x / N;
      const v = y / N;
      const r = fbm(lR, 4, u, v);
      const g = fbm(lG, 16, u, v, true);
      const b = cellular(8, 3.1, u, v) * 0.65 + cellular(16, 7.7, u, v) * 0.35;
      const a = fbm(lA, 2, u, v);
      const i = (y * N + x) * 4;
      // 拉开对比（fbm 都挤在 0.5 附近）
      data[i] = Math.max(0, Math.min(255, Math.round(((r - 0.5) * 1.9 + 0.5) * 255)));
      data[i + 1] = Math.round(g * 255);
      data[i + 2] = Math.max(0, Math.min(255, Math.round(b * 1.15 * 255)));
      data[i + 3] = Math.max(0, Math.min(255, Math.round(((a - 0.5) * 1.8 + 0.5) * 255)));
    }
  const t = new THREE.DataTexture(data, N, N, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.colorSpace = THREE.NoColorSpace;
  t.needsUpdate = true;
  noiseTex = t;
  return t;
};

/* ───────── 共享 uniform（天空每帧写） ───────── */

/** 云层一张噪声贴图覆盖多少米（头顶云和地面云影共用）。 */
export const CLOUD_TILE_M = 4200;
/**
 * 地面云影用的尺度（米 / 张）。比天上的云小一些：同一套形状，但影子 300–600 m 一块，
 * 比赛视角里（能看到 100–300 m 的地面）才看得出一块块明暗；头顶的云和影子仍然同向同速移动。
 */
export const CLOUD_SHADOW_TILE_M = 1700;
/** 云层离地高度（米，相对于相机 / 地面；只影响云影跟太阳方向的偏移）。 */
export const CLOUD_HEIGHT_M = 700;

export const CS = {
  tCloudNoise: { value: null as THREE.Texture | null },
  /** 风吹过的偏移（贴图 uv 单位）。 */
  uCsWind: { value: new THREE.Vector2() },
  /** 指向太阳（单位向量）。 */
  uCsSun: { value: new THREE.Vector3(0, 0.34, 0.94) },
  /** 云量门槛：密度大于它才算云（越小云越多）。 */
  uCsThresh: { value: 0.55 },
  /** 0..1：云影最多挡掉多少直射光（0 = 关）。 */
  uCsStrength: { value: 0 },
};

/** 云影强度的画质档系数：low 关。 */
let qualityK = 1;
const setQ = (q: string): void => {
  qualityK = q === 'low' ? 0 : 1;
};
setQ(visQuality());
onQualityChange(setQ);
export const cloudShadowQuality = (): number => qualityK;

/** 着色器里共用的取样函数（天空、远山、别人的材质都用这一段）。 */
export const CLOUD_GLSL = /* glsl */ `
uniform sampler2D tCloudNoise;
uniform vec2 uCsWind;
uniform vec3 uCsSun;
uniform float uCsThresh;
uniform float uCsStrength;
// 云层平面上的密度（uv：贴图坐标，已经加上风）。lod 偏置让地面上的影子更柔。
float cloudDensity( vec2 uv, float bias ) {
  vec4 n = texture2D( tCloudNoise, uv, bias );
  vec4 m = texture2D( tCloudNoise, uv * 3.0 + vec2( 0.31, 0.17 ), bias );
  return n.r * 0.58 + n.b * 0.42 + ( m.b - 0.5 ) * 0.1 + ( m.g - 0.5 ) * 0.04 + ( n.a - 0.5 ) * 0.22;
}
// 世界坐标一点的云影：1 = 阳光直射，越小越暗。
float cloudShadowAt( vec3 w ) {
  if ( uCsStrength <= 0.0 ) return 1.0;
  vec3 s = uCsSun;
  float sy = max( s.y, 0.12 );
  vec2 q = w.xz + s.xz / sy * ${CLOUD_HEIGHT_M.toFixed(1)};
  float d = cloudDensity( q * ${(1 / CLOUD_SHADOW_TILE_M).toFixed(8)} + uCsWind * ${(CLOUD_TILE_M / CLOUD_SHADOW_TILE_M).toFixed(4)}, 1.5 );
  float m = smoothstep( uCsThresh - 0.08, uCsThresh + 0.14, d );
  return 1.0 - uCsStrength * m;
}
`;

const VARY_V = 'varying vec3 vCsWorld;';
const VARY_F = 'varying vec3 vCsWorld;';

/** 在 onBeforeCompile 里调用：给有光照的内置材质注入云影。重复调用无害。 */
export const patchCloudShadow = (sh: THREE.WebGLProgramParametersWithUniforms): void => {
  if (sh.fragmentShader.includes('cloudShadowAt( vCsWorld )')) return;
  if (!sh.fragmentShader.includes('#include <lights_fragment_end>')) return; // 没有光照的材质：不处理
  CS.tCloudNoise.value = getCloudNoise();
  Object.assign(sh.uniforms, CS);
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', `#include <common>\n${VARY_V}`)
    .replace(
      '#include <project_vertex>',
      // mvPosition = 视图矩阵 × 世界坐标；视图矩阵是刚体变换，反过来就是转置旋转
      '#include <project_vertex>\n vCsWorld = transpose( mat3( viewMatrix ) ) * ( mvPosition.xyz - viewMatrix[ 3 ].xyz );',
    );
  sh.fragmentShader = sh.fragmentShader
    .replace('#include <common>', `#include <common>\n${VARY_F}\n${CLOUD_GLSL}`)
    .replace(
      '#include <lights_fragment_end>',
      `#include <lights_fragment_end>
  {
    float csK = cloudShadowAt( vCsWorld );
    reflectedLight.directDiffuse *= csK;
    reflectedLight.directSpecular *= csK;
  }`,
    );
};

/** 加到 customProgramCacheKey 里（区分注入过和没注入过的程序）。 */
export const cloudShadowKey = (): string => 'cs1';

/** 给一个材质接上云影：串起原来的 onBeforeCompile 和 customProgramCacheKey。 */
export const applyCloudShadow = <T extends THREE.Material>(mat: T): T => {
  if ((mat.userData as { cloudShadow?: boolean }).cloudShadow) return mat;
  (mat.userData as { cloudShadow?: boolean }).cloudShadow = true;
  const prev = mat.onBeforeCompile;
  const prevKey = mat.customProgramCacheKey;
  mat.onBeforeCompile = function (sh, r) {
    prev.call(this, sh, r);
    patchCloudShadow(sh);
  };
  mat.customProgramCacheKey = function () {
    return `${prevKey.call(this)}|${cloudShadowKey()}`;
  };
  mat.needsUpdate = true;
  return mat;
};
