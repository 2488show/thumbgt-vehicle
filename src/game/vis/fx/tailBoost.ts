/**
 * [特效 8] 加速效果：全部从两个尾灯出发（用户：「让后车灯亮一下，亮了以后在后车灯那边加一个雾化效果，就像火焰一样，
 * 但大家都能看出来那是一个车灯。有雾的时候会发出那种光，加速的时候会变得像尾焰一样。」）。
 *
 * 三段：
 *  a. 点亮：放能那一下尾灯本体冲到平时的 TAIL_FX.flare 倍（HDR，泛光抓得到），然后回落到保持值；灯的回旋镖形状是
 *     灯本身的几何画的，所以一直看得清。
 *  b. 光雾：尾灯处一团柔和光晕 + 往后飘的一缕红色发光雾（加法、软边：读深度图，贴到路面 / 车身处淡出）。平时也有
 *     很淡的一层，强度跟着环境雾和扬尘走（秋林扬尘、雪林雪雾、木屋村雾中更明显；干净路面只剩光晕）。
 *     另外 Fx 的尘雾粒子被尾灯照到的一侧会染红（Fx.setTailLight）。
 *  c. 尾焰：加速持续时，两道红色流光像长曝光的尾灯拖影（世界空间拖尾带，每帧记录尾灯位置的环形缓冲，一次绘制），
 *     越往后越窄越淡，中心偏白热、外沿红；加速结束后不再接新的段，剩下的一截一截断开、像余烬一样淡掉。
 *     后期里尾灯后方一小块很轻的热浪扰动（Post.heat）。
 *
 * 车内视角：后视镜是实时画面，能看到拖影和光雾；画面四周加一层很淡的红光（Post.edgeTint）。
 * 绘制次数：光雾 1 次 + 拖尾 1 次（low 档只有尾灯爆亮和光晕，拖尾和热浪不做）。
 */
import * as THREE from 'three';
import type { CarState } from '../../../core/types';
import type { CarView } from '../../CarMesh';
import { getSceneDepth } from '../look/depth';
import { visQuality } from '../quality';
import { lookSnowfall, lookVillage } from '../look';

/** 调参面板里的 4 项（artTune.ts 写进来，每帧读）。 */
export const TAIL_FX = {
  /** 尾灯爆亮倍数（放能那一下，相对平时）。 */
  flare: 5,
  /** 光雾强度（倍数）。 */
  haze: 1,
  /** 尾焰长度（倍数，1 ≈ 0.3 s 的车程）。 */
  trail: 1,
  /** 热浪强度（倍数，0 = 关）。 */
  heat: 1,
};

const RING = 48;
const TRAIL_S = 0.2;
const RED = new THREE.Color(1.0, 0.09, 0.035);

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _fwd = new THREE.Vector3();

interface Sample {
  x: number;
  y: number;
  z: number;
  t: number;
  k: number;
}

export interface TailBoostInput {
  dt: number;
  car: CarState;
  view: CarView | undefined;
  /** 加速保持程度 0..1（Fx.boostLevel）。 */
  boost: number;
  /** 距上一次放能的秒数（Fx.sinceBoost）。 */
  since: number;
  /** 车尾附近的扬尘量 0..1（Fx.dustNear）。 */
  dust: number;
  cockpit: boolean;
  live: boolean;
  camera: THREE.PerspectiveCamera;
  scene: THREE.Scene;
}

export interface TailBoostOut {
  /** 给 Fx 粒子染红用：两个尾灯的世界坐标、朝后的方向、颜色 × 强度。 */
  lampA: THREE.Vector3;
  lampB: THREE.Vector3;
  back: THREE.Vector3;
  light: THREE.Color;
  /** 给后期：热浪（uv 中心、半径、幅度）、车内四周红光。 */
  heat: THREE.Vector4;
  edge: THREE.Color;
}

export class TailBoost {
  readonly group = new THREE.Group();
  readonly out: TailBoostOut = {
    lampA: new THREE.Vector3(),
    lampB: new THREE.Vector3(),
    back: new THREE.Vector3(0, 0, -1),
    light: new THREE.Color(0, 0, 0),
    heat: new THREE.Vector4(),
    edge: new THREE.Color(0, 0, 0),
  };
  /** 调试 / 报告：这一帧的各段强度。 */
  readonly stats = { mult: 1, glow: 0, haze: 0, trail: 0, samples: 0, env: 0 };

  private readonly fogMat: THREE.ShaderMaterial;
  private readonly fogMesh: THREE.Mesh;
  private readonly ribMat: THREE.ShaderMaterial;
  private readonly ribMesh: THREE.Mesh;
  private readonly ribGeo: THREE.BufferGeometry;
  private readonly ribPos: Float32Array;
  private readonly ribTan: Float32Array;
  private readonly ribInfo: Float32Array;
  private readonly ring: Sample[][] = [[], []];
  private clock = 0;
  private lastSampleT = -1;
  private wasOn = false;
  private endT = 99;
  private glowS = 0;
  private envS = 0.3;
  private depthTex: THREE.Texture | null = null;

  constructor(private readonly mainCamera: THREE.Camera) {
    this.group.name = 'fx:tailBoost';
    /* ── 光雾：每个尾灯一个朝镜头的光晕片 + 一条往后飘的雾带（沿车尾方向、绕轴朝镜头），共 4 片，一次绘制 ── */
    const corner: number[] = [];
    const lamp: number[] = [];
    const kind: number[] = [];
    const idx: number[] = [];
    let v = 0;
    for (let l = 0; l < 2; l++) {
      for (let k = 0; k < 2; k++) {
        for (const [x, y] of [
          [-1, -1],
          [1, -1],
          [1, 1],
          [-1, 1],
        ]) {
          corner.push(x, y, 0);
          lamp.push(l);
          kind.push(k);
        }
        idx.push(v, v + 1, v + 2, v, v + 2, v + 3);
        v += 4;
      }
    }
    const fg = new THREE.BufferGeometry();
    fg.setAttribute('position', new THREE.Float32BufferAttribute(corner, 3));
    fg.setAttribute('aLamp', new THREE.Float32BufferAttribute(lamp, 1));
    fg.setAttribute('aKind', new THREE.Float32BufferAttribute(kind, 1));
    fg.setIndex(idx);
    this.fogMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
      uniforms: {
        uL0: { value: new THREE.Vector3() },
        uL1: { value: new THREE.Vector3() },
        uBack: { value: new THREE.Vector3(0, 0, -1) },
        uHalo: { value: 0.5 },
        uPlume: { value: new THREE.Vector2(1, 0.4) },
        uHaloK: { value: 0 },
        uPlumeK: { value: 0 },
        uCol: { value: RED.clone() },
        uTime: { value: 0 },
        uDepth: { value: null },
        uDepthNF: { value: new THREE.Vector2(0.1, 1000) },
        uSoftOn: { value: 0 },
      },
      vertexShader: /* glsl */ `
        attribute float aLamp; attribute float aKind;
        uniform vec3 uL0, uL1, uBack; uniform float uHalo; uniform vec2 uPlume;
        varying vec2 vC; varying float vKind; varying float vT; varying vec4 vClip; varying float vZ; varying float vSeed;
        void main(){
          vec3 L = aLamp < 0.5 ? uL0 : uL1;
          vec4 mv;
          if (aKind < 0.5) {
            // 光晕：贴着灯，稍微往后一点（不盖住灯本身的形状：中心淡，见片元）。
            mv = viewMatrix * vec4(L + uBack * 0.06, 1.0);
            mv.xy += position.xy * uHalo;
            vT = 0.0;
          } else {
            // 雾带：从灯往后 uPlume.x 米，越往后越宽；绕自己的轴转向镜头。
            float t = position.y * 0.5 + 0.5;
            vec3 c = L + uBack * (t * uPlume.x - 0.04) - vec3(0.0, t * 0.12, 0.0);
            vec3 toCam = normalize(cameraPosition - c);
            vec3 side = cross(uBack, toCam);
            float sl = length(side);
            side = sl > 0.05 ? side / sl : vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
            float w = uPlume.y * (0.45 + 1.1 * t);
            mv = viewMatrix * vec4(c + side * position.x * w, 1.0);
            vT = t;
          }
          vC = position.xy;
          vKind = aKind;
          vSeed = aLamp * 7.31;
          vZ = -mv.z;
          gl_Position = projectionMatrix * mv;
          vClip = gl_Position;
        }`,
      fragmentShader: /* glsl */ `
        #include <packing>
        uniform float uHaloK, uPlumeK, uTime, uSoftOn; uniform vec3 uCol;
        uniform sampler2D uDepth; uniform vec2 uDepthNF;
        varying vec2 vC; varying float vKind; varying float vT; varying vec4 vClip; varying float vZ; varying float vSeed;
        float h2(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float vn(vec2 p){ vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(h2(i), h2(i + vec2(1.0, 0.0)), f.x), mix(h2(i + vec2(0.0, 1.0)), h2(i + vec2(1.0, 1.0)), f.x), f.y); }
        void main(){
          float a;
          vec3 col = uCol;
          if (vKind < 0.5) {
            float r2 = dot(vC, vC);
            if (r2 > 1.0) discard;
            // 柔光晕：外圈 1/(1+r²) 式衰减，中心不再额外加白（灯本身够亮）。
            a = (exp(-r2 * 4.5) * 0.55 + exp(-r2 * 14.0) * 0.45) * (1.0 - r2) * uHaloK;
          } else {
            float x = vC.x;
            float t = clamp(vT, 0.0, 1.0);
            // 流动的雾：两层值噪声往后流，横向是软的高斯，越往后越淡、越散。
            float n = vn(vec2(x * 2.2 + vSeed, t * 3.5 - uTime * 4.0)) * 0.6 + vn(vec2(x * 4.7 - vSeed, t * 7.0 - uTime * 7.5)) * 0.4;
            float across = exp(-x * x * (3.2 - 1.6 * t));
            float along = pow(max(1.0 - t, 0.0), 1.6) * smoothstep(0.0, 0.08, t);
            a = across * along * (0.45 + 0.9 * n) * uPlumeK;
            // 靠灯的地方偏亮橙（发热），往后变成纯红。
            col = mix(vec3(1.0, 0.32, 0.16), uCol, smoothstep(0.0, 0.45, t));
          }
          // 软边：贴到路面、车身处淡出（只在主相机上，深度图是主相机的）。
          if (uSoftOn > 0.5) {
            vec2 suv = vClip.xy / vClip.w * 0.5 + 0.5;
            float sceneD = -perspectiveDepthToViewZ(texture2D(uDepth, suv).x, uDepthNF.x, uDepthNF.y);
            a *= smoothstep(0.0, 0.45, sceneD - vZ);
          }
          // 贴着镜头的不画（车内、低机位）。
          a *= smoothstep(0.4, 1.4, vZ);
          if (a < 0.002) discard;
          gl_FragColor = vec4(max(col * a, vec3(0.0)), 0.0);
        }`,
    });
    this.fogMesh = new THREE.Mesh(fg, this.fogMat);
    this.fogMesh.frustumCulled = false;
    this.fogMesh.renderOrder = 6;
    this.fogMesh.visible = false;
    this.fogMesh.onBeforeRender = (_r, _s, cam) => {
      this.fogMat.uniforms.uSoftOn.value = cam === this.mainCamera && this.depthTex ? 1 : 0;
    };
    this.group.add(this.fogMesh);

    /* ── 尾焰拖尾：两条带子，每条 RING 段，每段两个顶点；每帧按新→旧重写 ── */
    const nv = 2 * RING * 2;
    this.ribPos = new Float32Array(nv * 3);
    this.ribTan = new Float32Array(nv * 3);
    this.ribInfo = new Float32Array(nv * 4);
    const ri: number[] = [];
    for (let l = 0; l < 2; l++) {
      for (let i = 0; i < RING - 1; i++) {
        const o = (l * RING + i) * 2;
        ri.push(o, o + 1, o + 2, o + 1, o + 3, o + 2);
      }
    }
    this.ribGeo = new THREE.BufferGeometry();
    this.ribGeo.setAttribute('position', new THREE.BufferAttribute(this.ribPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.ribGeo.setAttribute('aTan', new THREE.BufferAttribute(this.ribTan, 3).setUsage(THREE.DynamicDrawUsage));
    this.ribGeo.setAttribute('aInfo', new THREE.BufferAttribute(this.ribInfo, 4).setUsage(THREE.DynamicDrawUsage));
    this.ribGeo.setIndex(ri);
    this.ribMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
      uniforms: {
        uW: { value: 0.16 },
        uCol: { value: RED.clone() },
        uK: { value: 1 },
        uEnd: { value: 0 },
      },
      vertexShader: /* glsl */ `
        attribute vec3 aTan; attribute vec4 aInfo;
        uniform float uW;
        varying float vV; varying float vU; varying float vK; varying float vD; varying float vZ;
        void main(){
          // aInfo: x = 年龄比例 0..1（0 = 刚从灯里出来），y = 这一段的强度，z = 离灯的路程（米），w = 左右（−1 / 1）
          float u = aInfo.x;
          vec3 toCam = normalize(cameraPosition - position);
          vec3 side = cross(aTan, toCam);
          float sl = length(side);
          side = sl > 0.02 ? side / sl : vec3(0.0, 1.0, 0.0);
          // 越往后越窄。
          float w = uW * (1.0 - u * 0.85) * (0.55 + 0.45 * aInfo.y);
          vec4 mv = viewMatrix * vec4(position + side * aInfo.w * w, 1.0);
          gl_Position = projectionMatrix * mv;
          vV = aInfo.w; vU = u; vK = aInfo.y; vD = aInfo.z; vZ = -mv.z;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uCol; uniform float uK; uniform float uEnd;
        varying float vV; varying float vU; varying float vK; varying float vD; varying float vZ;
        float h1(float x){ return fract(sin(x * 91.7) * 43758.5453); }
        void main(){
          float v2 = vV * vV;
          float core = exp(-v2 * 14.0);
          float edge = exp(-v2 * 3.0);
          float a = vK * pow(max(1.0 - vU, 0.0), 2.2) * uK;
          // 结束时：一截一截断开（按路程分段，每段在不同时刻熄灭），像余烬。
          if (uEnd > 0.0) {
            float seg = h1(floor(vD * 1.6));
            a *= smoothstep(uEnd, uEnd + 0.25, seg * 1.1 + (1.0 - vU) * 0.25);
          }
          // 贴着镜头的不画（追车镜头离车 5~6 米，原来 2.5–6 米淡出几乎把整条拖影淡没了，只剩灯下一小截）。
          a *= smoothstep(1.6, 4.2, vZ);
          if (a < 0.002) discard;
          // 中心偏白热（只在靠灯的一段），外沿红。
          vec3 hot = mix(vec3(1.0, 0.3, 0.16), vec3(1.0, 0.62, 0.45), (1.0 - vU) * (1.0 - vU));
          vec3 c = uCol * edge * 1.1 + hot * core * (1.0 - vU * 0.8) * 0.8;
          gl_FragColor = vec4(max(c * a, vec3(0.0)), 0.0);
        }`,
    });
    this.ribMesh = new THREE.Mesh(this.ribGeo, this.ribMat);
    this.ribMesh.frustumCulled = false;
    this.ribMesh.renderOrder = 6;
    this.ribMesh.visible = false;
    this.group.add(this.ribMesh);
  }

  /** 新一局：清掉拖尾。 */
  reset(): void {
    this.ring[0].length = 0;
    this.ring[1].length = 0;
    this.wasOn = false;
    this.endT = 99;
    this.glowS = 0;
    this.ribMesh.visible = false;
    this.fogMesh.visible = false;
    this.out.light.setRGB(0, 0, 0);
    this.out.heat.set(0, 0, 0, 0);
    this.out.edge.setRGB(0, 0, 0);
  }

  update(i: TailBoostInput): void {
    const dt = Math.max(0, Math.min(0.1, i.dt));
    this.clock += dt;
    const q = visQuality();
    const view = i.view;
    const o = this.out;
    if (!view || !view.tailLampWorld || !i.live) {
      view?.setTailBoost?.(1);
      this.fogMesh.visible = false;
      this.ribMesh.visible = false;
      o.light.setRGB(0, 0, 0);
      o.heat.set(0, 0, 0, 0);
      o.edge.setRGB(0, 0, 0);
      if (!i.live) this.reset();
      return;
    }

    /* ── 强度 ── */
    const ignite = i.since >= 0 && i.since < 3 ? Math.exp(-i.since * 2.2) : 0;
    const sustain = Math.max(0, Math.min(1, i.boost));
    const fire = Math.max(ignite, sustain);
    // 点亮：放能那一下冲到 flare 倍，保持时约一半。
    const mult = 1 + (TAIL_FX.flare - 1) * Math.max(ignite, 0.65 * sustain);
    view.setTailBoost?.(mult);
    // 环境：雾（雾越近越浓）、下雪、木屋村、扬尘。
    const fog = i.scene.fog as THREE.Fog | null;
    const fogK = fog && 'far' in fog ? Math.min(1.2, 330 / Math.max(80, fog.far)) : 0.3;
    const envT = Math.min(1.4, fogK * 0.55 + lookSnowfall() * 0.4 + lookVillage() * 0.35 + i.dust * 0.9);
    this.envS += (envT - this.envS) * Math.min(1, dt * 2);
    const env = this.envS;
    // 光雾总量：平时很淡（雾里才看得出来），加速时满。
    const gT = 0.1 + 0.9 * fire;
    this.glowS += (gT - this.glowS) * Math.min(1, dt * (gT > this.glowS ? 18 : 3));
    const glow = this.glowS;
    const hazeK = TAIL_FX.haze * (0.3 + 0.7 * Math.min(1, env));

    /* ── 尾灯位置、朝后的方向（车头的反方向，和速度方向混一点，拖得顺） ── */
    view.tailLampWorld(0, o.lampA);
    view.tailLampWorld(1, o.lampB);
    _fwd.set(0, 0, 1).applyQuaternion(i.car.quaternion);
    o.back.copy(_fwd).negate();
    const sp = i.car.speedAbs;
    if (sp > 3) {
      _a.copy(i.car.velocity).normalize().negate();
      o.back.lerp(_a, 0.5).normalize();
    }

    /* ── 光雾 ── */
    const u = this.fogMat.uniforms;
    (u.uL0.value as THREE.Vector3).copy(o.lampA);
    (u.uL1.value as THREE.Vector3).copy(o.lampB);
    (u.uBack.value as THREE.Vector3).copy(o.back);
    u.uTime.value = this.clock;
    u.uHalo.value = 0.22 + 0.2 * glow + 0.12 * env * glow;
    u.uHaloK.value = glow * (0.3 + 0.7 * hazeK) * 0.6;
    const plumeOn = q !== 'low';
    const speedK = Math.min(1, sp / 30);
    (u.uPlume.value as THREE.Vector2).set(0.6 + (1.2 + 1.0 * speedK) * fire * Math.max(0.3, TAIL_FX.trail), 0.14 + 0.16 * env);
    u.uPlumeK.value = plumeOn ? glow * hazeK * (0.3 + 0.7 * fire) * 0.45 : 0;
    const d = getSceneDepth();
    if (d.texture !== this.depthTex) this.depthTex = d.texture;
    u.uDepth.value = d.texture;
    if (d.texture) (u.uDepthNF.value as THREE.Vector2).set(d.near, d.far);
    this.fogMesh.visible = glow > 0.02 && (u.uHaloK.value as number) > 0.003;

    /* ── 尾焰拖尾 ── */
    const trailOn = q !== 'low' && TAIL_FX.trail > 0.01;
    const on = trailOn && fire > 0.08 && sp > 4;
    if (on && !this.wasOn) {
      this.ring[0].length = 0;
      this.ring[1].length = 0;
      this.endT = 99;
    }
    if (!on && this.wasOn) this.endT = 0;
    this.wasOn = on;
    if (!on) this.endT += dt;
    const maxAge = TRAIL_S * Math.max(0.2, TAIL_FX.trail);
    if (on && this.clock - this.lastSampleT > 0.012) {
      this.lastSampleT = this.clock;
      const k = Math.min(1, 0.35 + 0.65 * fire);
      for (let l = 0; l < 2; l++) {
        const p = l === 0 ? o.lampA : o.lampB;
        const r = this.ring[l];
        // 从灯面稍微往后一点出发（不盖住灯本身）。
        r.unshift({ x: p.x + o.back.x * 0.05, y: p.y + o.back.y * 0.05, z: p.z + o.back.z * 0.05, t: this.clock, k });
        if (r.length > RING - 1) r.length = RING - 1;
      }
    }
    for (const r of this.ring) while (r.length && this.clock - r[r.length - 1].t > maxAge) r.pop();
    let count = 0;
    if (trailOn && this.ring[0].length > 1) count = this.buildRibbon(on, o, maxAge);
    this.ribMesh.visible = count > 0;
    const ru = this.ribMat.uniforms;
    ru.uW.value = 0.12 + 0.04 * speedK;
    ru.uK.value = 0.9 * (on ? 0.5 + 0.5 * fire : 1);
    ru.uEnd.value = on ? 0 : Math.min(1.2, this.endT / Math.max(0.12, maxAge * 0.8));

    /* ── 给 Fx 粒子染红：平时尾灯一点点，加速时满 ── */
    o.light.copy(RED).multiplyScalar((0.06 + 0.7 * fire) * TAIL_FX.haze);

    /* ── 后期：热浪（加速保持时、局部、很轻）、车内四周红光 ── */
    o.heat.set(0, 0, 0, 0);
    if (q !== 'low' && sustain > 0.05 && TAIL_FX.heat > 0 && !i.cockpit && sp > 4) {
      _b.addVectors(o.lampA, o.lampB).multiplyScalar(0.5).addScaledVector(o.back, 1.1);
      _b.y -= 0.15;
      _c.copy(_b).applyMatrix4(i.camera.matrixWorldInverse);
      const z = -_c.z;
      if (z > 1) {
        _c.copy(_b).project(i.camera);
        if (Math.abs(_c.x) < 1.3 && Math.abs(_c.y) < 1.3) {
          const proj = i.camera.projectionMatrix.elements[5];
          // 半径：约 0.9 m，换算成画面高度的比例。
          const rad = Math.min(0.35, (0.9 * proj) / z / 2);
          o.heat.set(_c.x * 0.5 + 0.5, _c.y * 0.5 + 0.5, rad, 0.0022 * TAIL_FX.heat * sustain);
        }
      }
    }
    o.edge.setRGB(0, 0, 0);
    if (i.cockpit) o.edge.copy(RED).multiplyScalar(0.11 * fire * TAIL_FX.haze);

    const st = this.stats;
    st.mult = Math.round(mult * 100) / 100;
    st.glow = Math.round(glow * 100) / 100;
    st.haze = Math.round(hazeK * 100) / 100;
    st.trail = count;
    st.samples = this.ring[0].length;
    st.env = Math.round(env * 100) / 100;
  }

  /** 按新→旧重写两条带子的顶点；第一个点钉在灯上（没有缝）。返回段数。 */
  private buildRibbon(on: boolean, o: TailBoostOut, maxAge: number): number {
    const P = this.ribPos;
    const T = this.ribTan;
    const I = this.ribInfo;
    let segs = 0;
    for (let l = 0; l < 2; l++) {
      const r = this.ring[l];
      const lampP = l === 0 ? o.lampA : o.lampB;
      // 点列：加速中第一个点是灯本身（每帧跟着车），之后是记录的样本。
      const pts: { x: number; y: number; z: number; age: number; k: number }[] = [];
      if (on && r.length) pts.push({ x: lampP.x + o.back.x * 0.05, y: lampP.y + o.back.y * 0.05, z: lampP.z + o.back.z * 0.05, age: 0, k: r[0].k });
      for (const s of r) {
        if (pts.length >= RING) break;
        pts.push({ x: s.x, y: s.y, z: s.z, age: this.clock - s.t, k: s.k });
      }
      const n = pts.length;
      let dist = 0;
      for (let j = 0; j < RING; j++) {
        const pj = pts[Math.min(j, n - 1)];
        const pa = pts[Math.max(0, Math.min(j, n - 1) - 1)];
        const pb = pts[Math.min(n - 1, j + 1)];
        if (j > 0 && j < n) dist += Math.hypot(pj.x - pts[j - 1].x, pj.y - pts[j - 1].y, pj.z - pts[j - 1].z);
        let tx = pa.x - pb.x;
        let ty = pa.y - pb.y;
        let tz = pa.z - pb.z;
        const tl = Math.hypot(tx, ty, tz);
        if (tl < 1e-4) {
          tx = -o.back.x;
          ty = -o.back.y;
          tz = -o.back.z;
        } else {
          tx /= tl;
          ty /= tl;
          tz /= tl;
        }
        // 多出来的顶点叠在最后一个点上、强度 0（不出像素）。
        const dead = j >= n;
        const uAge = Math.min(1, pj.age / maxAge);
        for (let sd = 0; sd < 2; sd++) {
          const vi = (l * RING + j) * 2 + sd;
          P[vi * 3] = pj.x;
          P[vi * 3 + 1] = pj.y;
          P[vi * 3 + 2] = pj.z;
          T[vi * 3] = tx;
          T[vi * 3 + 1] = ty;
          T[vi * 3 + 2] = tz;
          I[vi * 4] = uAge;
          I[vi * 4 + 1] = dead ? 0 : pj.k;
          I[vi * 4 + 2] = dist;
          I[vi * 4 + 3] = sd === 0 ? -1 : 1;
        }
      }
      segs += Math.max(0, n - 1);
    }
    for (const name of ['position', 'aTan', 'aInfo']) (this.ribGeo.getAttribute(name) as THREE.BufferAttribute).needsUpdate = true;
    return segs;
  }

  dispose(): void {
    this.fogMesh.geometry.dispose();
    this.fogMat.dispose();
    this.ribGeo.dispose();
    this.ribMat.dispose();
    this.group.removeFromParent();
  }
}

// 调试 / 截图：window.__tailFx.flare = 6 等，立即生效。
if (typeof window !== 'undefined') (window as unknown as { __tailFx?: typeof TAIL_FX }).__tailFx = TAIL_FX;
