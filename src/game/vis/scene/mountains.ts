/**
 * 远山：一圈一圈的低多边形山脊（有前坡、山顶、后坡，不是一堵竖墙），越远越淡越蓝。
 * 颜色在 JS 里按面朝太阳的程度算好（向阳面亮、背阴面偏蓝），再在着色器里按每一层的“空气厚度”混向雾色，
 * 雾色每帧跟场景的雾同步（光照包改雾的颜色，远山自动跟着变）。雪图和高山层有雪顶。
 */
import * as THREE from 'three';
import { type RGB, linRGB, mixRGB, vnoise } from './geo';
import { loadTex, onTexReady } from '../tex';
import { CLOUD_GLSL, CS, getCloudNoise } from '../look/cloudShadow';

export const hazeUniform = { value: new THREE.Color(0xd8cbb4) };
/** [天] 调参：远山雾化倍率（1 = 表里的值；>1 更淡更蓝，<1 更清楚）。合并时接 TUNABLES 的 mountain.haze。 */
export const mountainHazeK = { value: 1 };
if (typeof window !== 'undefined') (window as unknown as { __mountainHaze: typeof mountainHazeK }).__mountainHaze = mountainHazeK;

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
  /** [天] 山坡和山脊上的松林剪影：0 没有，1 很密。 */
  trees?: number;
  /** [天] 松林只长到山脚以上这么高（米），更高是裸岩 / 雪；不给 = 一直长到山顶。 */
  treeLine?: number;
  /** [天] 树高（米，远处的树做得比真实大一些，才能在屏幕上读成一棵棵）。 */
  treeH?: number;
  /** [天] 松林颜色（向阳 / 背阴）。 */
  treeColor?: number;
  treeShade?: number;
  /** [天] 同一个网格里再加几道山脊（不加绘制次数）：用来把三层远山变成六七层。 */
  sub?: Partial<RingOpts>[];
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
varying vec3 vMtWorld;
`;
const HAZE_FRAG = /* glsl */ `
varying vec3 vMtWorld;
${CLOUD_GLSL}
uniform vec3 uHaze;
uniform float uHazeK;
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
    sh.uniforms.uHazeK = mountainHazeK;
    sh.uniforms.tBand = { value: band };
    sh.uniforms.uBandOn = bandOn;
    CS.tCloudNoise.value = getCloudNoise();
    Object.assign(sh.uniforms, CS); // [天] 云影：和地面、天上的云同一套

    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>\n${HAZE_VERT}`)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n vHaze = aHaze; vBand = aBand; vBandUv = aBandUv;')
      .replace('#include <project_vertex>', '#include <project_vertex>\n vMtWorld = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;');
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
      .replace('#include <color_fragment>', `#include <color_fragment>
  // [天] 云影落在远山上：一块块缓慢移动的暗斑（只压暗本色，雾照样盖上去，所以越远越淡）
  diffuseColor.rgb *= mix( 1.0, cloudShadowAt( vMtWorld ), 0.85 );
  diffuseColor.rgb = mix(diffuseColor.rgb, uHaze, clamp( vHaze * uHazeK, 0.0, 1.0 ));`);
  };
  mat.customProgramCacheKey = () => 'scene-mountain-v7';
  return mat;
};

const _n = new THREE.Vector3();
const _e1 = new THREE.Vector3();
const _e2 = new THREE.Vector3();

/** 一道山脊（+ 山上的松林）写进数组。 */
const addRing = (o: RingOpts, sun: THREE.Vector3, cx: number, cz: number, pos: number[], col: number[], haze: number[]): void => {
  const seg = o.segs ?? 180;
  const sharp = o.sharp ?? 0.5;
  const base = linRGB(o.color);
  const shade = linRGB(o.shade);
  const snow = linRGB(0xf2f6fb);
  const snowShade = linRGB(0x9fb6d6);
  // 每个角度一条“剖面”：前脚、半山、山顶、后脚
  const prof: THREE.Vector3[][] = [];
  for (let k = 0; k <= seg; k++) {
    const kk = k % seg; // 首尾同一个点，圈子闭合不留缝
    const a = (kk / seg) * Math.PI * 2;
    const t = kk / seg;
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
  const lowHaze = (y: number): number => {
    const hRel = y - o.base;
    return Math.max(0, Math.min(1, 1 - (hRel + 40) / (o.amp * 0.9)));
  };
  const face = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3): void => {
    _n.crossVectors(_e1.subVectors(b, a), _e2.subVectors(c, a)).normalize();
    const lit = Math.max(0, _n.dot(sun));
    for (const p of [a, b, c]) {
      const hRel = p.y - o.base;
      let cc: RGB = mixRGB(shade, base, Math.min(1, 0.15 + lit * 1.25));
      if (o.snowLine !== undefined && hRel > o.snowLine + 18 * vnoise(p.x / 90, p.z / 90, o.seed)) {
        cc = mixRGB(snowShade, snow, Math.min(1, 0.2 + lit * 1.3));
      }
      // 山脚的薄雾：越低越白
      pos.push(p.x, p.y, p.z);
      col.push(cc[0], cc[1], cc[2]);
      haze.push(Math.min(1, o.haze + (1 - o.haze) * lowHaze(p.y) * 0.75));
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
  // ── [天] 松林剪影：每棵是两层叠起来的三角（面朝圆心），长在前坡和山脊上，成片（低频噪声决定哪里有林子） ──
  const dens = o.trees ?? 0;
  if (dens <= 0) return;
  const th = o.treeH ?? 24;
  const tc = linRGB(o.treeColor ?? 0x2e4a3e);
  const ts = linRGB(o.treeShade ?? 0x24384a);
  const line = o.treeLine ?? 1e9;
  const rnd = (i: number): number => {
    const x = Math.sin(i * 12.9898 + o.seed * 78.233) * 43758.5453;
    return x - Math.floor(x);
  };
  const P = new THREE.Vector3();
  const tan = new THREE.Vector3();
  const tree = (x: number, y: number, z: number, ht: number, i: number, edge: number): void => {
    // 切向（沿圈的方向）：三角面朝圆心
    tan.set(-(z - cz), 0, x - cx).normalize();
    const w = ht * (0.42 + 0.12 * rnd(i + 7));
    const lit = 0.35 + 0.65 * Math.max(0, -tan.dot(sun) * 0.5 + 0.5);
    const cc = mixRGB(ts, tc, lit);
    // 山脊上的树多一点雾（它们后面就是天），坡上的少一点
    const hz = Math.min(1, o.haze * (0.92 + 0.1 * edge) + (1 - o.haze) * lowHaze(y) * 0.6);
    const tri = (y0: number, y1: number, half: number): void => {
      pos.push(x - tan.x * half, y0, z - tan.z * half, x + tan.x * half, y0, z + tan.z * half, x, y1, z);
      for (let q = 0; q < 3; q++) {
        col.push(cc[0], cc[1], cc[2]);
        haze.push(hz);
      }
    };
    const y0 = y - ht * 0.2;
    tri(y0, y + ht * 0.75, w * 0.5);
    tri(y + ht * 0.3, y + ht, w * 0.34);
  };
  let id = 0;
  for (let k = 0; k < seg; k++) {
    const A = prof[k];
    const B = prof[k + 1];
    const t0 = k / seg;
    // 成片：林子噪声
    const patch = vnoise(t0 * 18, 1.7, o.seed + 21) * 0.5 + 0.5;
    if (patch < 0.62 - dens * 0.5) continue;
    const nCrest = Math.round(2 + dens * 5 * patch);
    for (let i = 0; i < nCrest; i++, id++) {
      const f = (i + rnd(id) * 0.8) / nCrest;
      P.lerpVectors(A[2], B[2], f);
      if (P.y - o.base > line) continue;
      tree(P.x, P.y, P.z, th * (0.75 + 0.5 * rnd(id + 3)), id, 1);
    }
    const nSlope = Math.round(dens * 9 * patch);
    for (let i = 0; i < nSlope; i++, id++) {
      const f = rnd(id + 11);
      const g = 0.25 + 0.75 * rnd(id + 17); // 从半坡往上
      // 半山 → 山顶
      const lo = _e1.lerpVectors(A[1], B[1], f);
      const hi = _e2.lerpVectors(A[2], B[2], f);
      P.lerpVectors(lo, hi, g);
      if (P.y - o.base > line) continue;
      tree(P.x, P.y, P.z, th * (0.7 + 0.5 * rnd(id + 5)), id, 0);
    }
  }
};

/** 一圈山。centre 是圆心（xz），sunDir 用来算明暗。返回非索引几何（硬切面）。
 * [天] 第 7 轮：同一个网格里可以有几道山脊（o.sub），山坡和山脊上有松林剪影（o.trees），都不加绘制次数。 */
export const mountainRingGeometry = (o: RingOpts, sunDir: THREE.Vector3, cx = 0, cz = 0, band?: BandOpts): THREE.BufferGeometry => {
  const pos: number[] = [];
  const col: number[] = [];
  const haze: number[] = [];
  const sun = sunDir.clone().normalize();
  // 先画后面的山脊（sub 里半径更大的），再画主山脊；深度测试会处理遮挡，顺序只影响过度绘制
  const rings: RingOpts[] = [o, ...(o.sub ?? []).map((p) => ({ ...o, trees: 0, sub: undefined, ...p }) as RingOpts)];
  rings.sort((x, y) => y.radius - x.radius);
  for (const r of rings) addRing(r, sun, cx, cz, pos, col, haze);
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

/** 最远一层剪影带的位置：所有山脊后面一点，高到能从山口里露出来。 */
export const mountainBand = (theme: 'autumn' | 'snow' | 'dolomites', scale = 1): BandOpts => {
  let back = 0;
  let base = 0;
  for (const L of mountainLayers(theme, scale)) {
    for (const r of [L, ...(L.sub ?? [])]) {
      const e = (r.radius ?? L.radius) + (r.depth ?? L.depth);
      if (e > back) {
        back = e;
        base = r.base ?? L.base;
      }
    }
  }
  const r = back + 450;
  return { radius: r, y0: base - 40, y1: base + r * 0.25, repeats: 5, haze: theme === 'snow' ? 0.7 : 0.76 };
};

/**
 * 一张图的几层远山（秋林 / 雪林 / 塞拉隆达）。
 * [天] 第 7 轮：仍然是三个网格（三次绘制，和场景文件的循环对得上），但每个网格里有两道山脊（sub），
 * 一共六道 + 最远的剪影带；近处两道山脊上长松林剪影；最远两道是嶙峋的雪峰。越远越淡越蓝（haze 0.28 → 0.64）。
 */
export const mountainLayers = (theme: 'autumn' | 'snow' | 'dolomites', scale = 1): RingOpts[] => {
  if (theme === 'snow') {
    return [
      {
        radius: 980 * scale, depth: 380, base: 10, amp: 190, seed: 3, color: 0x6f8a86, shade: 0x5a6f8e, haze: 0.3, snowLine: 85, sharp: 0.5,
        trees: 1, treeH: 26, treeLine: 120, treeColor: 0x34483f, treeShade: 0x2c3d4c,
        sub: [{ radius: 1200 * scale, depth: 420, amp: 270, seed: 6, color: 0x7890a0, shade: 0x64799c, haze: 0.38, snowLine: 95, trees: 0.6, treeH: 32, treeLine: 140, sharp: 0.7 }],
      },
      {
        radius: 1450 * scale, depth: 520, base: 0, amp: 360, seed: 11, color: 0x8197a8, shade: 0x6d84a8, haze: 0.44, snowLine: 120, sharp: 0.8,
        sub: [{ radius: 1800 * scale, depth: 600, amp: 500, seed: 15, color: 0x8ea3b6, shade: 0x7890b0, haze: 0.5, snowLine: 140, sharp: 0.9 }],
      },
      {
        radius: 2150 * scale, depth: 700, base: -20, amp: 560, seed: 29, color: 0x9fb2c4, shade: 0x8a9fc0, haze: 0.54, snowLine: 150, sharp: 1,
        sub: [{ radius: 2650 * scale, depth: 820, amp: 720, seed: 33, color: 0xa9bacb, shade: 0x93a8c6, haze: 0.6, snowLine: 190, sharp: 1 }],
      },
    ];
  }
  if (theme === 'dolomites') {
    return [
      {
        radius: 900 * scale, depth: 360, base: 0, amp: 230, seed: 5, color: 0x6e7f70, shade: 0x5b6a82, haze: 0.3, snowLine: 200, sharp: 0.7,
        trees: 0.8, treeH: 26, treeLine: 160, treeColor: 0x2f4a3f, treeShade: 0x26394a,
        sub: [{ radius: 1110 * scale, depth: 400, amp: 300, seed: 8, color: 0x7f8b84, shade: 0x67768e, haze: 0.37, snowLine: 240, trees: 0.5, treeH: 32, treeLine: 170, sharp: 0.8 }],
      },
      {
        radius: 1350 * scale, depth: 520, base: -40, amp: 420, seed: 13, color: 0xa7a59b, shade: 0x7e8ba6, haze: 0.42, snowLine: 300, sharp: 1,
        sub: [{ radius: 1680 * scale, depth: 600, amp: 540, seed: 17, color: 0xadafaa, shade: 0x8593ad, haze: 0.48, snowLine: 330, sharp: 1 }],
      },
      {
        radius: 2000 * scale, depth: 700, base: -80, amp: 650, seed: 31, color: 0xb3bccb, shade: 0x93a3bf, haze: 0.52, snowLine: 380, sharp: 1,
        sub: [{ radius: 2500 * scale, depth: 820, amp: 880, seed: 35, color: 0xb9c3d1, shade: 0x9aabc6, haze: 0.6, snowLine: 420, sharp: 1 }],
      },
    ];
  }
  return [
    {
      radius: 980 * scale, depth: 360, base: 0, amp: 170, seed: 7, color: 0x56684f, shade: 0x4f6274, haze: 0.28, sharp: 0.3,
      trees: 1, treeH: 26, treeColor: 0x2e4a3e, treeShade: 0x283c4a,
      sub: [{ radius: 1190 * scale, depth: 380, amp: 230, seed: 9, color: 0x667a68, shade: 0x586b80, haze: 0.36, sharp: 0.45, trees: 0.65, treeH: 32 }],
    },
    {
      radius: 1450 * scale, depth: 520, base: -10, amp: 320, seed: 17, color: 0x7a8c8e, shade: 0x6a7f99, haze: 0.44, sharp: 0.55,
      trees: 0.35, treeH: 40, treeLine: 220,
      sub: [{ radius: 1780 * scale, depth: 600, amp: 380, seed: 19, color: 0x889aa6, shade: 0x7589a6, haze: 0.5, sharp: 0.8, snowLine: 380 }],
    },
    {
      radius: 2150 * scale, depth: 700, base: -30, amp: 470, seed: 37, color: 0x95a8ba, shade: 0x8499b4, haze: 0.55, snowLine: 330, sharp: 0.95,
      sub: [{ radius: 2650 * scale, depth: 820, amp: 600, seed: 43, color: 0xa2b3c4, shade: 0x8ea2bd, haze: 0.62, snowLine: 380, sharp: 1 }],
    },
  ];
};
