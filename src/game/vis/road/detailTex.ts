/**
 * 路面细节贴图（代码生成、四方连续）：按世界坐标铺，路面着色器用两种尺度取样再混合，打散重复。
 *
 * 一张 RGBA（线性数据，不是颜色）：
 *   R、G：法线的 x、z 分量（0.5 为平），B：高度，A：碎石 / 骨料遮罩（0 为土，>0 为石头，数值是石头的明暗）。
 */
import * as THREE from 'three';

export type DetailKind = 'gravel' | 'snow' | 'tarmac';

const cache = new Map<DetailKind, THREE.DataTexture>();

const lcg = (seed: number): (() => number) => {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
};

/** 周期为 period 个格子的值噪声（四方连续）。 */
const periodicNoise = (size: number, period: number, seed: number): Float32Array => {
  const r = lcg(seed);
  const lat = new Float32Array(period * period);
  for (let k = 0; k < lat.length; k++) lat[k] = r();
  const out = new Float32Array(size * size);
  const cell = size / period;
  for (let y = 0; y < size; y++) {
    const fy = y / cell;
    const iy = Math.floor(fy);
    const ty = fy - iy;
    const sy = ty * ty * (3 - 2 * ty);
    const y0 = iy % period;
    const y1 = (iy + 1) % period;
    for (let x = 0; x < size; x++) {
      const fx = x / cell;
      const ix = Math.floor(fx);
      const tx = fx - ix;
      const sx = tx * tx * (3 - 2 * tx);
      const x0 = ix % period;
      const x1 = (ix + 1) % period;
      const a = lat[y0 * period + x0];
      const b = lat[y0 * period + x1];
      const c = lat[y1 * period + x0];
      const d = lat[y1 * period + x1];
      out[y * size + x] = (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
    }
  }
  return out;
};

export const getRoadDetailTex = (kind: DetailKind): THREE.DataTexture => {
  const hit = cache.get(kind);
  if (hit) return hit;
  const S = 512;
  const H = new Float32Array(S * S);
  const M = new Float32Array(S * S);
  const seed = kind === 'gravel' ? 1337 : kind === 'snow' ? 4242 : 7777;
  const rand = lcg(seed);
  // 底层起伏：几层四方连续噪声。
  const layers: [number, number][] =
    kind === 'gravel' ? [[8, 0.5], [32, 0.3], [128, 0.22]] : kind === 'snow' ? [[4, 0.9], [16, 0.35], [64, 0.12], [256, 0.05]] : [[16, 0.12], [128, 0.2], [256, 0.18]];
  layers.forEach(([p, a], li) => {
    const n = periodicNoise(S, p, seed + li * 31);
    for (let k = 0; k < S * S; k++) H[k] += (n[k] - 0.5) * a;
  });
  // 石头：有棱角的小块（多边形半径扰动），中间鼓起。
  const stones = kind === 'gravel' ? 900 : kind === 'tarmac' ? 5200 : 90;
  for (let n = 0; n < stones; n++) {
    const cx = rand() * S;
    const cy = rand() * S;
    const big = rand();
    // 砂石：大多是 1–3 厘米的小石子，少量 5–8 厘米的（一格约 0.6 厘米）。
    const R = kind === 'gravel' ? 1.6 + big * big * big * big * 11 : kind === 'tarmac' ? 0.8 + big * 1.8 : 3 + big * 6;
    // 不规则的多边形：每个角的半径各自抖动。
    const sides = 4 + Math.floor(rand() * 4);
    const ph = rand() * Math.PI * 2;
    const jit: number[] = [];
    for (let k = 0; k < sides; k++) jit.push(0.7 + 0.5 * rand());
    const tone = 0.2 + 0.8 * rand();
    const hgt = kind === 'snow' ? 0.15 : 0.55 + 0.5 * rand();
    const ext = Math.ceil(R * 1.3) + 1;
    const seg = (Math.PI * 2) / sides;
    for (let dy = -ext; dy <= ext; dy++) {
      for (let dx = -ext; dx <= ext; dx++) {
        const a = (((Math.atan2(dy, dx) - ph) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
        const k0 = Math.floor(a / seg) % sides;
        const k1 = (k0 + 1) % sides;
        const t = a / seg - Math.floor(a / seg);
        // 两个角之间连直线：在极坐标里近似为半径的调和插值。
        const r0 = R * jit[k0];
        const r1 = R * jit[k1];
        const rr = (r0 * r1 * Math.sin(seg)) / (r0 * Math.sin(seg * t) + r1 * Math.sin(seg * (1 - t)) + 1e-6);
        const d = Math.hypot(dx, dy) / rr;
        if (d >= 1) continue;
        const x = (((Math.round(cx) + dx) % S) + S) % S;
        const y = (((Math.round(cy) + dy) % S) + S) % S;
        const k = y * S + x;
        // 切面：顶部平一些（低多边形的石块），边缘陡。
        const dome = Math.min(1, (1 - d) * 2.2) * hgt * Math.min(1, R / 5);
        if (dome > H[k] * 0.2) {
          H[k] = Math.max(H[k], dome * 0.9 + 0.05);
          if (kind !== 'snow') M[k] = tone;
        }
      }
    }
  }
  if (kind === 'snow') {
    // 雪里的小冰晶：遮罩记着闪光点（着色器再按视角决定亮不亮）。
    for (let n = 0; n < 2600; n++) {
      const k = Math.floor(rand() * S) + Math.floor(rand() * S) * S;
      M[k] = 0.4 + 0.6 * rand();
    }
  }
  // 由高度求法线（四方连续）。
  const data = new Uint8Array(S * S * 4);
  const strength = kind === 'gravel' ? 3.2 : kind === 'snow' ? 2.4 : 2.0;
  for (let y = 0; y < S; y++) {
    const ym = ((y - 1 + S) % S) * S;
    const yp = ((y + 1) % S) * S;
    for (let x = 0; x < S; x++) {
      const xm = (x - 1 + S) % S;
      const xp = (x + 1) % S;
      const dx = (H[y * S + xp] - H[y * S + xm]) * strength;
      const dz = (H[yp + x] - H[ym + x]) * strength;
      const inv = 1 / Math.hypot(dx, dz, 1);
      const o = (y * S + x) * 4;
      data[o] = Math.round((-dx * inv * 0.5 + 0.5) * 255);
      data[o + 1] = Math.round((-dz * inv * 0.5 + 0.5) * 255);
      data[o + 2] = Math.max(0, Math.min(255, Math.round((H[y * S + x] * 0.8 + 0.5) * 255)));
      data[o + 3] = Math.round(Math.min(1, M[y * S + x]) * 255);
    }
  }
  const tex = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  cache.set(kind, tex);
  return tex;
};
