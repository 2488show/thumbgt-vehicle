/**
 * [光] 画面的「光」：太阳、天光、天空、雾、调色、后期参数、阴影、画质档，全部由这里的 Look 统一管理。
 *
 * Game.ts 只做三件事：构造时 `new Look(...)`，换赛道时 `look.setTrack(def, trackScene)`，每帧 `look.update(...)`。
 * 塞拉隆达长路换生态区时调用 `setLookBiome(biome)`，Look 会在几秒内平滑过渡过去。
 *
 * 给其他包的接口：
 * - `getSceneEnvMap(renderer, theme)`：当前赛道天空的环境贴图（PMREM），给车漆、玻璃、水面、冰面反射用；
 *   theme 可以是赛道主题（'autumn-dirt' / 'snow' / 'touge'）、长路生态区（'forest' / 'cliff' / 'meadow' / 'snow'）或 LookId。
 *   不传或传 undefined 时返回当前赛道的那张。场景本身已经设成 scene.environment，普通材质不用自己设。
 * - 要发光（泛光）的东西：颜色亮度要超过 1（HDR），例如射灯 `new MeshBasicMaterial({ color: new Color(1,0.95,0.85).multiplyScalar(4) })`
 *   或标准材质 `emissive` + `emissiveIntensity: 3`。普通亮度（≤ 1）的东西不会泛光。
 */
import * as THREE from 'three';
import type { TrackDefinition } from '../../../core/types';
import type { Post } from '../../Post';
import { initQuality, onQualityChange, reportFrame, setQualityCap, visQuality, type VisQuality } from '../quality';
import { FOG_SUN, FOG_SUN_COL, HFOG, installLookFog } from './fog';
import { LOOKS, lookIdOf, type LookId, type LookPreset } from './presets';
import { TrackSpline } from '../../../core/track/TrackSpline';
import { villageSpans } from '../props/landmarks';
import { applySkyPreset, buildSkyEnv, makeSkyMesh, makeSkyUniforms, type SkyUniforms } from './sky';
import { ShadowCache } from './shadowCache';

export { LOOKS, lookIdOf, type LookId, type LookPreset } from './presets';

// 雾着色器要在任何材质编译之前换掉：模块一加载就装。
installLookFog();

const COLOR_KEYS = [
  'sunColor',
  'hemiSky',
  'hemiGround',
  'skyZenith',
  'skyMid',
  'skyHorizon',
  'skyHorizonSun',
  'sunHalo',
  'cloudColor',
  'fogColor',
  'fogSunColor',
] as const;
type ColorKey = (typeof COLOR_KEYS)[number];
const NUM_KEYS = [
  'sunIntensity',
  'sunElev',
  'hemiIntensity',
  'envIntensity',
  'cloud',
  'fogSun',
  'fogNear',
  'fogScale',
  'fogMax',
  'hfogDensity',
  'hfogOffset',
  'hfogFalloff',
  'exposure',
  'gamma',
  'saturation',
  'contrast',
  'bloomThreshold',
  'bloomStrength',
  'shafts',
  'flare',
  'vignette',
  'sunDisc',
  'sunHaze',
  'haze',
  'snowfall',
  'lutAutumn',
  'lutSnow',
  'lutVillage',
] as const;
type NumKey = (typeof NUM_KEYS)[number];

/** 正在用的数值（颜色是线性的 THREE.Color，可以逐帧插值）。 */
class LookState {
  readonly c = {} as Record<ColorKey, THREE.Color>;
  readonly n = {} as Record<NumKey, number>;
  readonly lift = new THREE.Vector3();
  readonly gain = new THREE.Vector3();
  constructor(p: LookPreset) {
    for (const k of COLOR_KEYS) this.c[k] = new THREE.Color();
    this.set(p);
  }
  set(p: LookPreset): void {
    for (const k of COLOR_KEYS) this.c[k].setHex(p[k]);
    for (const k of NUM_KEYS) this.n[k] = p[k];
    this.lift.fromArray(p.lift);
    this.gain.fromArray(p.gain);
  }
  /** [气氛] 抄另一份。 */
  copy(o: LookState): this {
    for (const k of COLOR_KEYS) this.c[k].copy(o.c[k]);
    for (const k of NUM_KEYS) this.n[k] = o.n[k];
    this.lift.copy(o.lift);
    this.gain.copy(o.gain);
    return this;
  }
  /** 朝目标走 k（0..1）。 */
  toward(p: LookPreset, k: number): void {
    for (const key of COLOR_KEYS) this.c[key].lerp(_col.setHex(p[key]), k);
    for (const key of NUM_KEYS) this.n[key] += (p[key] - this.n[key]) * k;
    this.lift.lerp(_vec.fromArray(p.lift), k);
    this.gain.lerp(_vec.fromArray(p.gain), k);
  }
}
const _col = new THREE.Color();
const _vec = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _right = new THREE.Vector3();
const _up = new THREE.Vector3();

/** 各档阴影：贴图边长、覆盖半宽（米）、柔化半径。low 关阴影。 */
const SHADOW: Record<VisQuality, { map: number; half: number; radius: number } | null> = {
  high: { map: 4096, half: 75, radius: 3 },
  mid: { map: 2048, half: 48, radius: 2 },
  low: null,
};

/** [性能 9] 阴影渲染目标：和 three 自己建的一样（深度纹理 + 比较取样），只是颜色附件是 8 位单通道（不用它）。 */
const makeShadowTarget = (size: number): THREE.WebGLRenderTarget => {
  const t = new THREE.WebGLRenderTarget(size, size, { format: THREE.RedFormat, type: THREE.UnsignedByteType, generateMipmaps: false });
  t.texture.name = 'sun.shadowColor(unused)';
  const d = new THREE.DepthTexture(size, size, THREE.UnsignedIntType);
  d.name = 'sun.shadowMap';
  d.format = THREE.DepthFormat;
  d.compareFunction = THREE.LessEqualCompare;
  d.minFilter = THREE.LinearFilter;
  d.magFilter = THREE.LinearFilter;
  t.depthTexture = d;
  return t;
};

let active: Look | null = null;
/** [气氛] 当前飘雪的量（0 = 不下雪），随生态区过渡和木屋村混合变化。给 weather.ts。 */
let snowfallNow = 0;
/** [气氛] 0..1：车在木屋村里的程度。 */
let villageNow = 0;
export const lookSnowfall = (): number => snowfallNow;
export const lookVillage = (): number => villageNow;

export class Look {
  readonly skyUniforms: SkyUniforms = makeSkyUniforms();
  readonly sky: THREE.Mesh;
  private state: LookState;
  /** [气氛] 实际写到灯 / 雾 / 后期的数值 = state 再朝木屋村混 villageK。 */
  private eff: LookState;
  /** [气氛] 木屋村路段中心线上的采样点（xz，每 8 m 一个）；空 = 这条路没有村子。 */
  private villagePts: number[] = [];
  /** [气氛] 0..1：车在村子里的程度（平滑过）。 */
  private villageK = 0;
  private target: LookPreset;
  private id: LookId = 'autumn';
  private targetId: LookId = 'autumn';
  /** 太阳方向（和赛道场景的 sunDir 是同一个对象：换高度角时原地改，大家看到的一致）。 */
  private sunDir = new THREE.Vector3(0, 0.34, 1).normalize();
  private sunAzimuth = new THREE.Vector2(0, 1);
  private envId = '';
  private flat = false;
  private time = 0;
  private blendT = 0;
  /** [性能 9] 阴影图：静态部分缓存，动的东西每帧补画（vis/look/shadowCache.ts）。Game 把会动的根节点放进 shadowCache.dynamic。 */
  readonly shadowCache: ShadowCache;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly scene: THREE.Scene,
    private readonly hemi: THREE.HemisphereLight,
    private readonly sun: THREE.DirectionalLight,
    private readonly post: Post,
    qualitySetting: number,
  ) {
    active = this;
    this.target = LOOKS.autumn;
    this.state = new LookState(this.target);
    this.eff = new LookState(this.target);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    // 离屏图里不做色调映射（后期里做）；直接画到屏幕的退路用 ACES。
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    scene.fog = new THREE.Fog(0xa0b0c0, 18, 900);
    this.sky = makeSkyMesh(this.skyUniforms);
    scene.add(this.sky);
    sun.castShadow = true;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.04;
    scene.add(sun.target);
    post.sunLight = sun; // [镜头] 体积光读太阳的阴影贴图
    // [性能 9] 阴影图：静态部分缓存、会动的每帧补画；只写深度。见 shadowCache.ts。
    this.shadowCache = new ShadowCache(renderer, sun);
    initQuality(qualitySetting);
    this.applyQuality(visQuality());
    onQualityChange((q) => this.applyQuality(q));
  }

  /** 设置里的「画面精细度」变了。 */
  setQualitySetting(fine: number): void {
    setQualityCap(fine);
  }

  /** 比赛中每帧报帧时间（调用方已经跳过开头几秒的着色器编译）。 */
  frameTime(dt: number): void {
    reportFrame(dt);
  }

  private applyQuality(q: VisQuality): void {
    this.post.quality = q;
    const s = SHADOW[q];
    if (!s) {
      this.sun.castShadow = false;
      return;
    }
    this.sun.castShadow = true;
    if (this.sun.shadow.mapSize.x !== s.map || !this.sun.shadow.map) {
      this.sun.shadow.mapSize.set(s.map, s.map);
      this.sun.shadow.map?.depthTexture?.dispose();
      this.sun.shadow.map?.dispose();
      (this.sun.shadow as { map: THREE.WebGLRenderTarget | null }).map = makeShadowTarget(s.map);
    }
    this.sun.shadow.radius = s.radius;
    const c = this.sun.shadow.camera;
    c.left = -s.half;
    c.right = s.half;
    c.top = s.half;
    c.bottom = -s.half;
    c.near = 10;
    c.far = 700;
    c.updateProjectionMatrix();
  }

  /** 换赛道：立刻换成这条路的光（不过渡），隐藏场景里旧的天空球，生成环境贴图。 */
  setTrack(def: TrackDefinition, track: { group: THREE.Object3D; sunDir: THREE.Vector3 }): void {
    this.flat = def.flat === true;
    const theme = def.environment.theme as string;
    const id: LookId = def.id === 'sella-ronda' ? 'forest' : lookIdOf(theme, this.flat);
    this.id = id;
    this.targetId = id;
    this.target = LOOKS[id];
    this.state.set(this.target);
    // 太阳：保留赛道给的方位，高度角用预设的。
    this.sunDir = track.sunDir;
    this.sunAzimuth.set(track.sunDir.x, track.sunDir.z).normalize();
    this.setSunElevation(this.state.n.sunElev);
    // 场景里原有的天空球（背面、带 sunDir 的着色器球）关掉，由这里的天空代替。
    track.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || o.userData.lookSky) return;
      const mat = m.material as THREE.ShaderMaterial;
      if (mat && mat.isShaderMaterial && mat.side === THREE.BackSide && mat.uniforms && 'sunDir' in mat.uniforms) m.visible = false;
    });
    // [气氛] 木屋村：沿村子路段每 8 m 取一个中心线点，车靠近时雾更暖更密、灯光晕更明显。
    this.villagePts = [];
    this.villageK = 0;
    const spans = villageSpans(def);
    if (spans.length) {
      const spline = new TrackSpline(def);
      for (const sp of spans) {
        for (let s = sp.s0; s <= sp.s1; s += 8) {
          const p = spline.sample(s).position;
          this.villagePts.push(p.x, p.z);
        }
      }
    }
    this.refreshEnv();
    this.apply();
  }

  /** [气氛] 车离木屋村路段的水平距离（米）；没有村子返回很大的数。 */
  private villageDist(x: number, z: number): number {
    const v = this.villagePts;
    let best = 1e12;
    for (let i = 0; i < v.length; i += 2) {
      const dx = v[i] - x;
      const dz = v[i + 1] - z;
      const d = dx * dx + dz * dz;
      if (d < best) best = d;
    }
    return Math.sqrt(best);
  }

  /** 长路换生态区（或任何时候换一套光）：几秒内平滑过渡。 */
  setTarget(id: LookId): void {
    if (id === this.targetId) return;
    this.targetId = id;
    this.target = LOOKS[id];
    this.blendT = 0;
  }

  private setSunElevation(deg: number): void {
    const e = (deg * Math.PI) / 180;
    this.sunDir.set(this.sunAzimuth.x * Math.cos(e), Math.sin(e), this.sunAzimuth.y * Math.cos(e));
  }

  private envKey(id: LookId): string {
    return `${id}:${Math.round(Math.atan2(this.sunAzimuth.x, this.sunAzimuth.y) * 50)}`;
  }

  /** 当前（或指定主题）的环境贴图。 */
  envMap(id: LookId = this.targetId): THREE.Texture {
    const p = LOOKS[id];
    const e = (p.sunElev * Math.PI) / 180;
    _v1.set(this.sunAzimuth.x * Math.cos(e), Math.sin(e), this.sunAzimuth.y * Math.cos(e));
    return buildSkyEnv(this.renderer, this.envKey(id), p, _v1);
  }

  private refreshEnv(): void {
    const key = this.envKey(this.targetId);
    if (key === this.envId) return;
    this.envId = key;
    this.scene.environment = this.envMap(this.targetId);
  }

  /** 把当前数值写到灯、雾、天空、后期。 */
  private apply(): void {
    // [气氛] 木屋村混合（车在村子里 villageK → 1）。
    const s = this.eff.copy(this.state);
    if (this.villageK > 0.001) s.toward(LOOKS.village, this.villageK);
    const n = s.n;
    this.sun.color.copy(s.c.sunColor);
    this.sun.intensity = n.sunIntensity;
    this.hemi.color.copy(s.c.hemiSky);
    this.hemi.groundColor.copy(s.c.hemiGround);
    this.hemi.intensity = n.hemiIntensity;
    this.scene.environmentIntensity = n.envIntensity;
    const fog = this.scene.fog as THREE.Fog;
    fog.color.copy(s.c.fogColor);
    fog.near = n.fogNear;
    fog.far = n.fogScale;
    this.renderer.setClearColor(s.c.fogColor);
    HFOG.y = n.hfogFalloff;
    HFOG.z = n.hfogDensity;
    HFOG.w = n.fogMax;
    FOG_SUN.x = this.sunDir.x;
    FOG_SUN.y = this.sunDir.y;
    FOG_SUN.z = this.sunDir.z;
    FOG_SUN.w = n.fogSun;
    FOG_SUN_COL.r = s.c.fogSunColor.r;
    FOG_SUN_COL.g = s.c.fogSunColor.g;
    FOG_SUN_COL.b = s.c.fogSunColor.b;
    const u = this.skyUniforms;
    u.uZenith.value.copy(s.c.skyZenith);
    u.uMid.value.copy(s.c.skyMid);
    u.uHorizon.value.copy(s.c.skyHorizon);
    u.uHorizonSun.value.copy(s.c.skyHorizonSun);
    u.uHalo.value.copy(s.c.sunHalo);
    u.uSunCol.value.copy(s.c.sunColor);
    u.uCloudCol.value.copy(s.c.cloudColor);
    u.uGround.value.copy(s.c.fogColor).multiplyScalar(0.55);
    u.uCloud.value = n.cloud;
    u.uSunDir.value.copy(this.sunDir);
    u.uSunDisc.value = n.sunDisc;
    u.uSunHaze.value = n.sunHaze;
    const g = this.post.grade;
    g.exposure = n.exposure;
    g.lift.copy(s.lift);
    g.gain.copy(s.gain);
    g.gamma = n.gamma;
    g.saturation = n.saturation;
    g.contrast = n.contrast;
    g.bloomThreshold = n.bloomThreshold;
    g.bloomStrength = n.bloomStrength;
    g.shafts = n.shafts;
    g.flare = n.flare;
    g.haze = n.haze;
    snowfallNow = n.snowfall;
    villageNow = this.villageK;
    this.post.vignette = n.vignette;
    this.post.sunColor.copy(s.c.sunColor);
    // [镜头] 调色查找表权重、体积光用的太阳方向。
    this.post.lutW.set(n.lutAutumn, n.lutSnow, n.lutVillage);
    this.post.sunDirWorld.copy(this.sunDir);
  }

  /**
   * 每帧：过渡、天空跟着相机、阴影框跟着车（并往镜头前方挪，覆盖镜头里的近景）、高度雾的高度跟着车、太阳在屏幕上的位置。
   * `focus`：车（或车库里的车）的位置。
   */
  update(dt: number, camera: THREE.PerspectiveCamera, focus: THREE.Vector3): void {
    this.time += dt;
    if (this.targetId !== this.id) {
      this.blendT += dt;
      this.state.toward(this.target, 1 - Math.exp(-dt * 0.8));
      this.setSunElevation(this.state.n.sunElev);
      // 过渡开始 1.5 秒后换环境贴图；8 秒后算过渡完。
      if (this.blendT > 1.5) this.refreshEnv();
      if (this.blendT > 8) {
        this.state.set(this.target);
        this.setSunElevation(this.state.n.sunElev);
        this.id = this.targetId;
      }
    }
    this.skyUniforms.uTime.value = this.time;
    // [气氛] 木屋村：离村子路段 25 m 以内算全进，90 m 以外算出村；dt = 0（固定机位）时直接到位。
    if (this.villagePts.length) {
      const want = 1 - THREE.MathUtils.smoothstep(this.villageDist(focus.x, focus.z), 25, 90);
      this.villageK = dt > 0 ? this.villageK + (want - this.villageK) * (1 - Math.exp(-dt * 1.2)) : want;
    } else this.villageK = 0;
    this.sky.position.copy(camera.position);
    // 高度雾的底：车下方 offset 米（山谷里的雾）。
    HFOG.x = focus.y - this.state.n.hfogOffset;
    this.apply();
    this.focusLens(dt, camera, focus);
    this.placeShadow(camera, focus);
    this.placeSun(camera);
  }

  /**
   * [镜头] 景深对焦：追车时对焦在车上（镜头到车的距离），车内视角（镜头离车中心 < 2.5 m）对焦到风挡外。
   * 平滑约 0.15 s；dt = 0（固定机位）时直接到位。贴地雾层的高度跟着车。
   */
  private focusLens(dt: number, camera: THREE.Camera, focus: THREE.Vector3): void {
    camera.getWorldPosition(_v1);
    const dist = _v1.distanceTo(focus);
    const ck = dist < 2.5 ? 1 : 0;
    const k = dt > 0 ? 1 - Math.exp(-dt * 7) : 1;
    this.post.focusDist += (dist - this.post.focusDist) * k;
    this.post.cockpitK += (ck - this.post.cockpitK) * (dt > 0 ? 1 - Math.exp(-dt * 10) : 1);
    this.post.groundY = focus.y;
  }

  private placeShadow(camera: THREE.Camera, focus: THREE.Vector3): void {
    const s = SHADOW[visQuality()];
    const half = s ? s.half : 40;
    // 阴影框中心：车往镜头朝向（水平）挪 0.45 个半宽，近景都在框里，车也在。
    camera.getWorldDirection(_v1);
    _v1.y = 0;
    if (_v1.lengthSq() < 1e-4) _v1.set(0, 0, 1);
    _v1.normalize();
    _v2.copy(focus).addScaledVector(_v1, half * 0.45);
    // 按阴影贴图的像素对齐（在光的坐标里取整），车走的时候影子边不闪。
    if (s) {
      const texel = (2 * s.half) / s.map;
      _right.crossVectors(this.sunDir, THREE.Object3D.DEFAULT_UP).normalize();
      _up.crossVectors(_right, this.sunDir).normalize();
      const r = Math.round(_v2.dot(_right) / texel) * texel;
      const u = Math.round(_v2.dot(_up) / texel) * texel;
      const f = _v2.dot(this.sunDir);
      _v2.copy(_right).multiplyScalar(r).addScaledVector(_up, u).addScaledVector(this.sunDir, f);
    }
    // [性能 9] 静态阴影缓存：框只在静态帧挪（最多落后几帧、几十厘米）。
    if (s) this.shadowCache.setHalf(s.half);
    if (!this.shadowCache.wantMove(_v2, this.sunDir)) return;
    this.sun.target.position.copy(_v2);
    this.sun.target.updateMatrixWorld();
    this.sun.position.copy(_v2).addScaledVector(this.sunDir, 300);
  }

  /** 太阳在屏幕上的位置和逆光程度（给光柱、光斑）。 */
  private placeSun(camera: THREE.PerspectiveCamera): void {
    camera.getWorldDirection(_v1);
    const dot = _v1.dot(this.sunDir);
    if (dot <= 0.05) {
      this.post.sunGlow = 0;
      return;
    }
    _v2.copy(camera.position).addScaledVector(this.sunDir, 1000).project(camera);
    this.post.sunUv.set(_v2.x * 0.5 + 0.5, _v2.y * 0.5 + 0.5);
    // 太阳在画面里或刚出画面边时最强，越偏越弱。
    const off = Math.max(Math.abs(_v2.x), Math.abs(_v2.y));
    const onScreen = 1 - THREE.MathUtils.smoothstep(off, 0.9, 1.8);
    this.post.sunGlow = THREE.MathUtils.smoothstep(dot, 0.05, 0.75) * onScreen;
  }

  /** 给 Game.computeSunBloom：0..1。 */
  get sunGlow(): number {
    return this.post.sunGlow;
  }

  get currentId(): LookId {
    return this.targetId;
  }
}

/** 长路换生态区：forest / cliff / meadow / snow。 */
export const setLookBiome = (biome: string): void => {
  if (!active) return;
  active.setTarget(biome === 'snow' ? 'alpine' : lookIdOf(biome));
};

/**
 * 场景环境贴图（天空 PMREM）。theme 见文件头；不传就是当前赛道的。
 * 在 Look 建好之前调用时用默认太阳方向生成（仍然可用）。
 */
export function getSceneEnvMap(renderer: THREE.WebGLRenderer, theme?: string): THREE.Texture {
  if (active) return active.envMap(theme ? lookIdOf(theme) : undefined);
  const id: LookId = theme ? lookIdOf(theme) : 'autumn';
  const p = LOOKS[id];
  const e = (p.sunElev * Math.PI) / 180;
  return buildSkyEnv(renderer, `${id}:default`, p, new THREE.Vector3(0, Math.sin(e), Math.cos(e)));
}
