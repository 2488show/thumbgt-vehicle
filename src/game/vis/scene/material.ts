/**
 * 景包共用的材质：植被（实例颜色只染树冠和草叶，树干和积雪不染；顶点着色器里风吹）、岩石、地面细节贴图。
 * 画风统一：无描边，粗糙度高，暗部不发黑（靠光照包的半球光），所有植被同一套着色器以便合批。
 */
import * as THREE from 'three';
import { visQuality } from '../quality';
import { patchBarkShader, patchRockShader } from './ground';

/** 全局时间和风力：TrackScene / LongHighwayScene 每帧调 tickSceneTime。 */
export const sceneUniforms = {
  uTime: { value: 0 },
  uWindAmp: { value: 1 },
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
}

const VEG_VERT_PARS = /* glsl */ `
attribute float aTint;
attribute float aWind;
uniform float uTime;
uniform float uWindAmp;
uniform float uWindK;
uniform float uWindF;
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
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>\n${VEG_VERT_PARS}`)
      .replace('#include <color_vertex>', VEG_COLOR_VERTEX)
      .replace('#include <begin_vertex>', windK > 0 ? VEG_BEGIN_VERTEX : '#include <begin_vertex>');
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
  mat.customProgramCacheKey = () => `veg:${windK}:${windF}:${trans}:${surf ?? ''}:${bark}:${q}`;
  cache.set(key, mat);
  return mat;
};

/** 画质档变了以后清掉缓存（下一张图重新建）。 */
export const resetVegMaterials = (): void => {
  for (const m of cache.values()) m.dispose();
  cache.clear();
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
