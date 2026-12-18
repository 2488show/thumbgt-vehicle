/**
 * [D 第四轮] 车身表面的两层效果，都在原来的材质上用 onBeforeCompile 注入，不加网格、不加绘制：
 *
 * 1. 越跑越脏：按行驶里程和打滑量涨的脏污（秋林赭红泥点 / 泥浆，雪林雪粉 / 冰渣，柏油几乎不脏）。
 *    遮罩 = 车身局部坐标（下半截、轮拱后、侧裙、车尾多，顶部少）× 程序噪声（大块泥浆 + 竖向流痕 + 细泥点）。
 *    每辆车各自一份，重开一局（重新造车）就干净；影子车换了材质，不脏。
 * 2. 车漆动态反射：车身中心一台低分辨率立方体相机（128²），轮流每帧（mid 降频）重画一面，
 *    车漆、拉花、玻璃按菲涅尔叠上真实的树林、天空、路面。只给离镜头近的车做；没画全 6 面之前不用。
 *    不走 PMREM（太贵），着色器里直接按粗糙度取立方体贴图的 mip。low 档关掉，只剩 scene.environment 的静态环境贴图。
 *
 * 立方体相机是在车漆网格的 onBeforeRender 里画的（和 three 的 Reflector 一样嵌套渲染），所以不需要改 Game.ts。
 */
import * as THREE from 'three';
import type { CarState, SurfaceType } from '../../../core/types';
import { visQuality, type VisQuality } from '../quality';
import { cloudShadowKey, patchCloudShadow } from '../look/cloudShadow';

/* ───────── 可调的数值（报告里列进调参面板：id 和这里的名字一致） ───────── */
export const CAR_FX = {
  /** car.dirtRate 脏污速度：每走 30 米（30 m/s 跑一秒）向上限靠近的比例。 */
  dirtRate: 0.024,
  /** car.dirtSlip 打滑加脏：四轮都在滑（slip ≥ 2）时每走 30 米额外向上限靠近的比例。 */
  dirtSlip: 0.06,
  /** car.dirtMax 脏污最大值（0..1，1 = 下半截几乎全被泥盖住）。[收尾] 参考里车不太脏：0.85 → 0.6。 */
  dirtMax: 0.6,
  /** 柏油上的脏污速度系数（几乎不脏）。 */
  dirtTarmac: 0.06,
  /** car.reflStrength 动态反射强度（菲涅尔前的总系数，车漆；玻璃再乘 1.2，正对着看也有 16% 的底）。 */
  reflStrength: 0.8,
};

// 调试 / 截图：window.__carFx.reflStrength = 0 关掉反射等（下一面重画时生效）。
if (typeof window !== 'undefined') (window as unknown as { __carFx?: typeof CAR_FX }).__carFx = CAR_FX;

/**
 * 立方体相机按画质档：分辨率、两次画一面之间的最短间隔（毫秒）、半浮点。low 不做。
 * [收尾] 守性能：high 40 → 60 ms（60 帧时约每 4 帧一面，一圈 0.36 s），mid 110 → 130 ms（约每 8 帧一面）；
 * 远平面 160 → 90 m；草、蕨、小石头、路边小物件不进反射（vis/layers.ts）。每面从约 76 次绘制降到约 30 次。
 */
const REFL_Q: Record<VisQuality, { size: number; faceMs: number; half: boolean } | null> = {
  high: { size: 128, faceMs: 60, half: true },
  mid: { size: 64, faceMs: 130, half: false },
  low: null,
};
/** 只给离镜头这么近的车做动态反射（米）。 */
const REFL_RANGE = 26;
/** 立方体相机的远平面（米）：远处是天和雾，不必画。 */
const REFL_FAR = 90;

type DirtKind = 'mud' | 'snow' | 'tarmac' | 'none';
const dirtOf = (s: SurfaceType): DirtKind =>
  s === 'dirt' || s === 'gravel' || s === 'mud' || s === 'grass' || s === 'runoff'
    ? 'mud'
    : s === 'snow' || s === 'ice'
      ? 'snow'
      : s === 'asphalt' || s === 'kerb' || s === 'pit'
        ? 'tarmac'
        : 'none';

/** 注入到哪种材质：车身壳（按位置算遮罩）、轮毂（整体均匀）、玻璃（只有反射，脏污很淡）。 */
export type SurfaceKind = 'body' | 'wheel' | 'glass';

/** 着色器公共函数：3D 值噪声 + 分形。 */
const NOISE_GLSL = /* glsl */ `
  float cfxHash(vec3 p){ p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }
  float cfxNoise(vec3 x){
    vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(cfxHash(i), cfxHash(i + vec3(1,0,0)), f.x), mix(cfxHash(i + vec3(0,1,0)), cfxHash(i + vec3(1,1,0)), f.x), f.y),
               mix(mix(cfxHash(i + vec3(0,0,1)), cfxHash(i + vec3(1,0,1)), f.x), mix(cfxHash(i + vec3(0,1,1)), cfxHash(i + vec3(1,1,1)), f.x), f.y), f.z);
  }
  #ifdef CFX_CHEAP
  float cfxFbm(vec3 p){ return cfxNoise(p) * 0.75 + cfxNoise(p * 2.7 + 7.1) * 0.25; }
  #else
  float cfxFbm(vec3 p){ return cfxNoise(p) * 0.55 + cfxNoise(p * 2.13 + 7.1) * 0.3 + cfxNoise(p * 4.37 + 3.7) * 0.15; }
  #endif
`;

export interface CarSurface {
  /** 给一种材质注入脏污和反射（造车时调用，材质还没编译之前）。 */
  patch(m: THREE.Material, kind: SurfaceKind): void;
  /** 挂到车漆网格上：在它的 onBeforeRender 里更新立方体相机。 */
  attachReflector(mesh: THREE.Mesh, root: THREE.Object3D): void;
  /** 每帧按车的状态涨脏。 */
  update(car: CarState, dt: number): void;
  /** 直接设脏污（0..1，截图和调试用）。 */
  setDirt(mud: number, snow: number): void;
  readonly stats: { faces: number; calls: number; ms: number; mud: number; snow: number };
  dispose(): void;
}

export interface SurfaceFrame {
  zFront: number;
  zTail: number;
  hw: number;
  /** 前后轴 z、轮拱半径。 */
  axleF: number;
  axleR: number;
  archR: number;
  /** 车顶高度。 */
  roofTop: number;
  ride: number;
}

/** 正在画立方体贴图时为真：别的车不要再嵌套画自己的。 */
let reflecting = false;
/** 上一次画一面的时间（全局，所有车共用一个预算）。 */
let lastFaceAt = -1e9;
/** [性能 9] 正在画车漆反射的立方体面（冰面反射据此跳过：反射里的冰面用环境贴图）。 */
export const isCarReflecting = (): boolean => reflecting;

export const makeCarSurface = (fr: SurfaceFrame): CarSurface => {
  const uDirt = { value: new THREE.Vector2(0, 0) };
  const uMud = { value: new THREE.Color(0x8a5a3c).convertSRGBToLinear() };
  const uMudDry = { value: new THREE.Color(0xbb9069).convertSRGBToLinear() };
  const uSnow = { value: new THREE.Color(0xf1f5fa).convertSRGBToLinear() };
  const uIce = { value: new THREE.Color(0xd3e0ef).convertSRGBToLinear() };
  // 车身尺寸：x = 车头 z，y = 车尾 z，z = 半宽，w = 车顶高。
  const uBox = { value: new THREE.Vector4(fr.zFront, fr.zTail, fr.hw, fr.roofTop) };
  // x = 前轴 z，y = 后轴 z，z = 轮拱半径，w = 离地。
  const uAx = { value: new THREE.Vector4(fr.axleF, fr.axleR, fr.archR, fr.ride) };
  const uEnv: { value: THREE.Texture | null } = { value: null };
  const uRefl = { value: 0 };
  const mud = { v: 0 };
  const snow = { v: 0 };
  const stats = { faces: 0, calls: 0, ms: 0, mud: 0, snow: 0 };
  const lastPos = new THREE.Vector3();
  let havePos = false;

  /* ── 着色器注入 ── */
  const patch = (m: THREE.Material, kind: SurfaceKind): void => {
    const physical = (m as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial === true;
    const refl = kind !== 'wheel';
    // low 档：噪声少叠一层（脏污照样有，便宜一点）。
    const cheap = visQuality() === 'low';
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, { uDirt, uMud, uMudDry, uSnow, uIce, uBox, uAx, uCfxEnv: uEnv, uCfxRefl: uRefl });
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vCfxP; varying vec3 vCfxN;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCfxP = position; vCfxN = normal;');
      const mask =
        kind === 'body'
          ? /* glsl */ `
          vec3 p = vCfxP;
          float yR = clamp((p.y - uAx.w) / max(0.3, uBox.w - uAx.w), 0.0, 1.0);
          float up = clamp(vCfxN.y, 0.0, 1.0);
          // 下半截最多，往上快速减少；车尾、轮拱后面、侧裙再加；朝上的面（车顶、机盖）最少。
          float low = 1.0 - smoothstep(0.08, 0.62, yR);
          float rear = smoothstep(uBox.y + 0.75, uBox.y + 0.05, p.z) * (1.0 - smoothstep(0.35, 0.8, yR));
          float behF = exp(-pow((p.z - (uAx.x - uAx.z - 0.25)) / 0.42, 2.0));
          float behR = exp(-pow((p.z - (uAx.y - uAx.z - 0.2)) / 0.5, 2.0));
          float arch = (behF * 0.7 + behR) * (1.0 - smoothstep(0.2, 0.7, yR));
          float skirt = smoothstep(0.7, 0.95, abs(p.x) / uBox.z) * (1.0 - smoothstep(0.05, 0.3, yR));
          float m = low * 0.7 + rear * 0.6 + arch * 0.55 + skirt * 0.35;
          // 车头（前轴以前）迎风，脏得少一些。
          m *= 1.0 - 0.45 * smoothstep(uAx.x - 0.1, uAx.x + 0.5, p.z);
          m *= 1.0 - 0.9 * smoothstep(0.55, 0.9, up);
          float topK = smoothstep(0.6, 1.0, yR);
          m = max(m, 0.07 * (1.0 - topK * 0.7));
        `
          : kind === 'wheel'
            ? 'vec3 p = vCfxP * 1.7; float m = 0.5;'
            : 'vec3 p = vCfxP; float m = 0.25 * (1.0 - smoothstep(0.85, 1.25, p.y));';
      sh.fragmentShader = sh.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vCfxP; varying vec3 vCfxN;
          uniform vec2 uDirt; uniform vec3 uMud; uniform vec3 uMudDry; uniform vec3 uSnow; uniform vec3 uIce; uniform vec4 uBox; uniform vec4 uAx;
          uniform samplerCube uCfxEnv; uniform float uCfxRefl;
          ${cheap ? '#define CFX_CHEAP' : ''}
          ${NOISE_GLSL}`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          float cfxMud = 0.0; float cfxSnow = 0.0;
          if (uDirt.x + uDirt.y > 0.002) {
            ${mask}
            float big = cfxFbm(p * vec3(3.6, 1.9, 3.6) + 3.3);
            float run = cfxNoise(p * vec3(8.0, 1.4, 8.0) + 11.0);
            float spk = cfxFbm(p * 16.0 + 5.0);
            // 泥：① 一层薄的干尘（浅赭，按大块噪声浓淡不匀）② 往下流的湿泥浆斑（深一点）③ 中段溅上的泥点。
            float dm = m * uDirt.x;
            float film = clamp(dm * 1.25 - 0.12 + (big - 0.5) * 0.7, 0.0, 0.8);
            float n = big * 0.65 + run * 0.35;
            float slurry = smoothstep(1.05 - dm * 0.9, 1.2 - dm * 0.9, n + 0.25) * 0.85;
            float dots = smoothstep(0.8 - dm * 0.22, 0.86 - dm * 0.22, spk) * smoothstep(0.03, 0.25, m) * 0.9;
            vec3 mudC = mix(uMudDry, uMud, max(slurry, dots * 0.8) / max(0.001, max(film, max(slurry, dots))));
            cfxMud = clamp(max(film, max(slurry, dots)), 0.0, 1.0);
            // 雪：一层雪粉（偏白，比泥均匀）+ 冰渣（浅蓝的小块）。
            float ds = m * uDirt.y;
            float powder = clamp(ds * 1.5 - 0.1 + (big - 0.5) * 0.6, 0.0, 0.88);
            float chips = smoothstep(0.84 - ds * 0.12, 0.88 - ds * 0.12, cfxFbm(p * 30.0 + 2.0)) * smoothstep(0.03, 0.25, m);
            cfxSnow = clamp(max(powder, chips), 0.0, 1.0);
            vec3 snowC = mix(uSnow, uIce, chips * 0.6 + (1.0 - powder) * 0.35);
            diffuseColor.rgb = mix(diffuseColor.rgb, mudC, cfxMud);
            diffuseColor.rgb = mix(diffuseColor.rgb, snowC, cfxSnow);
          }
          float cfxDirt = max(cfxMud, cfxSnow);`,
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
          roughnessFactor = mix(roughnessFactor, mix(0.95, 0.8, cfxSnow), cfxDirt);`,
        );
      if (physical) {
        sh.fragmentShader = sh.fragmentShader.replace(
          '#include <lights_physical_fragment>',
          `#include <lights_physical_fragment>
          #ifdef USE_CLEARCOAT
            material.clearcoat *= 1.0 - cfxDirt;
          #endif`,
        );
      }
      if (refl) {
        const gain = kind === 'glass' ? '1.2' : '1.0';
        sh.fragmentShader = sh.fragmentShader.replace(
          '#include <opaque_fragment>',
          `if (uCfxRefl > 0.0) {
            vec3 cfxV = normalize(vViewPosition);
            vec3 cfxR = inverseTransformDirection(reflect(-cfxV, normal), viewMatrix);
            float cfxF = pow(1.0 - clamp(dot(normal, cfxV), 0.0, 1.0), 5.0);
            float cfxK = uCfxRefl * ${gain} * (${kind === 'glass' ? '0.16 + 0.84' : '0.05 + 0.95'} * cfxF) * (1.0 - cfxDirt);
            // 不走 PMREM：直接按粗糙度取 mip（清漆车漆很光，取低层就够）。
            vec3 cfxE = textureLod(uCfxEnv, cfxR, ${kind === 'glass' ? '0.0' : '0.6'}).rgb;
            outgoingLight = outgoingLight * (1.0 - cfxK * 0.5) + cfxE * cfxK;
          }
          #include <opaque_fragment>`,
        );
      }
      // [收尾] 地面云影（E 包）：车开进云影时车身的太阳直射光一起变暗。
      patchCloudShadow(sh);
    };
    m.customProgramCacheKey = () => `cfx-${kind}-${physical ? 'p' : 's'}-${cheap ? 'c' : 'f'}|${cloudShadowKey()}`;
  };

  /* ── 动态反射 ── */
  let rt: THREE.WebGLCubeRenderTarget | null = null;
  let cubeCam: THREE.CubeCamera | null = null;
  let rtQ: VisQuality | null = null;
  let face = 0;
  let filled = 0;
  const _p = new THREE.Vector3();
  const freeRt = (): void => {
    rt?.dispose();
    rt = null;
    cubeCam = null;
    rtQ = null;
    filled = 0;
    uEnv.value = null;
    uRefl.value = 0;
  };
  const ensureRt = (q: VisQuality): boolean => {
    const cfg = REFL_Q[q];
    if (!cfg) {
      freeRt();
      return false;
    }
    if (rt && rtQ === q) return true;
    freeRt();
    rt = new THREE.WebGLCubeRenderTarget(cfg.size, {
      type: cfg.half ? THREE.HalfFloatType : THREE.UnsignedByteType,
      generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
    });
    cubeCam = new THREE.CubeCamera(0.3, REFL_FAR, rt);
    rtQ = q;
    face = 0;
    filled = 0;
    return true;
  };

  const renderFaces = (renderer: THREE.WebGLRenderer, scene: THREE.Scene, root: THREE.Object3D, n: number): void => {
    if (!rt || !cubeCam) return;
    const t0 = performance.now();
    root.getWorldPosition(_p);
    _p.y += 0.75;
    cubeCam.position.copy(_p);
    cubeCam.updateMatrixWorld(true);
    if (cubeCam.coordinateSystem !== renderer.coordinateSystem) {
      cubeCam.coordinateSystem = renderer.coordinateSystem;
      cubeCam.updateCoordinateSystem();
    }
    const cams = cubeCam.children as THREE.PerspectiveCamera[];
    const prevRt = renderer.getRenderTarget();
    const prevFace = renderer.getActiveCubeFace();
    const prevMip = renderer.getActiveMipmapLevel();
    const prevAuto = renderer.shadowMap.autoUpdate;
    const prevClear = renderer.autoClear;
    const prevReset = renderer.info.autoReset;
    const callsBefore = renderer.info.render.calls;
    const wasVisible = root.visible;
    reflecting = true;
    renderer.shadowMap.autoUpdate = false;
    renderer.autoClear = true;
    renderer.info.autoReset = false;
    root.visible = false;
    for (let k = 0; k < n; k++) {
      // 只在画完一圈的最后一面时生成 mip。
      rt.texture.generateMipmaps = face === 5;
      renderer.setRenderTarget(rt, face, 0);
      renderer.render(scene, cams[face]);
      face = (face + 1) % 6;
      filled++;
      stats.faces++;
    }
    root.visible = wasVisible;
    renderer.setRenderTarget(prevRt, prevFace, prevMip);
    renderer.shadowMap.autoUpdate = prevAuto;
    renderer.autoClear = prevClear;
    renderer.info.autoReset = prevReset;
    reflecting = false;
    stats.calls = renderer.info.render.calls - callsBefore;
    stats.ms = performance.now() - t0;
    if (filled >= 6) {
      uEnv.value = rt.texture;
      uRefl.value = CAR_FX.reflStrength;
    }
  };

  const attachReflector = (mesh: THREE.Mesh, root: THREE.Object3D): void => {
    const myMat = mesh.material;
    mesh.onBeforeRender = (renderer, scene, camera) => {
      // 影子车换了材质；正在画别人的立方体贴图；深度预渲染之类（覆盖材质）时都不画。
      if (reflecting || mesh.material !== myMat || scene.overrideMaterial) return;
      const q = visQuality();
      if (!ensureRt(q)) return;
      const cfg = REFL_Q[q]!;
      camera.getWorldPosition(_p);
      const near = _p.distanceTo(root.getWorldPosition(new THREE.Vector3())) < REFL_RANGE;
      if (!near) return;
      const now = performance.now();
      if (filled < 6 && now - lastFaceAt > 250) {
        // 第一次（开局、车库摆拍，别的车最近也没在画）：一次画满 6 面，免得用到空的立方体贴图。
        // 比赛中开过来的对手车不这样一次画满，按下面的预算一面一面画，画满 6 面之前不用反射。
        renderFaces(renderer, scene as THREE.Scene, root, 6 - filled);
        lastFaceAt = now;
        return;
      }
      if (now - lastFaceAt < cfg.faceMs) return;
      lastFaceAt = now;
      renderFaces(renderer, scene as THREE.Scene, root, 1);
    };
  };

  const update = (car: CarState, _dt: number): void => {
    if (car.chassis?.held && car.speedAbs < 0.5) {
      // 发车位上（含重开一局）是干净的。
      if (mud.v + snow.v > 0 && car.track.progress < 5) setDirt(0, 0);
      return;
    }
    let nMud = 0;
    let nSnow = 0;
    let nTar = 0;
    let slip = 0;
    for (const w of car.wheels) {
      if (!w.contact) continue;
      const k = dirtOf(w.surface);
      if (k === 'mud') nMud++;
      else if (k === 'snow') nSnow++;
      else if (k === 'tarmac') nTar++;
      slip += Math.max(0, Math.min(2, w.slip) - 0.8);
    }
    const contact = nMud + nSnow + nTar;
    // 按实际走过的路涨（暂停、回放停住时不涨；复位跳车不算）。
    const moved = havePos ? lastPos.distanceTo(car.position) : 0;
    lastPos.copy(car.position);
    havePos = true;
    if (contact === 0 || moved <= 0 || moved > 20) return;
    const d30 = moved / 30; // 以 30 m/s 跑 1 秒为一个单位
    const rate = CAR_FX.dirtRate + CAR_FX.dirtSlip * Math.min(1, slip / 4.8);
    const step = (kind: number, w: number): number => 1 - Math.exp(-rate * w * d30 * (kind / 4));
    const max = CAR_FX.dirtMax;
    if (nMud) mud.v += (max - mud.v) * step(nMud, 1);
    if (nSnow) snow.v += (max - snow.v) * step(nSnow, 1);
    if (nTar) {
      // 柏油：几乎不脏（往一个很低的上限靠）。
      const capT = max * 0.25;
      if (mud.v < capT) mud.v += (capT - mud.v) * step(nTar, CAR_FX.dirtTarmac);
    }
    // 雪地会慢慢盖住泥，泥地会慢慢盖住雪。
    if (nSnow) mud.v *= Math.exp(-rate * 0.25 * d30);
    if (nMud) snow.v *= Math.exp(-rate * 0.25 * d30);
    uDirt.value.set(mud.v, snow.v);
    stats.mud = mud.v;
    stats.snow = snow.v;
  };

  const setDirt = (m: number, s: number): void => {
    mud.v = m;
    snow.v = s;
    uDirt.value.set(m, s);
    stats.mud = m;
    stats.snow = s;
  };

  return {
    patch,
    attachReflector,
    update,
    setDirt,
    stats,
    dispose: freeRt,
  };
};
