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
  return cv;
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
}

const QUALITY = {
  high: { particles: 900, skid: 20000 },
  mid: { particles: 560, skid: 10000 },
  low: { particles: 260, skid: 4000 },
} as const;
const MAX_P = QUALITY.high.particles;
const MAX_SKID = QUALITY.high.skid;

/** 胎痕的颜色（乘到路面上）：0 柏油上的黑胶，1 砂石 / 泥 / 草上的深色压痕，2 雪上的蓝色沟。sRGB。 */
const SKID_TINT = [new THREE.Color(0x2a2a2c), new THREE.Color(0x7a5644), new THREE.Color(0x9aaed0)];

/** 秋林扬尘偏棕黄，雪雾冷白，柏油上的胎烟灰白，草上带点绿。 */
const DUST = { dirt: 0xd2ae7c, dirtDark: 0xb08860, snow: 0xf4f8fc, ice: 0xe8f0fa, smoke: 0xdcd8d4, grass: 0xb8b47a };
const STONE = { dirt: 0x5a4333, snow: 0xf4f8ff };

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
  private boostFlameAcc = 0;
  private player: CarState | null = null;
  /** Where the player's exhaust is, in the car's own frame (learnt from the flames Game asks for). */
  private readonly exhaustLocal = new THREE.Vector3(0, 0.32, -2.1);
  private readonly trailMat: THREE.MeshBasicMaterial;
  private trail: THREE.Mesh | null = null;
  /** 场景里的太阳和天光（粒子按它们受光）；第一次 update 时从场景里找。 */
  private sun: THREE.DirectionalLight | null = null;
  private hemi: THREE.HemisphereLight | null = null;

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
    this.iExtra = new THREE.InstancedBufferAttribute(new Float32Array(MAX_P * 2), 2);
    for (const a of [this.iPos, this.iData, this.iTint, this.iExtra]) a.setUsage(THREE.DynamicDrawUsage);
    this.pGeo.setAttribute('iPos', this.iPos);
    this.pGeo.setAttribute('iData', this.iData);
    this.pGeo.setAttribute('iTint', this.iTint);
    this.pGeo.setAttribute('iExtra', this.iExtra);
    this.pGeo.instanceCount = 0;
    // 预乘 alpha 混合：同一次绘制里既有普通的烟（挡住后面）也有叠加的发光（只加亮）。
    this.pMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      fog: true,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { map: { value: null }, uLight: { value: new THREE.Color(1, 1, 1) }, uSunDir: { value: new THREE.Vector3(0, 1, 0) } }]),
      vertexShader: /* glsl */ `
        attribute vec3 iPos; attribute vec3 iData; attribute vec3 iTint; attribute vec2 iExtra;
        uniform vec3 uLight; uniform vec3 uSunDir;
        varying vec2 vUv; varying vec3 vTint; varying float vA; varying float vGlow; varying float vFogDepth;
        void main(){
          vec4 mv = viewMatrix * vec4(iPos, 1.0);
          float depth = max(0.05, -mv.z);
          float size = iData.x;
          float fade = 1.0;
          float mode = iExtra.y;
          if (mode < 0.5) {
            // 烟和尘：不会大过屏幕的一定比例，靠近镜头前就淡掉；画面下方（仪表处）更早淡掉。
            size = min(size, depth * 0.38);
            vec4 c0 = projectionMatrix * mv;
            float ndcY = c0.y / max(c0.w, 0.05);
            float low = smoothstep(-0.2, -0.6, ndcY);
            fade = smoothstep(1.8, 4.5, depth) * (1.0 - low * 0.7 * (1.0 - smoothstep(5.5, 10.0, depth)));
          }
          float cs = cos(iData.y); float sn = sin(iData.y);
          vec2 p = vec2(position.x * cs - position.y * sn, position.x * sn + position.y * cs) * size;
          mv.xy += p;
          gl_Position = projectionMatrix * mv;
          float cx = mod(iData.z, ${CELLS}.0); float cy = floor(iData.z / ${CELLS}.0);
          vUv = (vec2(cx, ${CELLS - 1}.0 - cy) + uv) / ${CELLS}.0;
          // 受光：烟团朝太阳的一边亮一点（按顶点在团里的位置粗略估计）。
          vec3 lit = uLight;
          if (mode < 1.5) {
            vec3 sunV = normalize((viewMatrix * vec4(uSunDir, 0.0)).xyz);
            float side = 0.85 + 0.25 * dot(normalize(vec3(position.xy, 0.6)), sunV);
            lit *= side;
          } else lit = vec3(1.0);
          vTint = iTint * lit;
          vA = iExtra.x * fade;
          vGlow = mode > 1.5 ? 1.0 : 0.0;
          vFogDepth = -mv.z;
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D map; varying vec2 vUv; varying vec3 vTint; varying float vA; varying float vGlow; varying float vFogDepth;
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
          if (a < 0.003) discard;
          vec3 c = t.rgb * vTint;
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
    // [视] Cyan air lines streaming off the player's car while a boost strip pushes it.
    this.trailMat = new THREE.MeshBasicMaterial({ color: 0x7ff3ff, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false });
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
    if (!this.trail) {
      this.trail = new THREE.Mesh(this.towGeo, this.trailMat);
      this.trail.frustumCulled = false;
      this.trail.renderOrder = 4;
      this.trail.visible = false;
      this.group.add(this.trail);
    }
    this.trail.visible = false;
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
  ): void {
    if (this.parts.length >= this.maxP) this.parts.shift();
    const c = _col.setHex(tint);
    this.parts.push({ x, y, z, vx, vy, vz, age: 0, life, size0, size1, rot: Math.random() * Math.PI * 2, spin, cell, r: c.r, g: c.g, b: c.b, peak, grav, alpha, mode, drag });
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
    const k = this.boostK;
    if (k > 0.05) {
      // Under a boost strip: a long jet, two tongues of flame, the second trailing.
      this.emit(SPRITE.flame, p.x, p.y, p.z, vx, 0.15, vz, 0.5, 1.25 + 0.6 * k, 0.2, 0xffffff, 1, MODE_GLOW, 0.45);
      this.emit(SPRITE.flame, p.x - vx * 0.03, p.y + 0.02, p.z - vz * 0.03, vx * 0.8, 0.2, vz * 0.8, 0.4, 0.9 + 0.4 * k, 0.24, 0xbff6ff, 0.9, MODE_GLOW, 0.5);
      return;
    }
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
    const cell = snowy ? SPRITE.snow : tarmac >= 3 ? SPRITE.smokeA : SPRITE.dust;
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
        2.2 + 2.0 * s + Math.random() * 0.8,
        1.4 + 0.8 * s + Math.random() * 0.4,
        tint,
        snowy ? 0.5 : 0.42,
        MODE_PUFF,
        0.18,
        (Math.random() - 0.5) * 0.8,
        -0.15,
        1.6,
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
    for (let i = 0; i < 3; i++) this.exhaustJet(car, 0.03 * i);
  }

  private exhaustJet(car: CarState, back: number): void {
    _a.copy(this.exhaustLocal).applyQuaternion(car.quaternion).add(car.position);
    _a.addScaledVector(car.velocity, -back);
    this.flame(_a, car.velocity.x * 0.9, car.velocity.z * 0.9);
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
    const L = this.pMat.uniforms.uLight.value as THREE.Color;
    L.setRGB(0, 0, 0);
    if (this.sun) {
      L.r += this.sun.color.r * this.sun.intensity * 0.55;
      L.g += this.sun.color.g * this.sun.intensity * 0.55;
      L.b += this.sun.color.b * this.sun.intensity * 0.55;
      (this.pMat.uniforms.uSunDir.value as THREE.Vector3).subVectors(this.sun.position, this.sun.target.position).normalize();
    }
    if (this.hemi) {
      const h = this.hemi;
      L.r += (h.color.r * 0.7 + h.groundColor.r * 0.3) * h.intensity;
      L.g += (h.color.g * 0.7 + h.groundColor.g * 0.3) * h.intensity;
      L.b += (h.color.b * 0.7 + h.groundColor.b * 0.3) * h.intensity;
    }
    if (!this.sun && !this.hemi) L.setRGB(Math.PI, Math.PI, Math.PI);
    L.multiplyScalar(1 / Math.PI);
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
      if (this.boostK > 0.3 && live) {
        this.boostFlameAcc += dt;
        if (this.boostFlameAcc > 0.05) {
          this.boostFlameAcc = 0;
          this.exhaustJet(player, 0);
        }
      }
      const tr = this.trail;
      if (tr) {
        const on = this.boostK > 0.03 && live && player.speedAbs > 5;
        tr.visible = on;
        if (on) {
          tr.position.copy(player.position);
          tr.quaternion.copy(player.quaternion);
          tr.translateZ(-1.6);
          const jig = 0.8 + 0.4 * ((Math.floor(this.clock * 12) * 7) % 5) / 4;
          tr.scale.set(1.15, 1, Math.min(5.5, player.speedAbs * 0.15) * jig * (0.5 + 0.5 * this.boostK));
          this.trailMat.opacity = 0.85 * Math.min(1, this.boostK * 1.5);
        }
      }
    }

    /* ── what the tyres are doing ── */
    for (const car of cars) {
      const near = car.isPlayer || car.position.distanceToSquared(camera.position) < 70 * 70;
      const radius = this.radiusOf(car.specId);
      const v = car.speedAbs;
      const vn = Math.max(1, v);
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
        const scale = this.quality * (car.isPlayer ? 1 : 0.5);
        const gy = w.worldPos.y - radius;

        /* 扬尘 / 雪雾 / 胎烟：一团团柔和的大烟，慢慢升起、变大、淡掉。 */
        let rate = 0;
        if (ground === 'tarmac') {
          if (slipping) rate = Math.min(14, 5 + slide * 18) * (rear ? 1 : 0.45);
        } else if (v > 4) {
          const base = ground === 'ice' ? 0.12 : ground === 'grass' ? 0.12 : ground === 'snow' ? 0.3 : 0.26;
          rate = Math.min(16, v * base * (rear ? 1 : 0.35) * (1 + Math.min(1.5, slide * 2)));
        }
        if (rate > 0) {
          this.emitAcc[key] += rate * dt * scale;
          const snowy = ground === 'snow' || ground === 'ice' || (snowStage && ground !== 'tarmac');
          const tint = ground === 'tarmac' ? DUST.smoke : snowy ? (ground === 'ice' ? DUST.ice : DUST.snow) : ground === 'grass' ? DUST.grass : Math.random() < 0.3 ? DUST.dirtDark : DUST.dirt;
          const cell = ground === 'tarmac' ? (Math.random() < 0.5 ? SPRITE.smokeA : SPRITE.smokeB) : snowy ? SPRITE.snow : SPRITE.dust;
          while (this.emitAcc[key] >= 1) {
            this.emitAcc[key] -= 1;
            const big = (snowy ? 1.5 : 1.25) + Math.min(1.4, v * 0.03) + slide * 0.8;
            this.emit(
              cell,
              w.worldPos.x + (Math.random() - 0.5) * 0.4,
              gy + 0.3 + Math.random() * 0.15,
              w.worldPos.z + (Math.random() - 0.5) * 0.4,
              car.velocity.x * 0.22 + (Math.random() - 0.5) * 1.6,
              0.25 + Math.random() * 0.5,
              car.velocity.z * 0.22 + (Math.random() - 0.5) * 1.6,
              0.5,
              big * (1.6 + Math.random() * 0.9),
              (snowy ? 1.7 : 1.5) + Math.random() * 1.1,
              tint,
              ground === 'tarmac' ? 0.45 : snowy ? 0.6 : 0.55,
              MODE_PUFF,
              0.12,
              (Math.random() - 0.5) * 0.6,
              -0.12,
              1.4,
            );
          }
        }

        /* 碎石 / 雪块飞溅：从后轮往后上方甩出，打滑和猛加速时多。 */
        if (ground === 'dirt' || ground === 'snow' || (ground === 'grass' && slipping)) {
          const thr = Math.max(0, car.engine.throttle ?? 0);
          const kick = rear ? Math.min(40, (v > 3 ? v * 0.35 : 0) * (0.4 + slide * 2.5 + thr * 0.6)) : slipping ? v * 0.15 : 0;
          this.stoneAcc[key] += kick * dt * scale;
          while (this.stoneAcc[key] >= 1) {
            this.stoneAcc[key] -= 1;
            const side = (Math.random() - 0.5) * 3.2;
            const back = 2 + Math.random() * 4;
            this.emit(
              ground === 'snow' ? SPRITE.snowChunk : SPRITE.stone,
              w.worldPos.x,
              gy + 0.12,
              w.worldPos.z,
              car.velocity.x * 0.55 - (car.velocity.x / vn) * back + (side * car.velocity.z) / vn,
              1.6 + Math.random() * 3.2,
              car.velocity.z * 0.55 - (car.velocity.z / vn) * back - (side * car.velocity.x) / vn,
              0.05,
              ground === 'snow' ? 0.07 + Math.random() * 0.08 : 0.04 + Math.random() * 0.06,
              0.5 + Math.random() * 0.35,
              ground === 'snow' ? STONE.snow : Math.random() < 0.6 ? STONE.dirt : 0x8a7a6a,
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
    let n = 0;
    const P = this.iPos.array as Float32Array;
    const D = this.iData.array as Float32Array;
    const T = this.iTint.array as Float32Array;
    const E = this.iExtra.array as Float32Array;
    for (let k = this.parts.length - 1; k >= 0; k--) {
      const p = this.parts[k];
      p.age += dt;
      if (p.age >= p.life) {
        this.parts.splice(k, 1);
        continue;
      }
      p.vy -= p.grav * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      const damp = Math.exp(-p.drag * dt);
      p.vx *= damp;
      p.vz *= damp;
      if (p.grav <= 0) p.vy *= Math.exp(-1.2 * dt);
      p.rot += p.spin * dt;
    }
    for (const p of this.parts) {
      const f = p.age / p.life;
      let s: number;
      let a: number;
      if (p.mode === MODE_PUFF) {
        // 很快冒出来，然后慢慢长大、淡掉。
        s = p.size0 + (p.size1 - p.size0) * (1 - (1 - f) * (1 - f));
        a = p.alpha * Math.min(1, f / Math.max(0.01, p.peak)) * (1 - f) ** 1.4;
      } else if (p.mode === MODE_SOLID) {
        s = p.size1;
        a = p.alpha * Math.min(1, (1 - f) / 0.2);
      } else {
        s = f < p.peak ? p.size0 + (p.size1 - p.size0) * (f / p.peak) : p.size1 * (1 - ((f - p.peak) / (1 - p.peak)) * 0.6);
        a = p.alpha * (1 - f * f);
      }
      P[n * 3] = p.x;
      P[n * 3 + 1] = p.y;
      P[n * 3 + 2] = p.z;
      D[n * 3] = s;
      D[n * 3 + 1] = p.rot;
      D[n * 3 + 2] = p.cell;
      T[n * 3] = p.r;
      T[n * 3 + 1] = p.g;
      T[n * 3 + 2] = p.b;
      E[n * 2] = a;
      E[n * 2 + 1] = p.mode;
      n++;
    }
    this.pGeo.instanceCount = n;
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
    this.trailMat.dispose();
  }
}

const _col = new THREE.Color();
const _q = new THREE.Quaternion();
const yawOfQ = (q: { w: number; x: number; y: number; z: number }): number => Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x));
const _a = new THREE.Vector3();
