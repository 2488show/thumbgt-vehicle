/**
 * [光] 程序生成的天空：天顶蓝 → 地平线暖白的渐变、太阳一侧更暖、远处薄云（被太阳从侧面照亮）、太阳光晕和日轮。
 * 日轮是 HDR（远大于 1），后期的泛光和光柱从它这里取光。
 *
 * 同一个着色器也用来生成场景环境贴图（PMREM）：车漆、玻璃、水面、冰的反射，以及标准材质的天光。
 */
import * as THREE from 'three';
import { LOOKS, type LookId, type LookPreset } from './presets';
import { onQualityChange, visQuality } from '../quality';
import { CLOUD_GLSL, CLOUD_HEIGHT_M, CLOUD_TILE_M, CS, cloudShadowQuality, getCloudNoise } from './cloudShadow';

export interface SkyUniforms {
  [k: string]: THREE.IUniform;
  uZenith: { value: THREE.Color };
  uMid: { value: THREE.Color };
  uHorizon: { value: THREE.Color };
  uHorizonSun: { value: THREE.Color };
  uHalo: { value: THREE.Color };
  uSunCol: { value: THREE.Color };
  uCloudCol: { value: THREE.Color };
  uGround: { value: THREE.Color };
  uSunDir: { value: THREE.Vector3 };
  uCloud: { value: number };
  /** 日轮亮度（环境贴图里调低，免得反射里一个刺眼的点）。 */
  uSunDisc: { value: number };
  /** [气氛] 0..1：太阳周围的大片柔光（雪雾里的太阳）。 */
  uSunHaze: { value: number };
  uTime: { value: number };
  /* [天] 第 7 轮：云（由 syncSkyExtras 每帧写，数值来自本文件的 SKY_EXTRA 表） */
  uCloudShade: { value: THREE.Color };
  uCum: { value: number };
  uCirrus: { value: number };
  uDeck: { value: number };
  uGlare: { value: number };
  /** 云的总不透明度（天空 1；环境贴图里调低，免得云把整个场景的天光照得更亮更暖）。 */
  uCloudMix: { value: number };
}

/**
 * [天] 每个光照预设之外、天空自己的数值（presets.ts 归光照，不改它；这里自己维护一张表）。
 * - cum：地平线积云（云山）的量 0..1；cover：头顶云层的云量 0..1；cirrus：卷云；deck：阴天云幕。
 * - shade：云背光 / 底部的灰蓝；speed：风速（米 / 秒，云和地面云影一起走）；shadow：地面云影最多挡掉多少直射光。
 */
export interface SkyExtra {
  cum: number;
  cover: number;
  cirrus: number;
  deck: number;
  shade: number;
  speed: number;
  shadow: number;
}
// [收尾] 云影接到地面、路、植被、车、物品以后实测：0.42 时最多只暗约 5%（直射光在后期 / 查找表之后占比不大），调到 0.6。
const EXTRA_BASE: SkyExtra = { cum: 1, cover: 0.42, cirrus: 0.55, deck: 0, shade: 0x8e9fb8, speed: 9, shadow: 0.6 };
export const SKY_EXTRA: Record<LookId, SkyExtra> = {
  autumn: { ...EXTRA_BASE },
  forest: { ...EXTRA_BASE },
  meadow: { ...EXTRA_BASE, cum: 1.1, cover: 0.46, shade: 0x93a6c0 },
  cliff: { ...EXTRA_BASE, cum: 0.65, cover: 0.36, shade: 0x8a9cb8, shadow: 0.55 },
  snow: { cum: 0.35, cover: 0.58, cirrus: 0.2, deck: 0.45, shade: 0xa3b2c8, speed: 6, shadow: 0.22 },
  village: { cum: 0.2, cover: 0.68, cirrus: 0.1, deck: 0.68, shade: 0xb9bfc8, speed: 5, shadow: 0.12 },
  alpine: { cum: 0.5, cover: 0.55, cirrus: 0.3, deck: 0.35, shade: 0xa2b0c4, speed: 7, shadow: 0.28 },
  dusk: { cum: 0.45, cover: 0.3, cirrus: 0.6, deck: 0, shade: 0x6a4c78, speed: 6, shadow: 0.3 },
};
/** 环境贴图里云的不透明度：云比蓝天亮而暖，全进去会把所有标准材质的天光抬亮、变暖（量过：车库机位整幅画面 b 通道 +2~5）。 */
const ENV_CLOUD_MIX = 0.35;
/** 风向（水平，单位向量）。 */
const WIND_DIR = new THREE.Vector2(0.8, 0.6);

/** 调参面板用（合并时接 TUNABLES）：全局倍率。 */
export const SKY_TUNE = {
  /** 云量倍率（头顶云层 + 积云） */
  cloudAmount: 1,
  /** 云速倍率 */
  cloudSpeed: 1,
  /** 地面云影强度倍率 */
  cloudShadow: 1,
  /** 日轮眩光（六芒）倍率 */
  glare: 1,
};
// 调试 / 截图用：window.__skyTune.cloudShadow = 2 等（只读写上面三个倍率，不影响玩法）
if (typeof window !== 'undefined') (window as unknown as { __skyTune: typeof SKY_TUNE }).__skyTune = SKY_TUNE;

/**
 * 当前天空属于哪套预设：Look（index.ts，归光照）不告诉天空自己的 id，所以按天空颜色和预设比，
 * 越像权重越大。正好是某一套时权重几乎全在它身上；长路换生态区、进出木屋村时自动平滑过渡。
 */
const presetCols = (Object.keys(LOOKS) as LookId[]).map((id) => {
  const p = LOOKS[id];
  return { id, cols: [p.skyZenith, p.skyMid, p.skyHorizon, p.cloudColor, p.sunHalo].map((h) => new THREE.Color(h)) };
});
const _shade = new THREE.Color();
const _tmp = new THREE.Color();
let forcedId: LookId | null = null;
/** 合并时如果 Look 愿意直接告诉天空 id，可以调这个（不调就按颜色推断）。 */
export const setSkyLook = (id: LookId | null): void => {
  forcedId = id;
};
const _cur: THREE.Color[] = [];
const blendExtra = (u: SkyUniforms, out: SkyExtra): void => {
  if (forcedId) {
    Object.assign(out, SKY_EXTRA[forcedId]);
    _shade.setHex(SKY_EXTRA[forcedId].shade);
    return;
  }
  // [性能 9] 复用同一个数组（这个函数每趟渲染都调，原来每次新建）。
  const cur = _cur;
  cur[0] = u.uZenith.value;
  cur[1] = u.uMid.value;
  cur[2] = u.uHorizon.value;
  cur[3] = u.uCloudCol.value;
  cur[4] = u.uHalo.value;
  let wsum = 0;
  out.cum = out.cover = out.cirrus = out.deck = out.speed = out.shadow = 0;
  _shade.setRGB(0, 0, 0);
  for (const { id, cols } of presetCols) {
    let dd = 0;
    for (let i = 0; i < cols.length; i++) {
      const a = cols[i];
      const b = cur[i];
      dd += (a.r - b.r) ** 2 + (a.g - b.g) ** 2 + (a.b - b.b) ** 2;
    }
    const w = 1 / (dd * dd + 1e-12);
    const e = SKY_EXTRA[id];
    out.cum += e.cum * w;
    out.cover += e.cover * w;
    out.cirrus += e.cirrus * w;
    out.deck += e.deck * w;
    out.speed += e.speed * w;
    out.shadow += e.shadow * w;
    _shade.add(_tmp.setHex(e.shade).multiplyScalar(w));
    wsum += w;
  }
  out.cum /= wsum;
  out.cover /= wsum;
  out.cirrus /= wsum;
  out.deck /= wsum;
  out.speed /= wsum;
  out.shadow /= wsum;
  _shade.multiplyScalar(1 / wsum);
};
const _ex: SkyExtra = { ...EXTRA_BASE };
/** 云量 → 密度门槛（cloudDensity 的值大致在 0.2..0.8）。 */
const coverToThresh = (cover: number): number => (cover <= 0.001 ? 1 : 0.74 - 0.36 * Math.min(1.2, cover));

/**
 * 把表里的数值（按当前天空推断的预设混合）写进天空 uniform；live = true 时同时推进风、写地面云影的共享 uniform。
 */
export const syncSkyExtras = (u: SkyUniforms, dt: number, live: boolean): void => {
  blendExtra(u, _ex);
  const amt = SKY_TUNE.cloudAmount;
  u.uCloudShade.value.copy(_shade);
  u.uCum.value = Math.min(1.2, _ex.cum * amt);
  u.uCirrus.value = _ex.cirrus * Math.min(1.5, amt);
  u.uDeck.value = Math.min(1, _ex.deck * amt);
  u.uGlare.value = SKY_TUNE.glare;
  if (!live) return;
  CS.uCsThresh.value = coverToThresh(_ex.cover * amt);
  CS.uCsSun.value.copy(u.uSunDir.value);
  CS.uCsStrength.value = Math.min(0.9, _ex.shadow * SKY_TUNE.cloudShadow * cloudShadowQuality());
  const w = (_ex.speed * SKY_TUNE.cloudSpeed * dt) / CLOUD_TILE_M;
  const wv = CS.uCsWind.value;
  wv.x = (wv.x + WIND_DIR.x * w) % 64;
  wv.y = (wv.y + WIND_DIR.y * w) % 64;
};

export const makeSkyUniforms = (): SkyUniforms => ({
  uZenith: { value: new THREE.Color() },
  uMid: { value: new THREE.Color() },
  uHorizon: { value: new THREE.Color() },
  uHorizonSun: { value: new THREE.Color() },
  uHalo: { value: new THREE.Color() },
  uSunCol: { value: new THREE.Color() },
  uCloudCol: { value: new THREE.Color() },
  uGround: { value: new THREE.Color() },
  uSunDir: { value: new THREE.Vector3(0, 0.3, 1).normalize() },
  uCloud: { value: 0.5 },
  uSunDisc: { value: 1 },
  uSunHaze: { value: 0 },
  uTime: { value: 0 },
  uCloudShade: { value: new THREE.Color(EXTRA_BASE.shade) },
  uCum: { value: EXTRA_BASE.cum },
  uCirrus: { value: EXTRA_BASE.cirrus },
  uDeck: { value: 0 },
  uGlare: { value: 1 },
  uCloudMix: { value: 1 },
  // 云噪声和风、云量门槛：和地面云影共用同一组 uniform 对象（改一处都生效）
  tCloudNoise: (CS.tCloudNoise.value = getCloudNoise(), CS.tCloudNoise),
  uCsWind: CS.uCsWind,
  uCsSun: CS.uCsSun,
  uCsThresh: CS.uCsThresh,
  uCsStrength: CS.uCsStrength,
});

/** 把一套预设写进天空 uniform（颜色转线性）。 */
export const applySkyPreset = (u: SkyUniforms, p: LookPreset): void => {
  u.uZenith.value.setHex(p.skyZenith);
  u.uMid.value.setHex(p.skyMid);
  u.uHorizon.value.setHex(p.skyHorizon);
  u.uHorizonSun.value.setHex(p.skyHorizonSun);
  u.uHalo.value.setHex(p.sunHalo);
  u.uSunCol.value.setHex(p.sunColor);
  u.uCloudCol.value.setHex(p.cloudColor);
  u.uGround.value.setHex(p.fogColor).multiplyScalar(0.55);
  u.uCloud.value = p.cloud;
  u.uSunHaze.value = p.sunHaze;
};

const SKY_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 p = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
  gl_Position = vec4( p.xy, p.w * 0.999999, p.w ); // 永远在最远处
}`;

/**
 * [天] 第 7 轮：天空着色器。
 * - 底色：天顶 → 中段 → 地平线（太阳方位更暖），沿用第 4 轮。
 * - 地平线积云（SKY_Q ≥ 1）：在「方位角 × 仰角」空间里画一座座云山（大形 + 细胞噪声鼓包 + 翻涌细节），
 *   顶亮底灰蓝、朝太阳的一侧亮、边缘被逆光照透发亮，越靠地平线越被空气冲淡（参考 v021 v033）。
 * - 头顶云层：投影到离地 CLOUD_HEIGHT_M 米的平面上，取和地面云影同一张噪声（地上的影子就是这些云投下的）；
 *   朝太阳方向多取一次密度算明暗（向阳的边亮、厚处偏灰蓝），近太阳的薄边银亮。
 * - 卷云：高空拉长的细丝；阴天层（deck）：雪林那种整片灰白的云幕（参考 v045 v066）。
 * - 太阳：光晕 + 日冕 + HDR 日轮（被云挡住时变暗）+ 很淡的六芒眩光（SKY_Q 2）。
 */
const SKY_FRAG = /* glsl */ `
uniform vec3 uZenith, uMid, uHorizon, uHorizonSun, uHalo, uSunCol, uCloudCol, uGround, uSunDir, uCloudShade;
uniform float uCloud, uSunDisc, uSunHaze, uTime, uCum, uCirrus, uDeck, uGlare, uCloudMix;
varying vec3 vDir;
${CLOUD_GLSL}
vec4 tn( vec2 uv ) { return texture2D( tCloudNoise, uv ); }
void main() {
  vec3 d = normalize( vDir );
  float h = d.y;
  float sunDot = dot( d, uSunDir );
  float a = max( sunDot, 0.0 );
  // 太阳方位上的地平线更暖（只看水平方向的夹角）。
  vec2 dh = normalize( d.xz + 1e-5 );
  vec2 sh = normalize( uSunDir.xz + 1e-5 );
  float az01 = dot( dh, sh ) * 0.5 + 0.5;
  vec3 horizon = mix( uHorizon, uHorizonSun, pow( az01, 4.0 ) * 0.8 );
  float hp = max( h, 0.0 );
  vec3 c = mix( horizon, uMid, smoothstep( 0.0, 0.22, hp ) );
  c = mix( c, uZenith, smoothstep( 0.18, 0.75, hp ) );
  // 云被空气冲淡时混向的颜色：这个方向上的天色和地平线色之间。
  vec3 hazeC = mix( horizon, c, 0.3 );
  float occ = 0.0; // 太阳被云挡住的程度

  // ── 阴天云幕：整片灰白、顶上稍亮，有一点大尺度起伏 ──
  if ( uDeck > 0.0 && h > -0.05 ) {
    vec2 duv = d.xz / ( hp + 0.3 ) * 0.18 + uCsWind * 0.4;
    float dn = tn( duv ).a;
    vec3 dc = mix( uCloudShade, uCloudCol, 0.45 + 0.4 * dn + 0.2 * hp );
    dc += uHalo * pow( a, 4.0 ) * 0.35;
    float dm = uDeck * smoothstep( -0.02, 0.25, h ) * ( 0.75 + 0.25 * dn );
    c = mix( c, mix( dc, hazeC, 0.35 * ( 1.0 - smoothstep( 0.0, 0.2, hp ) ) ), dm * uCloudMix );
    occ = max( occ, dm * 0.6 );
  }

  // ── 卷云：高空拉长的细丝，被太阳一侧照亮 ──
  if ( uCirrus > 0.0 && h > 0.0 ) {
    vec2 cuv = d.xz / ( h + 0.22 );
    cuv = vec2( cuv.x * 0.8 + cuv.y * 0.6, cuv.y * 0.8 - cuv.x * 0.6 ) * vec2( 0.16, 0.42 ) + uCsWind * 0.6 + vec2( 0.37, 0.11 );
    float cn = tn( cuv ).r * 0.7 + tn( cuv * 3.1 ).g * 0.3;
    float cm = smoothstep( 0.6, 0.88, cn ) * uCirrus * 0.4 * smoothstep( 0.12, 0.3, h ) * ( 1.0 - smoothstep( 0.6, 0.95, h ) );
    vec3 ccol = uCloudCol * ( 0.95 + 0.15 * hp ) + uHalo * pow( a, 6.0 ) * 0.5;
    c = mix( c, ccol, cm * uCloudMix );
  }

#if SKY_Q >= 1
  // ── 地平线积云：方位角 × 仰角空间里的云山（底平、顶上一团团鼓包），坐在远山顶上 ──
  if ( uCum > 0.0 && h > 0.0 && h < 0.5 ) {
    float az = atan( d.z, d.x ) * 0.15915494; // -0.5..0.5，一圈 = 1
    float drift = uCsWind.x * 0.35;
    float big = tn( vec2( az * 3.0 + drift, 0.213 ) ).r;
    float mass = smoothstep( 0.3, 0.88, big );
    float b0 = 0.05 + 0.03 * tn( vec2( az * 7.0 + drift, 0.61 ) ).a; // 云底
    float top = b0 + uCum * ( 0.02 + 0.24 * mass );
    // 鼓包和翻涌：越高的云山鼓包越大
    float bx = tn( vec2( az * 11.0 + drift * 2.0, hp * 2.5 + 0.5 ) ).b;
    float bx2 = tn( vec2( az * 27.0 + drift * 3.0, hp * 6.0 + 0.2 ) ).b;
    float e = hp + ( bx - 0.55 ) * ( 0.015 + mass * 0.07 ) + ( bx2 - 0.5 ) * 0.008;
    float f = top - e;
    float mH = smoothstep( 0.0, 0.025, f ) * smoothstep( b0 - 0.035, b0 + 0.015, hp ) * smoothstep( 0.02, 0.15, mass + 0.05 );
    if ( mH > 0.0 ) {
      float vz = clamp( ( hp - b0 ) / max( top - b0, 1e-3 ), 0.0, 1.0 );
      float sunAz = atan( uSunDir.z, uSunDir.x ) * 0.15915494;
      float daz = fract( az - sunAz + 0.5 ) - 0.5;
      // 朝太阳那边的云山更高 → 这一侧背光；鼓包本身朝上、朝太阳的一面亮
      float big2 = tn( vec2( ( az - sign( daz ) * 0.012 ) * 3.0 + drift, 0.213 ) ).r;
      float slope = smoothstep( 0.3, 0.88, big2 ) - mass;
      float side = clamp( 0.55 - slope * 5.0 + ( bx - 0.5 ) * 0.9, 0.0, 1.0 );
      float lit = smoothstep( 0.0, 0.85, vz ) * mix( 0.6, 1.15, side );
      vec3 cc = mix( uCloudShade, mix( uCloudCol, vec3( 1.0 ), 0.25 ), 0.2 + 0.8 * clamp( lit, 0.0, 1.0 ) );
      // 边缘：薄的地方透光发亮（逆光时更强）
      float edge = 1.0 - smoothstep( 0.0, 0.025, f );
      cc += mix( uSunCol, vec3( 1.0 ), 0.4 ) * edge * ( 0.12 + 1.2 * pow( a, 5.0 ) ) * 0.45;
      // 远处的空气：越低越淡
      cc = mix( cc, hazeC, 0.12 + 0.4 * ( 1.0 - smoothstep( 0.03, 0.14, hp ) ) );
      c = mix( c, cc, mH * uCloudMix );
      occ = max( occ, mH );
    }
  }
#endif

  // ── 头顶云层：和地面云影同一张噪声、同一个风 ──
  if ( h > 0.0 && uCsThresh < 0.99 ) {
    float hh = max( h, 0.03 );
    vec2 P = cameraPosition.xz + d.xz / hh * ${CLOUD_HEIGHT_M.toFixed(1)};
    vec2 uv = P * ${(1 / CLOUD_TILE_M).toFixed(8)} + uCsWind;
    float lod = clamp( log2( 0.75 / hh ) * 1.4, 0.0, 6.0 ); // 越靠地平线取越模糊的一级，免得远处碎成斑点
    float den = cloudDensity( uv, lod );
    float th = uCsThresh;
    float m = smoothstep( th - 0.02, th + 0.12 + 0.1 * ( 1.0 - hh ), den );
    if ( m > 0.0 ) {
      float thick = smoothstep( th, th + 0.3, den );
#if SKY_Q >= 1
      vec2 sd = normalize( uSunDir.xz + 1e-4 );
      float den2 = cloudDensity( uv + sd * 0.014, lod + 1.0 );
      float lit = clamp( 0.62 + ( den - den2 ) * 9.0 - 0.5 * thick, 0.0, 1.0 );
#else
      float lit = 0.72 - 0.42 * thick;
#endif
      vec3 cc = mix( uCloudShade, mix( uCloudCol, vec3( 1.0 ), 0.25 ), 0.3 + 0.7 * lit );
      // 近太阳的薄边银亮
      cc += mix( uSunCol, vec3( 1.0 ), 0.5 ) * ( 1.0 - thick ) * pow( a, 5.0 ) * 0.9 + uHalo * pow( a, 2.0 ) * 0.08;
      float far = 1.0 - smoothstep( 0.03, 0.35, h );
      cc = mix( cc, hazeC, far * 0.55 );
      m *= smoothstep( 0.13, 0.32, h ); // 太低的地方拉成条纹，交给地平线积云
      c = mix( c, cc, m * uCloudMix );
      occ = max( occ, m * ( 0.4 + 0.6 * thick ) );
    }
  }

  // ── 太阳：光晕（宽、柔）+ 日冕 + 日轮（HDR）。被云挡住时日轮、日冕变暗，光晕留一部分（云被照亮）。──
  float clear = 1.0 - occ * 0.92;
  c += uHalo * ( pow( a, 8.0 ) * 0.2 * ( 1.0 - occ * 0.4 ) + pow( a, 64.0 ) * 0.55 * clear );
  // [气氛] 雪雾把太阳散开：一大团暖白柔光，地平线附近更宽（雾层更厚）。
  if ( uSunHaze > 0.0 ) {
    float lowK = 1.0 - smoothstep( 0.0, 0.45, hp );
    c += uHalo * uSunHaze * ( pow( a, 3.0 ) * ( 0.22 + 0.25 * lowK ) + pow( a, 20.0 ) * 0.6 + pow( a, 160.0 ) * 1.2 * clear );
  }
#if SKY_Q >= 2
  // 很淡的六芒眩光（固定在太阳周围的世界方向上）
  {
    vec3 b1 = normalize( cross( uSunDir, vec3( 0.0, 1.0, 0.0 ) ) );
    vec3 b2 = cross( b1, uSunDir );
    vec3 t = d - uSunDir * sunDot;
    float ang = atan( dot( t, b2 ), dot( t, b1 ) );
    float ray = pow( abs( cos( ang * 3.0 ) ), 60.0 );
    c += uSunCol * ray * pow( a, 900.0 ) * 1.6 * uGlare * uSunDisc * clear;
  }
#endif
  c += uSunCol * pow( a, 600.0 ) * 3.0 * uSunDisc * clear;
  c = mix( c, uSunCol * 24.0 * uSunDisc * clear, smoothstep( 0.99935, 0.99965, sunDot ) * step( 0.001, uSunDisc ) );
  // 地平线以下：雾色渐暗（几乎不会露出来）。
  c = mix( c, uGround, smoothstep( 0.0, -0.12, h ) );
  gl_FragColor = vec4( c, 1.0 );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const skyMats = new Set<THREE.ShaderMaterial>();
const skyQ = (): number => (visQuality() === 'high' ? 2 : visQuality() === 'mid' ? 1 : 0);
onQualityChange(() => {
  for (const m of skyMats) {
    m.defines.SKY_Q = skyQ();
    m.needsUpdate = true;
  }
});

export const makeSkyMaterial = (u: SkyUniforms): THREE.ShaderMaterial => {
  const m = new THREE.ShaderMaterial({
    uniforms: u,
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
    defines: { SKY_Q: skyQ() },
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: true,
    fog: false,
  });
  skyMats.add(m);
  m.addEventListener('dispose', () => skyMats.delete(m));
  return m;
};

/** 天空球：每帧跟着相机走，画在最远处。每帧画之前同步云的参数、风和地面云影。 */
export const makeSkyMesh = (u: SkyUniforms): THREE.Mesh => {
  const geo = new THREE.SphereGeometry(100, 48, 24);
  const mesh = new THREE.Mesh(geo, makeSkyMaterial(u));
  mesh.name = 'look-sky';
  mesh.frustumCulled = false;
  mesh.renderOrder = -100;
  mesh.userData.lookSky = true;
  let lastT = u.uTime.value;
  mesh.onBeforeRender = () => {
    const t = u.uTime.value;
    const dt = Math.min(0.25, Math.max(0, t - lastT));
    lastT = t;
    syncSkyExtras(u, dt, true);
  };
  return mesh;
};

/* ───────── 场景环境贴图 ───────── */

const envCache = new Map<string, THREE.Texture>();
let pmrem: THREE.PMREMGenerator | null = null;

/** 用天空着色器（日轮调暗）生成 PMREM 环境贴图。按 key 缓存。 */
export const buildSkyEnv = (renderer: THREE.WebGLRenderer, key: string, p: LookPreset, sunDir: THREE.Vector3): THREE.Texture => {
  const hit = envCache.get(key);
  if (hit) return hit;
  if (!pmrem) pmrem = new THREE.PMREMGenerator(renderer);
  const u = makeSkyUniforms();
  applySkyPreset(u, p);
  u.uSunDir.value.copy(sunDir);
  u.uSunDisc.value = 0.12 * p.sunDisc;
  syncSkyExtras(u, 0, false); // [天] 云也进环境贴图（车漆、冰面里能看到云）
  u.uCloudMix.value = ENV_CLOUD_MIX;
  const scene = new THREE.Scene();
  const mat = makeSkyMaterial(u);
  mat.depthTest = false;
  const geo = new THREE.SphereGeometry(50, 32, 16);
  scene.add(new THREE.Mesh(geo, mat));
  // 地面：下半球是暗一点的暖灰（地面反光），让车底和车侧下部不会反射出天空。
  const ground = new THREE.Mesh(
    new THREE.CircleGeometry(48, 24).rotateX(-Math.PI / 2).translate(0, -2, 0),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(p.hemiGround).multiplyScalar(0.6), side: THREE.DoubleSide }),
  );
  scene.add(ground);
  const prevTarget = renderer.getRenderTarget();
  const rt = pmrem.fromScene(scene, 0, 0.1, 200);
  renderer.setRenderTarget(prevTarget);
  geo.dispose();
  mat.dispose();
  ground.geometry.dispose();
  (ground.material as THREE.Material).dispose();
  envCache.set(key, rt.texture);
  return rt.texture;
};
