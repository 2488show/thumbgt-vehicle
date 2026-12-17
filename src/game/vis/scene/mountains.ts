/**
 * 远山：一圈一圈的低多边形山脊（有前坡、山顶、后坡，不是一堵竖墙），越远越淡越蓝。
 * 颜色在 JS 里按面朝太阳的程度算好（向阳面亮、背阴面偏蓝），再在着色器里按每一层的“空气厚度”混向雾色，
 * 雾色每帧跟场景的雾同步（光照包改雾的颜色，远山自动跟着变）。雪图和高山层有雪顶。
 */
import * as THREE from 'three';
import { type RGB, linRGB, mixRGB, vnoise } from './geo';
import { loadTex, onTexReady } from '../tex';

export const hazeUniform = { value: new THREE.Color(0xd8cbb4) };

export interface RingOpts {
  radius: number;
  /** 山体从前脚到后脚的深度（米）。 */
  depth: number;
  /** 山脚高度。 */
  base: number;
  /** 山峰高度幅度。 */
  amp: number;
  seed: number;
  /** 山体本色（向阳面）。 */
  color: number;
  /** 背阴面的颜色（偏蓝）。 */
  shade: number;
  /** 这一层混进雾色的比例（0 不混，1 全是雾）。 */
  haze: number;
  /** 雪线（高于 base 多少米开始积雪），不给就没有雪。 */
  snowLine?: number;
  /** 山峰的尖锐程度：0 圆缓，1 嶙峋。 */
  sharp?: number;
  segs?: number;
}

/**
 * [贴图] 最远一层的剪影带（mountain_far.png，2048×512，左右无缝、上方透明）：一圈竖着的圆柱带，
 * 放在第三层远山后面，只从山口和山谷里露出来；颜色走同一套空气透视（混雾色），跟雾一起变。
 * 它和某一层远山合在同一个网格里画（aBand = 1 的顶点采样贴图），不增加绘制次数。
 */
export interface BandOpts {
  radius: number;
  /** 带子底边、顶边的高度（米）。 */
  y0: number;
  y1: number;
  /** 一圈重复几次。 */
  repeats: number;
  /** 混雾比例。 */
  haze: number;
}

const HAZE_VERT = /* glsl */ `
attribute float aHaze;
attribute float aBand;
attribute vec2 aBandUv;
varying float vHaze;
varying float vBand;
varying vec2 vBandUv;
`;
const HAZE_FRAG = /* glsl */ `
uniform vec3 uHaze;
uniform sampler2D tBand;
uniform float uBandOn;
varying float vHaze;
varying float vBand;
varying vec2 vBandUv;
`;
const bandOn = { value: 0 };

let mat: THREE.MeshBasicMaterial | null = null;
export const mountainMaterial = (): THREE.MeshBasicMaterial => {
  if (mat) return mat;
  mat = new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, depthWrite: true, side: THREE.DoubleSide });
  const band = loadTex('mountain_far');
  onTexReady('mountain_far', 'color', () => {
    bandOn.value = 1;
  });
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uHaze = hazeUniform;
    sh.uniforms.tBand = { value: band };
    sh.uniforms.uBandOn = bandOn;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>\n${HAZE_VERT}`)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n vHaze = aHaze; vBand = aBand; vBandUv = aBandUv;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\n${HAZE_FRAG}`)
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
  {
    vec4 bt = texture2D( tBand, vBandUv );
    if ( vBand > 0.5 ) {
      if ( uBandOn < 0.5 || bt.a < 0.5 ) discard;
      diffuseColor.rgb = bt.rgb;
    }
  }`,
      )
      .replace('#include <color_fragment>', '#include <color_fragment>\n diffuseColor.rgb = mix(diffuseColor.rgb, uHaze, vHaze);');
  };
  mat.customProgramCacheKey = () => 'scene-mountain';
  return mat;
};

/** 一圈山。centre 是圆心（xz），sunDir 用来算明暗。返回非索引几何（硬切面）。 */
export const mountainRingGeometry = (o: RingOpts, sunDir: THREE.Vector3, cx = 0, cz = 0, band?: BandOpts): THREE.BufferGeometry => {
  const seg = o.segs ?? 180;
  const sharp = o.sharp ?? 0.5;
  const pos: number[] = [];
  const col: number[] = [];
  const haze: number[] = [];
  const base = linRGB(o.color);
  const shade = linRGB(o.shade);
  const snow = linRGB(0xf2f6fb);
  const snowShade = linRGB(0x9fb6d6);
  // 每个角度一条“剖面”：前脚、半山、山顶、后脚
  const prof: THREE.Vector3[][] = [];
  for (let k = 0; k <= seg; k++) {
    const a = (k / seg) * Math.PI * 2;
    const t = k / seg;
    const ridged = 1 - Math.abs(vnoise(t * 22, 0.5, o.seed));
    const broad = vnoise(t * 7, 3.3, o.seed + 9) * 0.5 + 0.5;
    const fine = vnoise(t * 61, 9.1, o.seed + 4);
    let h = o.amp * (0.25 + 0.55 * broad + 0.35 * Math.pow(ridged, 1 + sharp * 2.5) * (0.4 + broad)) + fine * o.amp * 0.05 * (1 + sharp);
    h = Math.max(o.amp * 0.12, h);
    const r0 = o.radius;
    const jit = vnoise(t * 40, 7.7, o.seed + 2);
    const rMid = o.radius + o.depth * (0.22 + 0.06 * jit);
    const rTop = o.radius + o.depth * (0.5 + 0.12 * jit);
    const rBack = o.radius + o.depth;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    prof.push([
      new THREE.Vector3(cx + ca * r0, o.base - 60, cz + sa * r0),
      new THREE.Vector3(cx + ca * rMid, o.base + h * (0.38 + 0.12 * fine), cz + sa * rMid),
      new THREE.Vector3(cx + ca * rTop, o.base + h, cz + sa * rTop),
      new THREE.Vector3(cx + ca * rBack, o.base + h * 0.35, cz + sa * rBack),
    ]);
  }
  const n = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const sun = sunDir.clone().normalize();
  const face = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3): void => {
    n.crossVectors(e1.subVectors(b, a), e2.subVectors(c, a)).normalize();
    const lit = Math.max(0, n.dot(sun));
    for (const p of [a, b, c]) {
      const hRel = p.y - o.base;
      let cc: RGB = mixRGB(shade, base, Math.min(1, 0.15 + lit * 1.25));
      if (o.snowLine !== undefined && hRel > o.snowLine + 18 * vnoise(p.x / 90, p.z / 90, o.seed)) {
        cc = mixRGB(snowShade, snow, Math.min(1, 0.2 + lit * 1.3));
      }
      // 山脚的薄雾：越低越白
      const low = Math.max(0, Math.min(1, 1 - (hRel + 40) / (o.amp * 0.9)));
      pos.push(p.x, p.y, p.z);
      col.push(cc[0], cc[1], cc[2]);
      haze.push(Math.min(1, o.haze + (1 - o.haze) * low * 0.75));
    }
  };
  for (let k = 0; k < seg; k++) {
    const A = prof[k];
    const B = prof[k + 1];
    // 从圆心往外看是正面
    for (let j = 0; j < 3; j++) {
      face(A[j], B[j + 1], A[j + 1]);
      face(A[j], B[j], B[j + 1]);
    }
  }
  const uv: number[] = new Array((pos.length / 3) * 2).fill(0);
  const isBand: number[] = new Array(pos.length / 3).fill(0);
  if (band) {
    // 圆柱带：从圆心往外看是正面（材质双面，方向无所谓）；u 一圈走 repeats 次，正好接上
    const bs = 192;
    for (let k = 0; k < bs; k++) {
      const a0 = (k / bs) * Math.PI * 2;
      const a1 = ((k + 1) / bs) * Math.PI * 2;
      const u0 = (k / bs) * band.repeats;
      const u1 = ((k + 1) / bs) * band.repeats;
      const x0 = cx + Math.cos(a0) * band.radius;
      const z0 = cz + Math.sin(a0) * band.radius;
      const x1 = cx + Math.cos(a1) * band.radius;
      const z1 = cz + Math.sin(a1) * band.radius;
      const quad: [number, number, number, number, number][] = [
        [x0, band.y0, z0, u0, 0],
        [x1, band.y0, z1, u1, 0],
        [x1, band.y1, z1, u1, 1],
        [x0, band.y0, z0, u0, 0],
        [x1, band.y1, z1, u1, 1],
        [x0, band.y1, z0, u0, 1],
      ];
      for (const [x, y, z, u, v] of quad) {
        pos.push(x, y, z);
        col.push(1, 1, 1);
        haze.push(band.haze);
        uv.push(u, v);
        isBand.push(1);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aHaze', new THREE.Float32BufferAttribute(haze, 1));
  g.setAttribute('aBandUv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('aBand', new THREE.Float32BufferAttribute(isBand, 1));
  g.computeBoundingSphere();
  return g;
};

/** 最远一层剪影带的位置：第三层远山后面一点，高到能从它的山口里露出来。 */
export const mountainBand = (theme: 'autumn' | 'snow' | 'dolomites', scale = 1): BandOpts => {
  const last = mountainLayers(theme, scale)[2];
  const r = last.radius + last.depth + 450;
  return { radius: r, y0: last.base - 40, y1: last.base + r * 0.27, repeats: 5, haze: theme === 'snow' ? 0.68 : 0.74 };
};

/** 一张图的几层远山（秋林 / 雪林 / 塞拉隆达）。 */
export const mountainLayers = (theme: 'autumn' | 'snow' | 'dolomites', scale = 1): RingOpts[] => {
  if (theme === 'snow') {
    return [
      { radius: 980 * scale, depth: 380, base: 10, amp: 190, seed: 3, color: 0x6f8a86, shade: 0x5a6f8e, haze: 0.32, snowLine: 70, sharp: 0.5 },
      { radius: 1450 * scale, depth: 520, base: 0, amp: 360, seed: 11, color: 0x8197a8, shade: 0x6d84a8, haze: 0.42, snowLine: 120, sharp: 0.8 },
      { radius: 2150 * scale, depth: 700, base: -20, amp: 620, seed: 29, color: 0x9fb2c4, shade: 0x8a9fc0, haze: 0.5, snowLine: 160, sharp: 1 },
    ];
  }
  if (theme === 'dolomites') {
    return [
      { radius: 900 * scale, depth: 360, base: 0, amp: 230, seed: 5, color: 0x6e7f70, shade: 0x5b6a82, haze: 0.3, snowLine: 200, sharp: 0.7 },
      { radius: 1350 * scale, depth: 520, base: -40, amp: 420, seed: 13, color: 0xa7a59b, shade: 0x7e8ba6, haze: 0.4, snowLine: 300, sharp: 1 },
      { radius: 2000 * scale, depth: 700, base: -80, amp: 650, seed: 31, color: 0xb3bccb, shade: 0x93a3bf, haze: 0.5, snowLine: 380, sharp: 1 },
    ];
  }
  return [
    { radius: 980 * scale, depth: 360, base: 0, amp: 170, seed: 7, color: 0x56684f, shade: 0x4f6274, haze: 0.3, sharp: 0.3 },
    { radius: 1450 * scale, depth: 520, base: -10, amp: 320, seed: 17, color: 0x7a8c8e, shade: 0x6a7f99, haze: 0.45, sharp: 0.55 },
    { radius: 2150 * scale, depth: 700, base: -30, amp: 560, seed: 37, color: 0x95a8ba, shade: 0x8499b4, haze: 0.55, snowLine: 330, sharp: 0.9 },
  ];
};
