/**
 * 景包共用的材质：植被（实例颜色只染树冠和草叶，树干和积雪不染；顶点着色器里风吹）、岩石、地面细节贴图。
 * 画风统一：无描边，粗糙度高，暗部不发黑（靠光照包的半球光），所有植被同一套着色器以便合批。
 */
import * as THREE from 'three';
import { visQuality } from '../quality';
import { patchBarkShader, patchRockShader } from './ground';
import { getCardAtlas } from './cards';
import { applyCloudShadow } from '../look/cloudShadow';

/** 全局时间和风力：TrackScene / LongHighwayScene 每帧调 tickSceneTime。 */
export const sceneUniforms = {
  uTime: { value: 0 },
  uWindAmp: { value: 1 },
};
/** [植被] 共用 uniform（调参面板改了以后直接生效）。 */
export const vegUniforms = {
  // [收尾] 秋林逆光偏黄：默认 0.55 → 0.35（VEG_TUNE.backlight 仍是 0.55，只用来把各材质的倍数归一）。
  uBacklight: { value: 0.35 },
};
let lastNow = 0;
export const tickSceneTime = (): void => {
  const now = performance.now() / 1000;
  if (lastNow === 0) lastNow = now;
  sceneUniforms.uTime.value += Math.min(0.1, now - lastNow);
  lastNow = now;
};

export interface VegOptions {
  /** 双面（草叶、落叶）。 */
  doubleSide?: boolean;
  roughness?: number;
  /** 风吹幅度（米，乘在 aWind 上）。0 关掉。 */
  wind?: number;
  /** 风的频率（草快、树慢）。 */
  windFreq?: number;
  /** 低档用 Lambert。 */
  forceLambert?: boolean;
  /** 往法线方向补一点自发光，模拟叶片透光，让背光的树冠不死黑。 */
  translucency?: number;
  /** [贴图] 岩石 / 雪堆的表面贴图（rock、snow_field）。 */
  surfaceTex?: 'rock' | 'snow';
  /** [贴图] 树干（aBark = 1 的顶点）贴 bark_pine。低档不贴。 */
  bark?: boolean;
  /**
   * [植被] 卡片：aCard = 1 的顶点按 aCUv 采样卡片图集（cards.ts），透明测试（远处按 mip 级数放大 alpha，林子不变稀）；
   * 双面但不翻转法线（球面法线两面一致，看不出卡片）。
   */
  cards?: boolean;
  /** [植被] 背光透射强度：逆光时树冠边缘发亮（只在有方向光时）。 */
  backlight?: number;
  /** [植被] 积雪：aSnow 大、而且是上表面的地方变白（雪林的松树）。 */
  snow?: boolean;
  /** [植被] 按到相机的距离把整丛缩进地里（米：开始、到 0）。草、蕨用，远处不会一下子消失。 */
  fade?: [number, number];
}

/** [植被] 调参常量（报告里列为调参项；合并时接进 tuning.json）。 */
export const VEG_TUNE = {
  /** veg.backlight：背光透射强度。 */
  backlight: 0.55,
};
// veg.windAmp：风力 = sceneUniforms.uWindAmp（运行时直接改 value 生效）；veg.backlight 运行时改 vegUniforms.uBacklight.value。

const VEG_VERT_PARS = /* glsl */ `
attribute float aTint;
attribute float aWind;
uniform float uTime;
uniform float uWindAmp;
uniform float uWindK;
uniform float uWindF;
uniform vec2 uFade;
attribute vec2 aCUv;
attribute float aCard;
attribute float aSnow;
varying vec2 vCUv;
varying float vCard;
varying float vSnowW;
`;

/** 实例颜色只乘到 aTint=1 的顶点上。 */
const VEG_COLOR_VERTEX = /* glsl */ `
#if defined( USE_COLOR ) || defined( USE_COLOR_ALPHA ) || defined( USE_INSTANCING_COLOR )
  vColor = vec4( 1.0 );
#endif
#if defined( USE_COLOR_ALPHA )
  vColor *= color;
#elif defined( USE_COLOR )
  vColor.rgb *= color;
#endif
#ifdef USE_INSTANCING_COLOR
  vColor.rgb *= mix( vec3( 1.0 ), instanceColor.rgb, aTint );
#endif
`;

/** 风：按高度权重（aWind）在水平面里摆，相位跟实例的位置走，所以一片林子不是齐步摆。 */
const VEG_BEGIN_VERTEX = /* glsl */ `
vec3 transformed = vec3( position );
{
  vec2 wp = vec2( 0.0 );
  #ifdef USE_INSTANCING
    wp = instanceMatrix[ 3 ].xz;
  #endif
  float ph = dot( wp, vec2( 0.071, 0.113 ) );
  float t = uTime * uWindF;
  float sway = sin( t + ph ) * 0.65 + sin( t * 2.3 + ph * 1.7 + position.y ) * 0.35;
  float gust = 0.6 + 0.4 * sin( t * 0.37 + ph * 0.2 );
  float w = aWind * uWindK * uWindAmp * gust;
  transformed.x += sway * w;
  transformed.z += cos( t * 0.8 + ph ) * w * 0.55;
}
#ifdef VEG_FADE
#ifdef USE_INSTANCING
{
  vec3 fiw = ( modelMatrix * vec4( instanceMatrix[ 3 ].xyz, 1.0 ) ).xyz;
  float fk = 1.0 - smoothstep( uFade.x, uFade.y, distance( cameraPosition, fiw ) );
  transformed *= fk;
}
#endif
#endif
`;

/** [植被] 卡片的片元部分。 */
const CARD_FRAG_PARS = /* glsl */ `
varying vec2 vCUv;
varying float vCard;
varying float vSnowW;
uniform sampler2D tCards;
uniform float uBacklight;
uniform float uBLK;
float vegTex = 0.75;
`;
const CARD_FRAG_MAP = /* glsl */ `
if ( vCard > 0.5 ) {
  vec4 tc = texture2D( tCards, vCUv );
  // 远处 mip 平均后 alpha 变小：按 mip 级数放大 alpha，林子远了不会变稀变透
  vec2 tdx = dFdx( vCUv * 512.0 );
  vec2 tdy = dFdy( vCUv * 512.0 );
  float tmip = max( 0.0, 0.5 * log2( max( dot( tdx, tdx ), dot( tdy, tdy ) ) ) );
  float ta = tc.a * ( 1.0 + tmip * 0.3 );
  // alpha-to-coverage：后期的渲染目标是多重采样的，把 alpha 锐化成约 1 像素宽的过渡交给覆盖率，卡片边缘是软的而不是锯齿。
  // 没有多重采样时（低端机）只有这 1 像素过渡被当成不透明画出来，和透明测试几乎一样。
  float tw = max( fwidth( ta ), 1e-4 );
  float tA = clamp( ( ta - 0.5 ) / tw + 0.5, 0.0, 1.0 );
  if ( tA < 0.02 ) discard;
  diffuseColor.a = tA;
  diffuseColor.rgb *= tc.rgb * 1.25;
  vegTex = tc.r;
}
`;
const SNOW_FRAG = /* glsl */ `
{
  // 积雪：枝条卡片 / 实心锥向上的面（上表面）变白，针叶亮处先白；背面只留一点
  float sw = vSnowW * ( gl_FrontFacing ? 1.0 : 0.2 );
  float sn = smoothstep( 0.42, 0.75, sw + ( vegTex - 0.72 ) * 0.7 );
  diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.86, 0.9, 0.97 ), sn );
}
`;
/** 背光透射：相机看向太阳方向时（太阳在树后），树冠按“边缘程度”和自身颜色发亮。 */
const BACKLIGHT_FRAG = /* glsl */ `
#if NUM_DIR_LIGHTS > 0
{
  vec3 bvd = normalize( vViewPosition );
  float bk = pow( clamp( dot( -bvd, directionalLights[ 0 ].direction ), 0.0, 1.0 ), 3.0 );
  float brim = 1.0 - clamp( abs( dot( normal, bvd ) ), 0.0, 1.0 );
  totalEmissiveRadiance += diffuseColor.rgb * directionalLights[ 0 ].color * uBacklight * uBLK * bk * ( 0.3 + 0.7 * brim );
}
#endif
`;

const cache = new Map<string, THREE.Material>();

/** 植被材质（同一组参数共用一个实例）。 */
export const vegMaterial = (o: VegOptions = {}): THREE.Material => {
  const lambert = o.forceLambert || visQuality() === 'low';
  const key = JSON.stringify([o, lambert]);
  const hit = cache.get(key);
  if (hit) return hit;
  const common = {
    vertexColors: true,
    side: o.doubleSide ? THREE.DoubleSide : THREE.FrontSide,
  };
  const mat = lambert
    ? new THREE.MeshLambertMaterial(common)
    : new THREE.MeshStandardMaterial({ ...common, roughness: o.roughness ?? 0.92, metalness: 0 });
  if (o.cards) mat.alphaToCoverage = true;
  const windK = o.wind ?? 0;
  const windF = o.windFreq ?? 1.2;
  const trans = o.translucency ?? 0;
  const q = visQuality();
  const bark = !!o.bark && q !== 'low';
  const surf = o.surfaceTex;
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = sceneUniforms.uTime;
    sh.uniforms.uWindAmp = sceneUniforms.uWindAmp;
    sh.uniforms.uWindK = { value: windK };
    sh.uniforms.uWindF = { value: windF };
    sh.uniforms.uFade = { value: new THREE.Vector2(o.fade ? o.fade[0] : 1e6, o.fade ? o.fade[1] : 2e6) };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>\n${VEG_VERT_PARS}`)
      .replace('#include <color_vertex>', `${VEG_COLOR_VERTEX}\n vCUv = aCUv; vCard = aCard; vSnowW = aSnow;`)
      .replace('#include <begin_vertex>', windK > 0 || o.fade ? VEG_BEGIN_VERTEX : '#include <begin_vertex>');
    if (o.fade) sh.vertexShader = `#define VEG_FADE\n${sh.vertexShader}`;
    if (o.cards || o.snow || o.backlight) {
      sh.uniforms.tCards = { value: getCardAtlas() };
      sh.uniforms.uBacklight = vegUniforms.uBacklight;
      // 每种材质自己的倍数（草、蕨比树弱），乘全局的 veg.backlight
      sh.uniforms.uBLK = { value: (o.backlight ?? 0) / VEG_TUNE.backlight };
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>\n${CARD_FRAG_PARS}`);
    }
    if (o.cards) {
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <map_fragment>', `#include <map_fragment>\n${CARD_FRAG_MAP}`)
        // 双面不翻转法线：球面法线两面一致
        .replace('#include <normal_fragment_begin>', THREE.ShaderChunk.normal_fragment_begin.replace('normal *= faceDirection;', ''));
    }
    if (o.snow) sh.fragmentShader = sh.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>\n${SNOW_FRAG}`);
    if (o.backlight) sh.fragmentShader = sh.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${BACKLIGHT_FRAG}`);
    if (trans > 0) {
      // 透光：给漫反射加一点和顶点色成比例的自发光（背光面不至于死黑，参考视频里逆光的树冠是亮的）。
      sh.fragmentShader = sh.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>\n totalEmissiveRadiance += diffuseColor.rgb * ${trans.toFixed(3)};`,
      );
    }
    if (surf) patchRockShader(sh, { surface: surf, roughness: o.roughness ?? 0.92 }, q);
    if (bark) patchBarkShader(sh);
  };
  mat.customProgramCacheKey = () => `veg:${windK}:${windF}:${trans}:${surf ?? ''}:${bark}:${q}:${!!o.cards}:${!!o.snow}:${o.backlight ?? 0}:${o.fade ?? ''}`;
  // [收尾] 地面云影：串在 B 包全部替换（map / color / emissive / normal_fragment_begin）之后注入。
  applyCloudShadow(mat);
  cache.set(key, mat);
  return mat;
};

/** 画质档变了以后清掉缓存（下一张图重新建）。 */
export const resetVegMaterials = (): void => {
  for (const m of cache.values()) m.dispose();
  cache.clear();
  for (const m of depthCache.values()) m.dispose();
  depthCache.clear();
};

/* ── 地面细节贴图：灰度的细碎斑点和草茎，乘在地形顶点色上，近看不是一片平涂。 ── */
let groundDetail: THREE.CanvasTexture | null = null;
export const getGroundDetailTex = (): THREE.CanvasTexture => {
  if (groundDetail) return groundDetail;
  const S = 256;
  const cv = document.createElement('canvas');
  cv.width = S;
  cv.height = S;
  const g = cv.getContext('2d') as CanvasRenderingContext2D;
  g.fillStyle = 'rgb(232,232,232)';
  g.fillRect(0, 0, S, S);
  let seed = 7;
  const r = (): number => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  // 大块的明暗斑
  for (let i = 0; i < 70; i++) {
    const v = 200 + r() * 55;
    g.fillStyle = `rgba(${v},${v},${v},0.35)`;
    g.beginPath();
    const x = r() * S;
    const y = r() * S;
    const rad = 10 + r() * 30;
    for (const [dx, dy] of [[0, 0], [S, 0], [-S, 0], [0, S], [0, -S]]) {
      g.moveTo(x + dx + rad, y + dy);
      g.arc(x + dx, y + dy, rad, 0, Math.PI * 2);
    }
    g.fill();
  }
  // 细草茎和碎点
  for (let i = 0; i < 2600; i++) {
    const x = r() * S;
    const y = r() * S;
    const v = r() < 0.5 ? 150 + r() * 60 : 245 + r() * 10;
    g.strokeStyle = `rgba(${v},${v},${v},0.55)`;
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x + (r() - 0.5) * 3, y - 2 - r() * 4);
    g.stroke();
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  groundDetail = tex;
  return tex;
};

/**
 * [植被] 卡片的阴影深度材质：同样按图集透明测试（不然阴影是一块块方板），同样随风摆。
 * 给 InstancedMesh.customDepthMaterial 用。
 */
const depthCache = new Map<string, THREE.MeshDepthMaterial>();
export const vegDepthMaterial = (windK: number, windF: number): THREE.MeshDepthMaterial => {
  const key = `${windK}:${windF}`;
  const hit = depthCache.get(key);
  if (hit) return hit;
  const m = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = sceneUniforms.uTime;
    sh.uniforms.uWindAmp = sceneUniforms.uWindAmp;
    sh.uniforms.uWindK = { value: windK };
    sh.uniforms.uWindF = { value: windF };
    sh.uniforms.uFade = { value: new THREE.Vector2(1e6, 2e6) };
    sh.uniforms.tCards = { value: getCardAtlas() };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>\n${VEG_VERT_PARS}`)
      .replace('#include <uv_vertex>', '#include <uv_vertex>\n vCUv = aCUv; vCard = aCard;')
      .replace('#include <begin_vertex>', windK > 0 ? VEG_BEGIN_VERTEX : '#include <begin_vertex>');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec2 vCUv;\nvarying float vCard;\nuniform sampler2D tCards;`)
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>\n if ( vCard > 0.5 && texture2D( tCards, vCUv ).a * 1.3 < 0.5 ) discard;`);
  };
  m.customProgramCacheKey = () => `veg-depth:${key}`;
  depthCache.set(key, m);
  return m;
};
