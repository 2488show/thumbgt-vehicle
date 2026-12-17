/**
 * [④ 路] 特效：柔和的扬尘和雪雾、飞溅的碎石和雪块、持久的胎痕、火花和喷火。
 * 不再是漫画描边的烟团和拟声字（参考视频里没有）；比赛中的白色速度线和路边流线也去掉了。
 * 全部由物理报告的东西驱动（轮胎打滑、路面、腾空、碰撞）。
 *
 * 画质档（vis/quality.ts）在 reset() 时读：
 *   high：粒子上限 900，胎痕 20000 段；mid：560 / 10000；low：260 / 4000（扬尘数量再乘 Game 给的 setQuality 系数）。
 * 一共 3 次绘制：粒子（一次实例化绘制）、胎痕（一次）、放能时的气流线（只在放能时）。
 */
import * as THREE from 'three';
import type { TrackSpline } from '../core/track/TrackSpline';
import type { CarState, World } from '../core/types';
import { specOf } from '../core/cars';
import { visQuality } from './vis/quality';
import { getSceneDepth } from './vis/look/depth';

const CELLS = 4;
const CELL_PX = 128;
/** 图集里的格子（编号沿用以前的，外部仍在用 SPRITE.hiss / SPRITE.pop 调 word，现在 word 不画东西）。 */
export const SPRITE = { smokeA: 0, smokeB: 1, dust: 2, star: 3, flame: 4, bang: 5, swish: 6, clang: 7, pop: 8, hiss: 9, spark: 10, stone: 11, snow: 12, snowChunk: 13, thud: 14, rush: 15 } as const;
/** 漫画拟声字（砰、唰、咚……）：参考视频里没有，关掉。 */
const COMIC_WORDS = false;

const lcg = (seed: number): (() => number) => {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
};

/** 柔和的粒子图集：白色（颜色由每个粒子的色调决定），alpha 是形状。 */
const drawAtlas = (): HTMLCanvasElement => {
  const cv = document.createElement('canvas');
  cv.width = CELLS * CELL_PX;
  cv.height = CELLS * CELL_PX;
  const g = cv.getContext('2d') as CanvasRenderingContext2D;
  const rand = lcg(97);
  const cell = (i: number, fn: (cx: number, cy: number) => void): void => {
    const x = (i % CELLS) * CELL_PX;
    const y = Math.floor(i / CELLS) * CELL_PX;
    g.save();
    g.translate(x, y);
    g.beginPath();
    g.rect(0, 0, CELL_PX, CELL_PX);
    g.clip();
    fn(CELL_PX / 2, CELL_PX / 2);
    g.restore();
  };
  const blob = (x: number, y: number, r: number, a: number, col = '255,255,255'): void => {
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, `rgba(${col},${a})`);
    gr.addColorStop(0.5, `rgba(${col},${a * 0.6})`);
    gr.addColorStop(1, `rgba(${col},0)`);
    g.fillStyle = gr;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  };
  /** 一团烟：很多软圆叠起来，边缘有起伏，下面略暗（顶上受光）。 */
  const puff = (n: number, spread: number, rMin: number, rMax: number, a: number) => (cx: number, cy: number): void => {
    for (let k = 0; k < n; k++) {
      const ang = rand() * Math.PI * 2;
      const d = Math.sqrt(rand()) * spread;
      const r = rMin + rand() * (rMax - rMin);
      const shade = Math.round(255 - Math.max(0, Math.sin(ang)) * d * 0.9);
      blob(cx + Math.cos(ang) * d, cy + Math.sin(ang) * d * 0.85, Math.min(r, 62 - d), a, `${shade},${shade},${shade}`);
    }
  };
  cell(SPRITE.smokeA, puff(14, 26, 16, 34, 0.34));
  cell(SPRITE.smokeB, puff(18, 30, 12, 30, 0.3));
  cell(SPRITE.dust, puff(22, 32, 10, 28, 0.3));
  cell(SPRITE.snow, puff(16, 28, 14, 32, 0.36));
  // 闪光（碰撞时）。
  cell(SPRITE.star, (cx, cy) => {
    blob(cx, cy, 60, 0.9);
    blob(cx, cy, 22, 1);
  });
  // 火焰：柔和的泪滴，白芯、黄、橙。
  cell(SPRITE.flame, (cx, cy) => {
    const tear = (s: number, col: string, a: number): void => {
      g.save();
      g.filter = `blur(${6 * s}px)`;
      g.beginPath();
      g.moveTo(cx - 44 * s, cy);
      g.quadraticCurveTo(cx - 8 * s, cy - 26 * s, cx + 50 * s, cy);
      g.quadraticCurveTo(cx - 8 * s, cy + 26 * s, cx - 44 * s, cy);
      g.fillStyle = `rgba(${col},${a})`;
      g.fill();
      g.restore();
    };
    tear(1.05, '255,90,40', 0.7);
    tear(0.75, '255,190,80', 0.85);
    tear(0.4, '255,250,230', 1);
  });
  // 火花：发光的短线。
  cell(SPRITE.spark, (cx, cy) => {
    const gr = g.createLinearGradient(cx - 50, cy, cx + 50, cy);
    gr.addColorStop(0, 'rgba(255,255,255,0)');
    gr.addColorStop(0.7, 'rgba(255,255,255,1)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr;
    g.save();
    g.filter = 'blur(2px)';
    g.fillRect(cx - 50, cy - 5, 100, 10);
    g.restore();
  });
  // 碎石：有棱角的小块，上面亮下面暗，没有描边。
  cell(SPRITE.stone, (cx, cy) => {
    const pts: [number, number][] = [];
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2 + rand() * 0.6;
      const r = 26 + rand() * 18;
      pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r * 0.8]);
    }
    g.beginPath();
    pts.forEach(([x, y], k) => (k ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.closePath();
    const gr = g.createLinearGradient(cx, cy - 40, cx, cy + 40);
    gr.addColorStop(0, '#ffffff');
    gr.addColorStop(1, '#8a8a8a');
    g.fillStyle = gr;
    g.fill();
    g.fillStyle = 'rgba(255,255,255,0.5)';
    g.beginPath();
    g.moveTo(pts[0][0], pts[0][1]);
    g.lineTo(pts[1][0], pts[1][1]);
    g.lineTo(cx, cy);
    g.closePath();
    g.fill();
  });
  // 雪块：软边的白团。
  cell(SPRITE.snowChunk, (cx, cy) => {
    blob(cx, cy, 44, 1);
    blob(cx - 10, cy - 8, 26, 1);
    blob(cx + 12, cy + 6, 24, 0.8, '220,232,248');
  });
  // [⑤ 扬尘] 体积感的大团尘雾：逐像素分形噪声 × 几团高斯，边缘起伏、中间浓；rgb 是「顶上受光、底下背光」的明暗。
  cloudCell(g, CLOUD_A, 11, 0.95, 5);
  cloudCell(g, CLOUD_B, 23, 1.05, 7);
  cloudCell(g, CLOUD_HAZE, 37, 0.7, 3);
  return cv;
};

/** 尘雾图集格子（借用不再画的拟声字格子）。 */
const CLOUD_A = SPRITE.bang;
const CLOUD_B = SPRITE.swish;
const CLOUD_HAZE = SPRITE.clang;

/** 逐像素画一格云：`seed` 换形状，`contrast` 噪声强弱，`lumps` 高斯团数。 */
const cloudCell = (g: CanvasRenderingContext2D, idx: number, seed: number, contrast: number, lumps: number): void => {
  const N = CELL_PX;
  const rand = lcg(seed * 7919);
  // 32×32 的格点噪声（四方连续不需要，格子之间有空白）。
  const G = 33;
  const grid = new Float32Array(G * G);
  for (let k = 0; k < grid.length; k++) grid[k] = rand();
  const vn = (x: number, y: number): number => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const fx = x - xi;
    const fy = y - yi;
    const a = grid[(yi % G) * G + (xi % G)];
    const b = grid[(yi % G) * G + ((xi + 1) % G)];
    const c = grid[((yi + 1) % G) * G + (xi % G)];
    const d = grid[((yi + 1) % G) * G + ((xi + 1) % G)];
    const ux = fx * fx * (3 - 2 * fx);
    const uy = fy * fy * (3 - 2 * fy);
    return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
  };
  const fbm = (x: number, y: number): number => vn(x, y) * 0.5 + vn(x * 2.03, y * 2.03) * 0.28 + vn(x * 4.1, y * 4.1) * 0.15 + vn(x * 8.3, y * 8.3) * 0.07;
  const L: [number, number, number][] = [];
  for (let k = 0; k < lumps; k++) {
    const a = rand() * Math.PI * 2;
    const d = Math.sqrt(rand()) * 0.32;
    L.push([Math.cos(a) * d, Math.sin(a) * d * 0.8, 0.22 + rand() * 0.16]);
  }
  const img = g.createImageData(N, N);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = (x + 0.5) / N - 0.5;
      const v = (y + 0.5) / N - 0.5;
      let m = 0;
      for (const [lx, ly, lr] of L) m += Math.exp(-((u - lx) ** 2 + (v - ly) ** 2) / (lr * lr));
      m = Math.min(1, m * 0.75);
      const r = Math.hypot(u, v) * 2;
      const edge = Math.max(0, 1 - r) ** 0.8;
      const n = fbm(x / 9 + 3, y / 9 + 5);
      let dens = m * edge * (1 - contrast * 0.5 + contrast * n);
      dens = Math.max(0, Math.min(1, (dens - 0.06) * 1.35));
      // 顶上亮、底下暗（v 向下为正），噪声里的凸起也亮一点。
      const shade = Math.max(0.55, Math.min(1, 0.86 - v * 0.55 + (n - 0.5) * 0.3));
      const o = (y * N + x) * 4;
      img.data[o] = img.data[o + 1] = img.data[o + 2] = Math.round(shade * 255);
      img.data[o + 3] = Math.round(dens * 255);
    }
  }
  g.putImageData(img, (idx % CELLS) * N, Math.floor(idx / CELLS) * N);
};

/** 粒子的画法：0 柔和烟团（受光、变大、淡出），1 实心小块（受光、大小不变），2 发光（叠加、不受光）。 */
const MODE_PUFF = 0;
const MODE_SOLID = 1;
const MODE_GLOW = 2;

interface Particle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  size0: number;
  size1: number;
  rot: number;
  spin: number;
  cell: number;
  r: number;
  g: number;
  b: number;
  /** 烟团：多快长到最大 / 最浓（寿命的比例）。 */
  peak: number;
  /** 向下的加速度（m/s²）：碎石落下，烟不落。 */
  grav: number;
  /** 最浓时的不透明度。 */
  alpha: number;
  mode: number;
  /** 水平速度的阻尼（每秒）。 */
  drag: number;
  /** [⑤] 地面高度：着色器按离地高度把贴地的部分淡掉（软粒子的近似）；很低的值表示不淡。 */
  gy: number;
  /** [⑤] 到镜头的深度（排序用）。 */
  d: number;
  /** [⑤] 画的时候把中心抬高「当前大小 × lift」：烟团越长越大、但底边一直贴着地。 */
  lift: number;
}

/**
 * [⑤] 画质档：粒子上限、胎痕段数；`haze` 是否有停留很久的大片薄尘（把远处吃成一层纱）；
 * `big` 大团尘雾的发射率系数（大透明粒子最吃填充率，低档少发一些、但单个更大一点补体积）。
 */
const QUALITY = {
  high: { particles: 900, skid: 20000, haze: true, big: 1 },
  mid: { particles: 560, skid: 10000, haze: true, big: 0.7 },
  low: { particles: 260, skid: 4000, haze: false, big: 0.45 },
} as const;
const MAX_P = QUALITY.high.particles;
const MAX_SKID = QUALITY.high.skid;

/** 胎痕的颜色（乘到路面上）：0 柏油上的黑胶，1 砂石 / 泥 / 草上的深色压痕，2 雪上的蓝色沟。sRGB。 */
const SKID_TINT = [new THREE.Color(0x2a2a2c), new THREE.Color(0x7a5644), new THREE.Color(0x9aaed0)];

/** 秋林扬尘偏棕黄，雪雾冷白，柏油上的胎烟灰白，草上带点绿。 */
const DUST = { dirt: 0xd4b48a, dirtDark: 0xb39472, haze: 0xd2bea0, snow: 0xf2f6fb, snowShade: 0xd6e0ee, ice: 0xe8f0fa, smoke: 0xdcd8d4, grass: 0xbcb27a };
const STONE = { dirt: 0x5a4333, snow: 0xf4f8ff };
/** [⑤] 一点点风：停在空中的尘慢慢往一边飘。 */
const WIND = { x: 0.45, z: 0.25 };
/**
 * [D 第四轮] 软粒子（读 A 镜头包的场景深度图 getSceneDepth()）：烟团每个像素和它后面的场景（地面、车身、护栏、树）
 * 的距离小于「软边距离」就淡掉，不再有一条硬线。软边距离 = clamp(团的大小 × k, min, max)（米）。
 * 深度图是 null（底座、或 A 包关掉时）就退回原来的近似（按发射处地面高度淡出贴地的一截）。
 * fx.softDist 调参项就是 k。
 */
export const FX_SOFT = { k: 0.3, min: 0.35, max: 3.0 };

type Ground = 'tarmac' | 'dirt' | 'snow' | 'ice' | 'grass' | 'none';
const groundOf = (surface: string): Ground =>
  surface === 'asphalt' || surface === 'kerb' || surface === 'pit'
    ? 'tarmac'
    : surface === 'snow'
      ? 'snow'
      : surface === 'ice'
        ? 'ice'
        : surface === 'grass'
          ? 'grass'
          : surface === 'wall'
            ? 'none'
            : 'dirt';

export class Fx {
  readonly group = new THREE.Group();
  /** 0..1 camera shake requested by impacts; the camera reads and decays it. */
  shake = 0;

  private readonly parts: Particle[] = [];
  private readonly pGeo: THREE.InstancedBufferGeometry;
  private readonly pMat: THREE.ShaderMaterial;
  private readonly iPos: THREE.InstancedBufferAttribute;
  private readonly iData: THREE.InstancedBufferAttribute;
  private readonly iTint: THREE.InstancedBufferAttribute;
  private readonly iExtra: THREE.InstancedBufferAttribute;
  private readonly atlas: THREE.CanvasTexture;
  private maxP: number = QUALITY.high.particles;

  private readonly skidGeo: THREE.BufferGeometry;
  private readonly skidPos: Float32Array;
  /** 每个顶点：(段号, 种类, 深浅, 横向 -1..1)。 */
  private readonly skidM: Float32Array;
  /** 每个顶点：沿胎痕的距离（米），画花纹用。 */
  private readonly skidL: Float32Array;
  private readonly skidMat: THREE.ShaderMaterial;
  private skidHead = 0;
  private skidCount = 0;
  private maxSkid: number = QUALITY.high.skid;
  /** Segments laid since the race began: the age of a mark is skidTotal minus its own number. */
  private skidTotal = 0;
  private readonly wheelR = new Map<string, number>();
  private readonly lastSkid = new Map<number, { x: number; y: number; z: number; lx: number; lz: number; on: boolean; along: number; kind: number }>();

  private readonly towGeo: THREE.BufferGeometry;
  private readonly towMat: THREE.MeshBasicMaterial;
  private readonly tows: THREE.Mesh[] = [];
  private readonly emitAcc = new Float32Array(64 * 4);
  private readonly stoneAcc = new Float32Array(64 * 4);
  /** [⑤] 整车大团尘雾的发射累计：每车 3 个（车后、甩尾侧喷、薄尘纱）。 */
  private readonly carAcc = new Float32Array(64 * 3);
  private clock = 0;
  private quality = 1;
  // [视] Jumps: time each car has been off the ground and its last vertical speed in the air.
  private readonly airT = new Float32Array(64);
  private readonly airVy = new Float32Array(64);
  // [视] Boost strip push: 0..1 glow of the effects (decays), when the last one went off, what the engine showed.
  private boostK = 0;
  private boostAt = -99;
  private boostSustain = 0;
  private prevStore = 0;
  private prevPush = 0;
  private player: CarState | null = null;
  /** Where the player's exhaust is, in the car's own frame (learnt from the flames Game asks for). */
  private readonly exhaustLocal = new THREE.Vector3(0, 0.32, -2.1);
  /** 场景里的太阳和天光（粒子按它们受光）；第一次 update 时从场景里找。 */
  private sun: THREE.DirectionalLight | null = null;
  private hemi: THREE.HemisphereLight | null = null;

  /** [D 第四轮] 深度图有没有接上（换了就重新编译粒子着色器：有深度图才定义 SOFT_DEPTH）。 */
  private depthTex: THREE.Texture | null = null;
  private syncDepth(): void {
    const d = getSceneDepth();
    const u = this.pMat.uniforms;
    if (d.texture !== this.depthTex) {
      this.depthTex = d.texture;
      u.uDepth.value = d.texture;
      if (d.texture) this.pMat.defines.SOFT_DEPTH = '';
      else delete this.pMat.defines.SOFT_DEPTH;
      this.pMat.needsUpdate = true;
    }
    if (d.texture) (u.uDepthNF.value as THREE.Vector2).set(d.near, d.far);
    (u.uSoft.value as THREE.Vector3).set(FX_SOFT.k, FX_SOFT.min, FX_SOFT.max);
  }

  constructor() {
    this.atlas = new THREE.CanvasTexture(drawAtlas());
    this.atlas.colorSpace = THREE.SRGBColorSpace;
    this.atlas.anisotropy = 2;
    const quad = new THREE.PlaneGeometry(1, 1);
    this.pGeo = new THREE.InstancedBufferGeometry();
    this.pGeo.setAttribute('position', quad.getAttribute('position'));
    this.pGeo.setAttribute('uv', quad.getAttribute('uv'));
    this.pGeo.setIndex(quad.getIndex());
    this.iPos = new THREE.InstancedBufferAttribute(new Float32Array(MAX_P * 3), 3);
    this.iData = new THREE.InstancedBufferAttribute(new Float32Array(MAX_P * 3), 3);
    this.iTint = new THREE.InstancedBufferAttribute(new Float32Array(MAX_P * 3), 3);
    this.iExtra = new THREE.InstancedBufferAttribute(new Float32Array(MAX_P * 4), 4);
    for (const a of [this.iPos, this.iData, this.iTint, this.iExtra]) a.setUsage(THREE.DynamicDrawUsage);
    this.pGeo.setAttribute('iPos', this.iPos);
    this.pGeo.setAttribute('iData', this.iData);
    this.pGeo.setAttribute('iTint', this.iTint);
    this.pGeo.setAttribute('iExtra', this.iExtra);
    this.pGeo.instanceCount = 0;
    // 预乘 alpha 混合：同一次绘制里既有普通的烟（挡住后面）也有叠加的发光（只加亮）。
    // [⑤] 软粒子的近似（拿不到深度图：主画面渲染到多重采样目标，不能边写边读）：
    //   1) 每个顶点算回世界坐标，按离地高度把贴地的那一截淡掉，烟团和地面交界处没有硬边；
    //   2) 按到镜头的距离淡出（车内视角淡得更早、更远，免得糊满风挡）。
    // 受光：天光 + 太阳（顶上亮），镜头朝太阳时按前向散射给边缘加一圈亮（薄的地方更亮）。
    this.pMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      fog: true,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      uniforms: THREE.UniformsUtils.merge([
        THREE.UniformsLib.fog,
        {
          map: { value: null },
          uAmb: { value: new THREE.Color(1, 1, 1) },
          uSun: { value: new THREE.Color(0, 0, 0) },
          uSunDir: { value: new THREE.Vector3(0, 1, 0) },
          uNear: { value: new THREE.Vector2(1.2, 3.5) },
          uDepth: { value: null },
          uDepthNF: { value: new THREE.Vector2(0.1, 1000) },
          uSoft: { value: new THREE.Vector3(FX_SOFT.k, FX_SOFT.min, FX_SOFT.max) },
          // [特效 8] 尾灯照尘雾：两个尾灯的位置、朝后的方向、颜色 × 强度。
          uTailA: { value: new THREE.Vector3() },
          uTailB: { value: new THREE.Vector3() },
          uTailBack: { value: new THREE.Vector3(0, 0, -1) },
          uTailCol: { value: new THREE.Color(0, 0, 0) },
        },
      ]),
      vertexShader: /* glsl */ `
        attribute vec3 iPos; attribute vec3 iData; attribute vec3 iTint; attribute vec4 iExtra;
        uniform vec3 uAmb; uniform vec3 uSun; uniform vec3 uSunDir; uniform vec2 uNear; uniform vec3 uSoft;
        uniform vec3 uTailA; uniform vec3 uTailB; uniform vec3 uTailBack; uniform vec3 uTailCol;
        varying vec4 vClip; varying float vSoftD; varying vec3 vTail;
        varying vec2 vUv; varying vec3 vTint; varying vec3 vSunC; varying vec3 vRim; varying float vA; varying float vGlow; varying float vFogDepth;
        varying float vH; varying float vSoft;
        void main(){
          vec4 mv = viewMatrix * vec4(iPos, 1.0);
          float depth = max(0.05, -mv.z);
          float size = iData.x;
          float fade = 1.0;
          float mode = iExtra.y;
          if (mode < 0.5) {
            // 烟和尘：不会大过屏幕的一定比例，靠近镜头前就淡掉；画面下方（仪表处）更早淡掉。
            size = min(size, depth * 0.55);
            vec4 c0 = projectionMatrix * mv;
            float ndcY = c0.y / max(c0.w, 0.05);
            float low = smoothstep(-0.2, -0.6, ndcY);
            fade = smoothstep(uNear.x, uNear.y, depth) * (1.0 - low * 0.6 * (1.0 - smoothstep(5.5, 10.0, depth)));
          } else if (mode < 1.5) {
            // 碎石 / 雪块贴着镜头飞过时淡掉（不然是一个个糊的大白点）。
            fade = smoothstep(0.7, 1.8, depth);
          }
          float cs = cos(iData.y); float sn = sin(iData.y);
          vec2 p = vec2(position.x * cs - position.y * sn, position.x * sn + position.y * cs) * size;
          mv.xy += p;
          gl_Position = projectionMatrix * mv;
          // 这个角在世界里的高度（视图矩阵的旋转部分转置回去）。
          vec3 wOff = transpose(mat3(viewMatrix)) * vec3(p, 0.0);
          vH = iPos.y + wOff.y - iExtra.z;
          // [特效 8] 尾灯点光：车尾后方的尘雾朝灯的一侧染红（灯朝后照，前面不照）。
          vTail = vec3(0.0);
          if (mode < 0.5 && uTailCol.r > 0.001) {
            vec3 wp = iPos + wOff;
            vec3 dA = wp - uTailA; vec3 dB = wp - uTailB;
            float lA = dot(dA, dA); float lB = dot(dB, dB);
            float cA = smoothstep(-0.25, 0.5, dot(dA, uTailBack) * inversesqrt(lA + 1e-4));
            float cB = smoothstep(-0.25, 0.5, dot(dB, uTailBack) * inversesqrt(lB + 1e-4));
            vTail = uTailCol * (cA / (1.0 + lA * 0.9) + cB / (1.0 + lB * 0.9));
          }
          vSoft = mode < 0.5 ? max(0.25, size * 0.22) : 0.0;
          vClip = gl_Position;
          vSoftD = mode < 0.5 ? clamp(size * uSoft.x, uSoft.y, uSoft.z) : 0.0;
          float cx = mod(iData.z, ${CELLS}.0); float cy = floor(iData.z / ${CELLS}.0);
          vUv = (vec2(cx, ${CELLS - 1}.0 - cy) + uv) / ${CELLS}.0;
          vec3 sunV = normalize((viewMatrix * vec4(uSunDir, 0.0)).xyz);
          if (mode < 1.5) {
            // 朝太阳的一边亮一点（按顶点在团里的位置粗估）。
            float side = 0.8 + 0.3 * dot(normalize(vec3(position.xy, 0.55)), sunV);
            vTint = iTint * uAmb;
            vSunC = iTint * uSun * side;
            // 前向散射（Henyey-Greenstein, g≈0.55）：视线（镜头→粒子）和太阳方向越一致越亮；只给烟团。
            vec3 vd = normalize(mv.xyz);
            float cosT = dot(vd, -sunV);
            float g = 0.55;
            float hg = (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * cosT, 1.5) * 0.25;
            vRim = mode < 0.5 ? uSun * hg * mix(vec3(1.0), iTint, 0.35) : vec3(0.0);
          } else {
            vTint = iTint; vSunC = vec3(0.0); vRim = vec3(0.0);
          }
          vA = iExtra.x * fade;
          vGlow = mode > 1.5 ? 1.0 : 0.0;
          vFogDepth = -mv.z;
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D map; varying vec2 vUv; varying vec3 vTint; varying vec3 vSunC; varying vec3 vRim; varying float vA; varying float vGlow; varying float vFogDepth;
        varying float vH; varying float vSoft;
        varying vec4 vClip; varying float vSoftD; varying vec3 vTail;
        #ifdef SOFT_DEPTH
          #include <packing>
          uniform sampler2D uDepth; uniform vec2 uDepthNF;
        #endif
        #ifdef USE_FOG
          uniform vec3 fogColor;
          #ifdef FOG_EXP2
            uniform float fogDensity;
          #else
            uniform float fogNear; uniform float fogFar;
          #endif
        #endif
        void main(){
          vec4 t = texture2D(map, vUv);
          float a = t.a * vA;
          // 软粒子：贴地的那一截淡掉。
          if (vSoft > 0.0) {
            #ifdef SOFT_DEPTH
              // 真正的软粒子：这个像素后面的场景离烟团多远（视线方向的米数），越近越透明。
              vec2 suv = vClip.xy / vClip.w * 0.5 + 0.5;
              float sceneD = -perspectiveDepthToViewZ(texture2D(uDepth, suv).x, uDepthNF.x, uDepthNF.y);
              a *= smoothstep(0.0, vSoftD, sceneD - vFogDepth);
            #else
              a *= smoothstep(0.0, vSoft, vH);
            #endif
          }
          if (a < 0.003) discard;
          // 图集 rgb 是团内明暗：天光照满，太阳按明暗照；薄的边缘透光（逆光时发亮）。
          vec3 c = t.rgb * vTint + vSunC * (t.r * t.r * 1.15);
          c += vRim * (0.35 + 1.6 * (1.0 - t.a));
          // [特效 8] 尾灯照到的一侧（团的亮面多吃一点，薄边透光）。
          c += vTail * (0.45 + 0.55 * t.r + 0.6 * (1.0 - t.a));
          float fogF = 0.0;
          #ifdef USE_FOG
            #ifdef FOG_EXP2
              fogF = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
            #else
              fogF = smoothstep(fogNear, fogFar, vFogDepth);
            #endif
            c = mix(c, fogColor, fogF * (1.0 - vGlow));
          #endif
          a *= 1.0 - fogF * vGlow;
          gl_FragColor = vec4(c * a, a * (1.0 - vGlow));
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.pMat.uniforms.map.value = this.atlas;
    const pMesh = new THREE.Mesh(this.pGeo, this.pMat);
    pMesh.frustumCulled = false;
    pMesh.renderOrder = 5;
    this.group.add(pMesh);
    quad.dispose();

    // 胎痕：乘到路面上（在太阳下和阴影里都只是变暗 / 变蓝），越老越淡，缓冲满了才被新的覆盖。
    this.skidPos = new Float32Array(MAX_SKID * 18);
    this.skidM = new Float32Array(MAX_SKID * 24);
    this.skidL = new Float32Array(MAX_SKID * 6);
    this.skidGeo = new THREE.BufferGeometry();
    this.skidGeo.setAttribute('position', new THREE.BufferAttribute(this.skidPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.skidGeo.setAttribute('aM', new THREE.BufferAttribute(this.skidM, 4).setUsage(THREE.DynamicDrawUsage));
    this.skidGeo.setAttribute('aL', new THREE.BufferAttribute(this.skidL, 1).setUsage(THREE.DynamicDrawUsage));
    this.skidGeo.setDrawRange(0, 0);
    this.skidMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      fog: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.DstColorFactor,
      blendDst: THREE.ZeroFactor,
      uniforms: THREE.UniformsUtils.merge([
        THREE.UniformsLib.fog,
        { uHead: { value: 0 }, uMax: { value: MAX_SKID }, uTint0: { value: SKID_TINT[0] }, uTint1: { value: SKID_TINT[1] }, uTint2: { value: SKID_TINT[2] } },
      ]),
      vertexShader: /* glsl */ `
        attribute vec4 aM; attribute float aL; uniform float uHead; uniform float uMax;
        varying float vA; varying float vKind; varying float vX; varying float vL; varying float vFogDepth;
        void main(){
          float age = uHead - aM.x;
          vA = aM.z * (1.0 - smoothstep(uMax * 0.6, uMax * 0.98, age));
          vKind = aM.y; vX = aM.w; vL = aL;
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mvPosition;
          vFogDepth = -mvPosition.z;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uTint0; uniform vec3 uTint1; uniform vec3 uTint2;
        varying float vA; varying float vKind; varying float vX; varying float vL; varying float vFogDepth;
        #ifdef USE_FOG
          uniform vec3 fogColor;
          #ifdef FOG_EXP2
            uniform float fogDensity;
          #else
            uniform float fogNear; uniform float fogFar;
          #endif
        #endif
        void main(){
          vec3 tint = vKind < 0.5 ? uTint0 : vKind < 1.5 ? uTint1 : uTint2;
          // 软边；砂石和雪上有块状的胎纹印。
          float edge = 1.0 - smoothstep(0.55, 1.0, abs(vX));
          float tread = vKind < 0.5 ? 1.0 : 0.78 + 0.22 * step(0.45, fract(vL * 5.5 + step(0.0, vX) * 0.5));
          // 雪上的沟：两边的雪被推高（亮一点），中间深。
          float a = vA * edge * tread;
          float fogF = 0.0;
          #ifdef USE_FOG
            #ifdef FOG_EXP2
              fogF = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
            #else
              fogF = smoothstep(fogNear, fogFar, vFogDepth);
            #endif
          #endif
          vec3 f = mix(vec3(1.0), tint, a * (1.0 - fogF));
          gl_FragColor = vec4(f, 1.0);
        }`,
    });
    const skid = new THREE.Mesh(this.skidGeo, this.skidMat);
    skid.frustumCulled = false;
    skid.renderOrder = 1;
    this.group.add(skid);

    // Air lines trailing a car at speed: where the tow is (很淡).
    const tp: number[] = [];
    const streak = (x: number, y: number, len: number, w: number): void => {
      tp.push(x - w, y, 0, x + w, y, 0, x + w * 0.2, y, -len, x - w, y, 0, x + w * 0.2, y, -len, x - w * 0.2, y, -len);
    };
    streak(-0.62, 0.55, 1, 0.045);
    streak(0.62, 0.55, 0.86, 0.045);
    streak(-0.3, 1.02, 0.7, 0.035);
    streak(0.34, 0.98, 0.94, 0.035);
    streak(0, 0.3, 0.6, 0.04);
    this.towGeo = new THREE.BufferGeometry();
    this.towGeo.setAttribute('position', new THREE.Float32BufferAttribute(tp, 3));
    this.towMat = new THREE.MeshBasicMaterial({ color: 0xfff6e6, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false });
  }

  setQuality(q: number): void {
    this.quality = q;
  }

  /** New race: forget everything drawn so far. */
  reset(carCount: number): void {
    const q = QUALITY[visQuality()];
    this.maxP = q.particles;
    this.maxSkid = q.skid;
    this.skidMat.uniforms.uMax.value = this.maxSkid;
    this.parts.length = 0;
    this.pGeo.instanceCount = 0;
    this.skidHead = 0;
    this.skidCount = 0;
    this.skidTotal = 0;
    this.skidMat.uniforms.uHead.value = 0;
    this.skidGeo.setDrawRange(0, 0);
    this.lastSkid.clear();
    this.emitAcc.fill(0);
    this.stoneAcc.fill(0);
    this.carAcc.fill(0);
    for (const t of this.tows) this.group.remove(t);
    this.tows.length = 0;
    this.airT.fill(0);
    this.airVy.fill(0);
    this.boostK = 0;
    this.boostAt = -99;
    this.boostSustain = 0;
    this.prevStore = 0;
    this.prevPush = 0;
    this.sun = null;
    this.hemi = null;
    for (let i = 0; i < carCount; i++) {
      const m = new THREE.Mesh(this.towGeo, this.towMat);
      m.visible = false;
      m.frustumCulled = false;
      m.renderOrder = 4;
      this.group.add(m);
      this.tows.push(m);
    }
  }

  /** 旧接口（烟团）：默认画法是柔和烟团。 */
  spawn(cell: number, x: number, y: number, z: number, vx: number, vy: number, vz: number, size0: number, size1: number, life: number, tint = 0xffffff, peak = 0.25, spin = 0, grav = 0): void {
    const solid = cell === SPRITE.stone || cell === SPRITE.snowChunk;
    const glow = cell === SPRITE.flame || cell === SPRITE.spark || cell === SPRITE.star;
    this.emit(cell, x, y, z, vx, vy, vz, size0, size1, life, tint, glow ? 1 : solid ? 1 : 0.5, glow ? MODE_GLOW : solid ? MODE_SOLID : MODE_PUFF, peak, spin, grav, solid ? 0.4 : 2.2);
  }

  private emit(
    cell: number,
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    size0: number,
    size1: number,
    life: number,
    tint: number,
    alpha: number,
    mode: number,
    peak = 0.2,
    spin = 0,
    grav = 0,
    drag = 2.2,
    gy = -1e4,
    lift = 0,
  ): void {
    // 满了就顶掉一个（顺序无所谓，每帧会按深度重排）。
    if (this.parts.length >= this.maxP) {
      const last = this.parts.pop() as Particle;
      if (this.parts.length) this.parts[0] = last;
    }
    const c = _col.setHex(tint);
    this.parts.push({ x, y, z, vx, vy, vz, age: 0, life, size0, size1, rot: Math.random() * Math.PI * 2, spin, cell, r: c.r, g: c.g, b: c.b, peak, grav, alpha, mode, drag, gy, lift, d: 0 });
  }

  /** [⑤] 烟团的发射余量：粒子快满时少发烟（不去顶掉正在空中停留的大团），碎石火花照发。 */
  private room(): number {
    const n = this.parts.length;
    return Math.max(0, Math.min(1, (this.maxP * 0.92 - n) / (this.maxP * 0.3)));
  }

  private radiusOf(specId: string): number {
    let r = this.wheelR.get(specId);
    if (r === undefined) {
      r = specOf(specId).wheelRadius;
      this.wheelR.set(specId, r);
    }
    return r;
  }

  /** 碰撞：一团闪光、几颗火花、一点尘土（不再有星星和拟声字）。 */
  impact(point: THREE.Vector3, strength: number, wall: boolean): void {
    const s = Math.min(1, strength);
    this.emit(SPRITE.star, point.x, point.y + 0.5, point.z, 0, 0.3, 0, 0.5, 1.2 + 1.2 * s, 0.18, 0xffe2b0, 0.8, MODE_GLOW, 0.15);
    const n = 6 + Math.round(8 * s);
    for (let k = 0; k < n; k++) {
      this.emit(SPRITE.spark, point.x, point.y + 0.4, point.z, (Math.random() - 0.5) * 12, 1.5 + Math.random() * 5, (Math.random() - 0.5) * 12, 0.35, 0.18, 0.25 + Math.random() * 0.2, 0xffc070, 1, MODE_GLOW, 0.05, 0, 9, 0.5);
    }
    for (let k = 0; k < 3; k++) {
      this.emit(SPRITE.dust, point.x, point.y + 0.4, point.z, (Math.random() - 0.5) * 3, 0.6 + Math.random(), (Math.random() - 0.5) * 3, 0.6, 2 + s * 1.5, 1.2, wall ? DUST.smoke : DUST.dirt, 0.35, MODE_PUFF, 0.15);
    }
    this.shake = Math.max(this.shake, 0.35 + 0.65 * s);
  }

  /** 以前是浮起的拟声字；参考视频里没有，现在不画（COMIC_WORDS 打开才画）。 */
  word(cell: number, p: THREE.Vector3, size = 1.5, life = 0.7, vx = 0, vz = 0): void {
    if (!COMIC_WORDS) return;
    this.emit(cell, p.x, p.y + 1.7, p.z, vx, 1.6, vz, size * 0.22, size * 0.45, life, 0xffffff, 1, MODE_SOLID, 0.2);
  }

  flame(p: THREE.Vector3, vx: number, vz: number): void {
    const pl = this.player;
    if (pl && p.distanceToSquared(pl.position) < 16) {
      // Learn where the exhaust is on the car (Game knows the model), for the flames of a boost strip.
      _q.copy(pl.quaternion).invert();
      this.exhaustLocal.copy(p).sub(pl.position).applyQuaternion(_q);
    }
    // [特效 8] 加速时不再喷长火舌（卡通、廉价）：加速改由尾灯表现（vis/fx/tailBoost.ts）。
    this.emit(SPRITE.flame, p.x, p.y, p.z, vx, 0.2, vz, 0.35, 0.95, 0.14, 0xffffff, 1, MODE_GLOW, 0.5);
  }

  /**
   * [视] A car came down from a jump: a ring of dust (snow on snow, smoke on tarmac) thrown out round it and stones
   * kicked up. `strength` 0..1 (sink rate and time in the air). update() calls it by itself when a car lands.
   */
  landing(car: CarState, strength: number, world?: World): void {
    const s = Math.min(1, Math.max(0.15, strength));
    const q = car.isPlayer ? this.quality : this.quality * 0.5;
    let gy = 0;
    let snowy = world ? world.trackDef.environment.theme === 'snow' : false;
    let tarmac = 0;
    for (const w of car.wheels) {
      gy += w.worldPos.y - this.radiusOf(car.specId);
      if (w.surface === 'snow' || w.surface === 'ice') snowy = true;
      if (w.surface === 'asphalt' || w.surface === 'kerb' || w.surface === 'pit') tarmac++;
    }
    gy /= 4;
    const cell = tarmac >= 3 ? SPRITE.smokeA : CLOUD_B;
    const tint = snowy ? DUST.snow : tarmac >= 3 ? DUST.smoke : DUST.dirt;
    const yaw = yawOfQ(car.quaternion);
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const n = Math.round((12 + 12 * s) * q);
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2 + Math.random() * 0.4;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      // An ellipse round the car (long along it), thrown outwards and up; wider sideways than along.
      const ox = fx * ca * 1.9 + fz * sa * 1.5;
      const oz = fz * ca * 1.9 - fx * sa * 1.5;
      const out = (2.5 + 4 * s + Math.random() * 1.5) * (0.7 + 0.6 * Math.abs(sa));
      const ol = Math.hypot(ox, oz) || 1;
      this.emit(
        cell,
        car.position.x + ox * 0.8,
        gy + 0.35,
        car.position.z + oz * 0.8,
        (ox / ol) * out + car.velocity.x * 0.35,
        0.4 + 1.0 * s + Math.random() * 0.5,
        (oz / ol) * out + car.velocity.z * 0.35,
        0.8,
        2.8 + 2.6 * s + Math.random() * 1.0,
        2.0 + 1.2 * s + Math.random() * 0.6,
        tint,
        snowy ? 0.5 : 0.45,
        MODE_PUFF,
        0.12,
        (Math.random() - 0.5) * 0.8,
        -0.1,
        1.6,
        gy,
        0.28,
      );
    }
    if (tarmac < 3) {
      const m = Math.round((8 + 12 * s) * q);
      for (let k = 0; k < m; k++) {
        const a = Math.random() * Math.PI * 2;
        this.emit(
          snowy ? SPRITE.snowChunk : SPRITE.stone,
          car.position.x + Math.cos(a) * 1.2,
          gy + 0.1,
          car.position.z + Math.sin(a) * 1.2,
          Math.cos(a) * (2 + 3 * s) + car.velocity.x * 0.25,
          3 + 3.5 * s + Math.random() * 2,
          Math.sin(a) * (2 + 3 * s) + car.velocity.z * 0.25,
          0.07,
          0.06 + Math.random() * 0.07,
          0.6 + Math.random() * 0.25,
          snowy ? STONE.snow : STONE.dirt,
          1,
          MODE_SOLID,
          0.1,
          (Math.random() - 0.5) * 14,
          16,
          0.3,
        );
      }
    }
  }

  /**
   * [视] The stored drift charge went off on a boost strip: the exhaust throws a long jet, cyan air lines stream off
   * the car. `charge` 0..3 (cells stored). update() notices it by itself; Game may call this from 'car:boost-zone'.
   */
  boostBurst(car: CarState, charge: number): void {
    if (this.clock - this.boostAt < 1.0) return;
    this.boostAt = this.clock;
    const k = Math.min(1, 0.45 + charge * 0.2);
    this.boostK = Math.max(this.boostK, k);
    this.boostSustain = 0.6 + 0.35 * charge;
    void car;
  }

  /** [特效 8] 车尾附近的扬尘 / 雪雾量（0..1 左右，平滑过），尾灯光雾的浓淡跟着它。 */
  dustNear = 0;

  /** [特效 8] 尾灯照尘雾（tailBoost 每帧给）：两个尾灯的世界坐标、朝后的方向、颜色 × 强度（全黑 = 不照）。 */
  setTailLight(a: THREE.Vector3, b: THREE.Vector3, back: THREE.Vector3, col: THREE.Color): void {
    const u = this.pMat.uniforms;
    (u.uTailA.value as THREE.Vector3).copy(a);
    (u.uTailB.value as THREE.Vector3).copy(b);
    (u.uTailBack.value as THREE.Vector3).copy(back);
    (u.uTailCol.value as THREE.Color).copy(col);
  }

  /** [特效 8] 加速的程度（0..1，放能后保持、结束后衰减），尾灯效果读它。 */
  get boostLevel(): number {
    return this.boostK;
  }

  /** [特效 8] 距离上一次放能过了几秒（尾灯「点亮」那一下按它衰减）。 */
  get sinceBoost(): number {
    return this.clock - this.boostAt;
  }

  /** 粒子受光：太阳和天光（照 MeshStandardMaterial 的漫反射算法粗估）。 */
  private updateLight(): void {
    if (!this.sun || !this.hemi) {
      let root: THREE.Object3D = this.group;
      while (root.parent) root = root.parent;
      root.traverse((o) => {
        if (!this.sun && (o as THREE.DirectionalLight).isDirectionalLight) this.sun = o as THREE.DirectionalLight;
        if (!this.hemi && (o as THREE.HemisphereLight).isHemisphereLight) this.hemi = o as THREE.HemisphereLight;
      });
    }
    // [⑤] 天光和太阳分开给（太阳只照团的亮面，逆光散射也用它）；系数照 MeshStandardMaterial 漫反射的 1/π 粗估。
    const A = this.pMat.uniforms.uAmb.value as THREE.Color;
    const S = this.pMat.uniforms.uSun.value as THREE.Color;
    A.setRGB(0, 0, 0);
    S.setRGB(0, 0, 0);
    if (this.sun) {
      S.copy(this.sun.color).multiplyScalar((this.sun.intensity * 0.62) / Math.PI);
      (this.pMat.uniforms.uSunDir.value as THREE.Vector3).subVectors(this.sun.position, this.sun.target.position).normalize();
    }
    if (this.hemi) {
      const h = this.hemi;
      A.setRGB(h.color.r * 0.7 + h.groundColor.r * 0.3, h.color.g * 0.7 + h.groundColor.g * 0.3, h.color.b * 0.7 + h.groundColor.b * 0.3).multiplyScalar(h.intensity / Math.PI);
    }
    if (!this.sun && !this.hemi) A.setRGB(1, 1, 1);
  }

  update(world: World, track: TrackSpline, camera: THREE.PerspectiveCamera, player: CarState, dt: number, _speedFeel: number): void {
    this.clock += dt;
    this.player = player;
    this.updateLight();
    const cars = world.cars;
    const live = world.race.phase !== 'formation' && world.race.phase !== 'lights' && world.race.phase !== 'idle';
    const snowStage = world.trackDef.environment.theme === 'snow';

    /* ── [视] landings: off the ground for more than 0.15 s, then down ── */
    for (const car of cars) {
      const id = car.id & 63;
      const off = car.chassis.airborne || (car.wheels[0] && !car.wheels[0].contact && !car.wheels[1].contact && !car.wheels[2].contact && !car.wheels[3].contact);
      if (off) {
        this.airT[id] += dt;
        this.airVy[id] = car.velocity.y;
      } else {
        if (this.airT[id] > 0.15 && live && (car.isPlayer || car.position.distanceToSquared(camera.position) < 70 * 70)) {
          const sink = Math.max(0, -this.airVy[id]);
          this.landing(car, sink / 7 + (this.airT[id] - 0.15) * 0.4, world);
        }
        this.airT[id] = 0;
      }
    }

    /* ── [视] a boost strip going off (self-detected; Game may call boostBurst instead) ── */
    {
      const eng = player.engine as { boostStore?: number; exitBoost?: number };
      const store = eng.boostStore ?? 0;
      const push = eng.exitBoost ?? 0;
      const onStrip = live && track.boostZones.length > 0 && (track.boostAt(player.track.s) || track.boostAt(player.track.s - 12));
      if (!onStrip) this.prevStore = store;
      else if ((this.prevStore > 0.3 && this.prevStore - store > 0.12) || (push > 0.05 && this.prevPush <= 0.05)) {
        this.boostBurst(player, Math.max(this.prevStore, push * 2));
        this.prevStore = 0;
      }
      this.prevPush = push;
      if (this.boostSustain > 0) {
        this.boostSustain -= dt;
        if (push > 0.05) this.boostSustain = Math.max(this.boostSustain, 0.15);
        this.boostK = Math.max(this.boostK, 0.75);
      } else this.boostK = Math.max(0, this.boostK - dt * 1.6);
      if (!live) this.boostK = 0;
    }

    /* ── what the tyres are doing ── */
    const Q = QUALITY[visQuality()];
    for (const car of cars) {
      const near = car.isPlayer || car.position.distanceToSquared(camera.position) < 70 * 70;
      const radius = this.radiusOf(car.specId);
      const v = car.speedAbs;
      const vn = Math.max(1, v);
      // [⑤] 车身横滑：后轴处的横向速度（车速 + 横摆角速度 × 后轴到重心的距离），甩尾时侧向喷尘用。
      const yaw = yawOfQ(car.quaternion);
      const fx = Math.sin(yaw);
      const fz = Math.cos(yaw);
      const rx = fz;
      const rz = -fx;
      const wy = car.angularVelocity ? car.angularVelocity.y : 0;
      const rb = -specOf(car.specId).wheelbase * 0.5;
      const vrx = car.velocity.x + wy * (rb * fz);
      const vrz = car.velocity.z - wy * (rb * fx);
      const latR = vrx * rx + vrz * rz;
      let rearSlide = 0;
      let rearN = 0;
      let rearGy = 0;
      let rearX = 0;
      let rearZ = 0;
      let rearGround: Ground = 'none';
      let rearSlip = false;
      const scale = this.quality * (car.isPlayer ? 1 : 0.5);
      const room = this.room();
      for (let i = 0; i < 4; i++) {
        const w = car.wheels[i];
        const key = car.id * 4 + i;
        const ground = groundOf(w.surface);
        const rear = i >= 2;
        const slipping = w.contact && v > 4 && (w.slip > 1.12 || w.locked || (rear && car.engine.handbrake));
        const slide = Math.max(0, w.slip - 1);

        /* 胎痕：柏油上只在打滑时有黑胶；砂石、草、雪上一直有压痕（打滑时更深更宽）。前轮只在打滑时画（不打滑时和后轮的重合）。 */
        const prev = this.lastSkid.get(key);
        const kind = ground === 'tarmac' ? 0 : ground === 'snow' ? 2 : ground === 'dirt' || ground === 'grass' ? 1 : -1;
        const lay = near && live && w.contact && v > 1.5 && kind >= 0 && (kind === 0 ? slipping : rear || slipping);
        if (lay) {
          const lx = car.velocity.z / vn;
          const lz = -car.velocity.x / vn;
          const half = 0.1 + (slipping ? 0.04 : 0);
          const cur = { x: w.worldPos.x, y: w.worldPos.y - radius, z: w.worldPos.z, lx: lx * half, lz: lz * half, on: true, along: 0, kind };
          if (prev && prev.on && prev.kind === kind) {
            const d2 = (cur.x - prev.x) ** 2 + (cur.z - prev.z) ** 2;
            if (d2 > 0.2 && d2 < 100) {
              cur.along = prev.along + Math.sqrt(d2);
              const str =
                kind === 0 ? Math.min(0.75, 0.35 + slide * 0.8) : kind === 2 ? Math.min(0.95, 0.55 + slide * 0.6) : Math.min(0.85, (ground === 'grass' ? 0.3 : 0.42) + slide * 0.6);
              this.skid(prev, cur, kind, str);
              this.lastSkid.set(key, cur);
            } else if (d2 >= 100) this.lastSkid.set(key, cur);
          } else this.lastSkid.set(key, cur);
        } else if (prev) prev.on = false;

        if (!near || !w.contact || !live || ground === 'none') continue;
        const gy = w.worldPos.y - radius;
        if (rear) {
          rearSlide += slide;
          rearN++;
          rearGy += gy;
          rearX += w.worldPos.x;
          rearZ += w.worldPos.z;
          if (rearGround === 'none' || ground !== 'tarmac') rearGround = ground;
          if (slipping) rearSlip = true;
        }

        /* 轮边扬尘 / 雪雾 / 胎烟：贴着轮子的一小团，长得快、散得也快（大团在下面按整车发）。 */
        let rate = 0;
        if (ground === 'tarmac') {
          if (slipping) rate = Math.min(14, 5 + slide * 18) * (rear ? 1 : 0.45);
        } else if (v > 4) {
          const base = ground === 'ice' ? 0.1 : ground === 'grass' ? 0.1 : ground === 'snow' ? 0.32 : 0.3;
          rate = Math.min(14, v * base * (rear ? 1 : 0.3) * (1 + Math.min(2, slide * 2.5)));
        }
        if (rate > 0) {
          this.emitAcc[key] += rate * dt * scale * room;
          const snowy = ground === 'snow' || ground === 'ice' || (snowStage && ground !== 'tarmac');
          while (this.emitAcc[key] >= 1) {
            this.emitAcc[key] -= 1;
            const tint = ground === 'tarmac' ? DUST.smoke : snowy ? (ground === 'ice' ? DUST.ice : Math.random() < 0.3 ? DUST.snowShade : DUST.snow) : ground === 'grass' ? DUST.grass : Math.random() < 0.35 ? DUST.dirtDark : DUST.dirt;
            const big = (snowy ? 1.3 : 1.1) + Math.min(1.2, v * 0.025) + slide * 0.8;
            this.emit(
              Math.random() < 0.5 ? CLOUD_A : CLOUD_B,
              w.worldPos.x + (Math.random() - 0.5) * 0.4,
              gy + 0.15,
              w.worldPos.z + (Math.random() - 0.5) * 0.4,
              car.velocity.x * 0.25 + (Math.random() - 0.5) * 1.6,
              0.25 + Math.random() * 0.5,
              car.velocity.z * 0.25 + (Math.random() - 0.5) * 1.6,
              0.6,
              big * (1.7 + Math.random() * 1.0),
              1.3 + Math.random() * 0.8,
              tint,
              ground === 'tarmac' ? 0.5 : snowy ? 0.62 : 0.55,
              MODE_PUFF,
              0.1,
              (Math.random() - 0.5) * 0.6,
              -0.1,
              1.6,
              gy,
              0.3,
            );
          }
        }

        /* 碎石 / 雪块飞溅：从后轮往后上方甩出，打滑和猛加速时多；甩尾时往外侧甩。 */
        if (ground === 'dirt' || ground === 'snow' || (ground === 'grass' && slipping)) {
          const thr = Math.max(0, car.engine.throttle ?? 0);
          const snowK = ground === 'snow' ? 1 + Math.min(2, slide * 3) : 1;
          const kick = rear ? Math.min(40, (v > 3 ? v * 0.35 : 0) * (0.4 + slide * 2.5 + thr * 0.6)) * snowK : slipping ? v * 0.15 : 0;
          this.stoneAcc[key] += kick * dt * scale;
          while (this.stoneAcc[key] >= 1) {
            this.stoneAcc[key] -= 1;
            const side = (Math.random() - 0.5) * 3.2;
            const back = 2 + Math.random() * 4;
            const out = latR * (0.25 + Math.random() * 0.35);
            const snow = ground === 'snow';
            this.emit(
              snow ? SPRITE.snowChunk : SPRITE.stone,
              w.worldPos.x,
              gy + 0.12,
              w.worldPos.z,
              car.velocity.x * 0.55 - (car.velocity.x / vn) * back + (side * car.velocity.z) / vn + rx * out,
              1.6 + Math.random() * 3.2,
              car.velocity.z * 0.55 - (car.velocity.z / vn) * back - (side * car.velocity.x) / vn + rz * out,
              0.05,
              snow ? 0.08 + Math.random() * (0.08 + Math.min(0.14, slide * 0.15)) : 0.04 + Math.random() * 0.06,
              0.5 + Math.random() * 0.35,
              snow ? (Math.random() < 0.3 ? DUST.snowShade : STONE.snow) : Math.random() < 0.6 ? STONE.dirt : 0x8a7a6a,
              1,
              MODE_SOLID,
              0.05,
              (Math.random() - 0.5) * 16,
              16,
              0.3,
            );
          }
        }
      }

      /* [⑤] 整车的大团尘雾：车后拖着的一大团（随车速和打滑长）、甩尾时侧向喷出的一大团、停留很久的薄尘纱。
         少量大粒子（填充率友好）：每团几米到十几米，几秒才散。 */
      if (rearN === 0 || !near || !live || v < 3) continue;
      const ground = rearGround;
      if (ground === 'none') continue;
      const gy = rearGy / rearN;
      const tarmac = ground === 'tarmac';
      if (tarmac && !rearSlip) continue;
      const snowy = ground === 'snow' || ground === 'ice' || (snowStage && !tarmac);
      const grass = ground === 'grass';
      const slideK = Math.min(1, Math.max(Math.max(0, Math.abs(latR) - 1.5) / 7, (rearSlide / rearN) * 1.2));
      const speedK = Math.min(1.3, (v - 3) / 25);
      const amt = ground === 'ice' ? 0.45 : grass ? 0.35 : tarmac ? 0.8 : 1;
      const k3 = (car.id & 63) * 3;
      // 发射点从后轮的实际位置算（不写死车尾，车身包改车长也不用动）：后轴中点再往后 0.4 m。
      const rax = rearX / rearN;
      const raz = rearZ / rearN;
      const cbx = rax - fx * 0.4;
      const cbz = raz - fz * 0.4;
      const sgn = Math.sign(latR) || 1;
      const tintOf = (): number =>
        tarmac ? DUST.smoke : snowy ? (ground === 'ice' ? DUST.ice : Math.random() < 0.35 ? DUST.snowShade : DUST.snow) : grass ? DUST.grass : Math.random() < 0.4 ? DUST.dirtDark : DUST.dirt;
      const sc = scale * room * Q.big * amt;
      // 1) 车后的大团。
      this.carAcc[k3] += (tarmac ? 4 * slideK : 3.2 * speedK * (1 + 1.5 * slideK)) * dt * sc;
      while (this.carAcc[k3] >= 1) {
        this.carAcc[k3] -= 1;
        const off = (Math.random() - 0.5) * 1.4;
        const sz = (snowy ? 7.5 : 6) * (0.85 + Math.random() * 0.4) * (1 + 0.45 * slideK) * (Q.big < 0.6 ? 1.2 : 1);
        this.emit(
          Math.random() < 0.5 ? CLOUD_A : CLOUD_B,
          cbx + rx * off,
          gy + 0.2,
          cbz + rz * off,
          car.velocity.x * 0.18 + (Math.random() - 0.5) * 1.4 + rx * latR * 0.2,
          0.35 + Math.random() * 0.4,
          car.velocity.z * 0.18 + (Math.random() - 0.5) * 1.4 + rz * latR * 0.2,
          1.2,
          sz,
          (snowy ? 3.0 : 3.4) + Math.random() * 1.4,
          tintOf(),
          snowy ? 0.36 : 0.36,
          MODE_PUFF,
          0.1,
          (Math.random() - 0.5) * 0.25,
          -0.04,
          0.9,
          gy,
          0.3,
        );
      }
      // 2) 甩尾：外侧后轮往外甩出一大团。
      if (slideK > 0.05 && !tarmac) {
        this.carAcc[k3 + 1] += 12 * slideK * Math.min(1, speedK + 0.2) * dt * sc;
        while (this.carAcc[k3 + 1] >= 1) {
          this.carAcc[k3 + 1] -= 1;
          const ox = rax + rx * sgn * 0.9;
          const oz = raz + rz * sgn * 0.9;
          const push = 2.5 + Math.abs(latR) * 0.45 + Math.random() * 1.5;
          const sz = (snowy ? 8 : 6.5) * (0.8 + Math.random() * 0.45) * (0.7 + 0.5 * slideK);
          this.emit(
            Math.random() < 0.5 ? CLOUD_A : CLOUD_B,
            ox,
            gy + 0.2,
            oz,
            car.velocity.x * 0.25 + rx * sgn * push - fx * 1.5 + (Math.random() - 0.5) * 1.2,
            0.6 + Math.random() * 0.8,
            car.velocity.z * 0.25 + rz * sgn * push - fz * 1.5 + (Math.random() - 0.5) * 1.2,
            0.9,
            sz,
            (snowy ? 2.6 : 2.8) + Math.random() * 1.0,
            tintOf(),
            snowy ? 0.44 : 0.42,
            MODE_PUFF,
            0.08,
            (Math.random() - 0.5) * 0.4,
            -0.04,
            1.3,
            gy,
            0.3,
          );
        }
      }
      // 3) 停留很久的薄尘纱（高、中档）：大而淡，慢慢飘，把车后的远处画面吃成一层纱。
      if (Q.haze && !tarmac) {
        this.carAcc[k3 + 2] += 0.9 * speedK * (1 + slideK) * dt * sc;
        while (this.carAcc[k3 + 2] >= 1) {
          this.carAcc[k3 + 2] -= 1;
          const off = (Math.random() - 0.5) * 3;
          this.emit(
            CLOUD_HAZE,
            cbx + rx * off - fx * 1.5,
            gy + 0.4,
            cbz + rz * off - fz * 1.5,
            car.velocity.x * 0.08 + WIND.x,
            0.18,
            car.velocity.z * 0.08 + WIND.z,
            4,
            (snowy ? 13 : 11) + Math.random() * 4,
            6 + Math.random() * 2.5,
            snowy ? DUST.snow : grass ? DUST.grass : DUST.haze,
            snowy ? 0.16 : 0.15,
            MODE_PUFF,
            0.18,
            (Math.random() - 0.5) * 0.1,
            -0.02,
            0.5,
            gy,
            0.26,
          );
        }
      }
    }

    /* ── air lines behind fast cars that the player could tuck in behind (很淡) ── */
    for (let i = 0; i < this.tows.length; i++) {
      const m = this.tows[i];
      const car = cars[i];
      if (!car || car.isPlayer || car.speedAbs < 22 || !live) {
        m.visible = false;
        continue;
      }
      const d = car.position.distanceTo(player.position);
      const behind = player.track.progress < car.track.progress;
      m.visible = behind && d < 75;
      if (!m.visible) continue;
      m.position.copy(car.position);
      m.quaternion.copy(car.quaternion);
      m.translateZ(-2.0);
      m.scale.set(1, 1, Math.min(34, car.speedAbs * 0.55));
    }

    /* ── particles ── */
    // [⑤] 车内视角（镜头在车身里）：近处的烟淡得更早，免得糊满风挡。
    this.syncDepth();
    const cockpit = camera.position.distanceToSquared(player.position) < 2.2 * 2.2;
    const nearU = this.pMat.uniforms.uNear.value as THREE.Vector2;
    const kN = 1 - Math.exp(-dt * 6);
    nearU.x += ((cockpit ? 3.5 : 1.0) - nearU.x) * kN;
    nearU.y += ((cockpit ? 10 : 3.2) - nearU.y) * kN;
    const wdx = WIND.x * dt;
    const wdz = WIND.z * dt;
    for (let k = this.parts.length - 1; k >= 0; k--) {
      const p = this.parts[k];
      p.age += dt;
      if (p.age >= p.life) {
        // 交换删除（顺序下面会重排）。
        const last = this.parts.pop() as Particle;
        if (k < this.parts.length) this.parts[k] = last;
        continue;
      }
      p.vy -= p.grav * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      const damp = Math.exp(-p.drag * dt);
      p.vx *= damp;
      p.vz *= damp;
      if (p.grav <= 0) {
        p.vy *= Math.exp(-1.2 * dt);
        if (p.mode === MODE_PUFF) {
          p.x += wdx;
          p.z += wdz;
        }
      }
      p.rot += p.spin * dt;
    }
    // 由远到近画（透明的大团叠起来才对）。
    const me = camera.matrixWorldInverse.elements;
    for (const p of this.parts) p.d = -(me[2] * p.x + me[6] * p.y + me[10] * p.z + me[14]);
    this.parts.sort(byDepth);
    let n = 0;
    const P = this.iPos.array as Float32Array;
    const D = this.iData.array as Float32Array;
    const T = this.iTint.array as Float32Array;
    const E = this.iExtra.array as Float32Array;
    // [特效 8] 车尾后方 7 m 内的烟尘量（团大小 × 不透明度之和）。
    const tx = player.position.x - Math.sin(yawOfQ(player.quaternion)) * 3.5;
    const tz = player.position.z - Math.cos(yawOfQ(player.quaternion)) * 3.5;
    let dust = 0;
    for (const p of this.parts) {
      const f = p.age / p.life;
      let s: number;
      let a: number;
      if (p.mode === MODE_PUFF) {
        // 很快冒出来，然后慢慢长大、慢慢淡掉。
        s = p.size0 + (p.size1 - p.size0) * (1 - (1 - f) ** 2.2);
        a = p.alpha * Math.min(1, f / Math.max(0.01, p.peak)) * (1 - f) ** 1.3;
      } else if (p.mode === MODE_SOLID) {
        s = p.size1;
        a = p.alpha * Math.min(1, (1 - f) / 0.2);
      } else {
        s = f < p.peak ? p.size0 + (p.size1 - p.size0) * (f / p.peak) : p.size1 * (1 - ((f - p.peak) / (1 - p.peak)) * 0.6);
        a = p.alpha * (1 - f * f);
      }
      P[n * 3] = p.x;
      P[n * 3 + 1] = p.y + s * p.lift;
      P[n * 3 + 2] = p.z;
      D[n * 3] = s;
      D[n * 3 + 1] = p.rot;
      D[n * 3 + 2] = p.cell;
      T[n * 3] = p.r;
      T[n * 3 + 1] = p.g;
      T[n * 3 + 2] = p.b;
      if (p.mode === MODE_PUFF && (p.x - tx) ** 2 + (p.z - tz) ** 2 < 49) dust += a * s;
      E[n * 4] = a;
      E[n * 4 + 1] = p.mode;
      E[n * 4 + 2] = p.gy;
      E[n * 4 + 3] = 0;
      n++;
    }
    this.pGeo.instanceCount = n;
    this.dustNear += (Math.min(1.2, dust / 40) - this.dustNear) * Math.min(1, dt * 3);
    this.iPos.needsUpdate = true;
    this.iData.needsUpdate = true;
    this.iTint.needsUpdate = true;
    this.iExtra.needsUpdate = true;
    if (this.shake > 0) this.shake = Math.max(0, this.shake - dt * 2.4);
  }

  /** 调试 / 报告用：当前粒子数和胎痕段数。 */
  get stats(): { particles: number; skids: number; maxParticles: number; maxSkids: number } {
    return { particles: this.parts.length, skids: this.skidCount, maxParticles: this.maxP, maxSkids: this.maxSkid };
  }

  private skid(
    a: { x: number; y: number; z: number; lx: number; lz: number; along: number },
    b: { x: number; y: number; z: number; lx: number; lz: number; along: number },
    kind: number,
    str: number,
  ): void {
    const o = this.skidHead * 18;
    const P = this.skidPos;
    const M = this.skidM;
    const L = this.skidL;
    const n = this.skidTotal;
    const put = (k: number, p: typeof a, sgn: number): void => {
      P[o + k * 3] = p.x + p.lx * sgn;
      P[o + k * 3 + 1] = p.y + 0.02;
      P[o + k * 3 + 2] = p.z + p.lz * sgn;
      const m = (this.skidHead * 6 + k) * 4;
      M[m] = n;
      M[m + 1] = kind;
      M[m + 2] = str;
      M[m + 3] = sgn;
      L[this.skidHead * 6 + k] = p.along;
    };
    put(0, a, -1);
    put(1, a, 1);
    put(2, b, 1);
    put(3, a, -1);
    put(4, b, 1);
    put(5, b, -1);
    // Upload only the segment just written, not the whole buffer.
    const pos = this.skidGeo.getAttribute('position') as THREE.BufferAttribute;
    pos.addUpdateRange(o, 18);
    pos.needsUpdate = true;
    const am = this.skidGeo.getAttribute('aM') as THREE.BufferAttribute;
    am.addUpdateRange(this.skidHead * 24, 24);
    am.needsUpdate = true;
    const al = this.skidGeo.getAttribute('aL') as THREE.BufferAttribute;
    al.addUpdateRange(this.skidHead * 6, 6);
    al.needsUpdate = true;
    this.skidHead = (this.skidHead + 1) % this.maxSkid;
    this.skidCount = Math.min(this.maxSkid, this.skidCount + 1);
    this.skidTotal++;
    this.skidMat.uniforms.uHead.value = this.skidTotal;
    this.skidGeo.setDrawRange(0, this.skidCount * 6);
  }

  dispose(): void {
    this.pGeo.dispose();
    this.pMat.dispose();
    this.atlas.dispose();
    this.skidGeo.dispose();
    this.skidMat.dispose();
    this.towGeo.dispose();
    this.towMat.dispose();
  }
}

const _col = new THREE.Color();
const byDepth = (a: Particle, b: Particle): number => b.d - a.d;
const _q = new THREE.Quaternion();
const yawOfQ = (q: { w: number; x: number; y: number; z: number }): number => Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x));
const _a = new THREE.Vector3();
