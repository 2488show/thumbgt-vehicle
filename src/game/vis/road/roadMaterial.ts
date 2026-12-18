/**
 * 路面材质（砂石 / 雪 / 冰 / 柏油）：在 MeshStandardMaterial 上用 onBeforeCompile 扩展，光照、阴影、雾、环境贴图都走 three 自己的。
 *
 * 路面几何的 uv 约定（TrackScene / LongHighwayScene 一样）：u 横跨路面 0..1（0 在左边），v = s / 12。
 * 颜色和细节全部按世界坐标取样（两种尺度、旋转错开、再用低频噪声混合），所以看不出贴图重复。
 *
 * 画质档（vis/quality.ts）：
 *   high：两层细节、碎石、落叶、水坑、雪面闪光、冰面平面反射（半分辨率，靠近冰面才画）；
 *   mid ：同上，但冰面只用环境贴图 + 菲涅尔；
 *   low ：一层细节，不画水坑、落叶、闪光。
 *
 * 外部贴图（public/assets/tex，第六轮）：dirt_road、dirt_rut、snow_road、ice、asphalt，只通过 vis/tex.ts 加载。
 * 贴图只当「细节」叠在程序化效果上：颜色用「贴图 / 贴图平均色」的比值去乘程序化颜色（整体色板不变），
 * 法线、粗糙度同理；车辙、碎石、水坑、路边融合、雪面闪光、冰面反射全部保留。
 * 打散重复：世界坐标取样，两种尺度（1 倍、0.37 倍频率）、各自旋转错开，用大尺度噪声决定两层的比例。
 * 加载前 uTexOn = 0，完全是原来的程序化效果；需要的图全部到了才切到 1（不重编译）。
 * 每个材质新增的贴图采样（high / mid / low）：
 *   砂石  6 / 4 / 1（路面颜色×2、法线×2、车辙颜色、车辙法线）
 *   雪    5 / 3 / 1（雪颜色×2、法线×2、粗糙度）；有冰面时 6 / 4 / 2（不用雪粗糙度，换成冰颜色、冰法线）
 *   柏油  5 / 3 / 1（颜色×2、法线×2、粗糙度）
 */
import * as THREE from 'three';
import type { TrackSpline } from '../../../core/track/TrackSpline';
import { onQualityChange, visQuality, type VisQuality } from '../quality';
import { ROAD_NOISE_GLSL } from './glsl';
import { applyCloudShadow } from '../look/cloudShadow';
import { getRoadDetailTex } from './detailTex';
import { IceReflector, buildIceMask, findIceZones } from './iceReflect';
import { isCarReflecting } from '../car/surface';
import { loadTex, onTexReady, type TexKind, type TexName } from '../tex';

export type RoadKind = 'dirt' | 'snow' | 'tarmac';

export interface RoadMaterialOptions {
  /** 用来找冰面段（雪道）。 */
  track?: TrackSpline;
  /** 路宽（米），车辙、边线按它换算。默认 9.5（拉力赛段）。 */
  width?: number;
}

/** 路边草的颜色（和地形包的路肩颜色对齐用，合并时可以改）。sRGB 十六进制。 */
export const ROAD_VERGE = { dirt: [0x8a8540, 0xa5904a], snow: [0xeef3f9, 0xdfe8f3] } as const;

const qLevel = (q: VisQuality): number => (q === 'high' ? 2 : q === 'mid' ? 1 : 0);

/**
 * 每种路面用哪几张外部贴图、铺多大、比值强度。
 * mean 是贴图的线性平均色（Python 按整张图算的），ck 是颜色细节强度，nk 是法线强度（乘在原来的细节法线强度上）。
 */
const TEX_CFG: Record<RoadKind, { main: TexName; second?: TexName; tile: number; mean: [number, number, number]; ck: number; nk: number }> = {
  dirt: { main: 'dirt_road', second: 'dirt_rut', tile: 3.4, mean: [0.4031, 0.153, 0.0599], ck: 1.0, nk: 2.4 },
  snow: { main: 'snow_road', second: 'ice', tile: 4.2, mean: [0.78, 0.8285, 0.88], ck: 0.55, nk: 1.6 },
  tarmac: { main: 'asphalt', tile: 3.0, mean: [0.1703, 0.1762, 0.189], ck: 0.9, nk: 2.0 },
};

type TexSlot = 'uTC' | 'uTN' | 'uTR' | 'uT2C' | 'uT2N';

/** 当前档位需要的贴图（和着色器里的 #if ROAD_Q 对应，改一边要改另一边）。 */
const neededTex = (kind: RoadKind, q: number, ice: boolean): Array<[TexSlot, TexName, TexKind]> => {
  const c = TEX_CFG[kind];
  const out: Array<[TexSlot, TexName, TexKind]> = [['uTC', c.main, 'color']];
  if (kind === 'snow' && ice) out.push(['uT2C', 'ice', 'color']);
  if (q >= 1) {
    out.push(['uTN', c.main, 'normal']);
    if (kind === 'dirt') out.push(['uT2C', 'dirt_rut', 'color']);
  }
  if (q >= 2) {
    if (kind === 'dirt') out.push(['uT2N', 'dirt_rut', 'normal']);
    else if (kind === 'snow' && ice) out.push(['uT2N', 'ice', 'normal']);
    else out.push(['uTR', c.main, 'rough']);
  }
  return out;
};

const VERT_PARS = /* glsl */ `
varying vec2 vRUv; varying vec3 vRW; varying vec3 vRN;
`;

const FRAG_PARS = /* glsl */ `
varying vec2 vRUv; varying vec3 vRW; varying vec3 vRN;
uniform sampler2D uDetail;
uniform float uRoadW;
uniform vec3 uVergeA; uniform vec3 uVergeB;
#ifdef ROAD_DIRT
uniform vec3 uSkyH;   // 水坑倒映的天色（地平线 = 场景雾色）
#endif
#ifdef ROAD_ICE
uniform sampler2D uIce; uniform float uIceLen;
uniform sampler2D uRefl; uniform mat4 uReflMat; uniform float uReflOn; uniform vec2 uReflTexel;
#endif
${ROAD_NOISE_GLSL}
uniform float uTexOn;
uniform sampler2D uTC; uniform sampler2D uTN; uniform sampler2D uTR;   // 主贴图：颜色、法线、粗糙度
uniform sampler2D uT2C; uniform sampler2D uT2N;                         // 第二套：砂石是车辙（dirt_rut），雪是冰（ice）
const mat2 TR1 = mat2(0.92, -0.39, 0.39, 0.92);    // 第一层旋转约 23°
const mat2 TR2 = mat2(0.485, 0.875, -0.875, 0.485); // 第二层旋转约 -61°
/* 两层颜色混合后对比度会下降，按混合比例补回来。 */
float rTexK(float w){ return 1.0 / sqrt(w * w + (1.0 - w) * (1.0 - w)); }
float rRough = 1.0; vec3 rNW = vec3(0.0, 1.0, 0.0); vec3 rEmis = vec3(0.0); float rIce = 0.0; float rPud = 0.0;
/* 车辙：两条高斯沟。x：到路中心的横向距离（米）。返回 (深度 0..1, 对 x 的斜率)。 */
vec2 rRut(float x, float c, float sig){
  float a = (x - c) / sig; float b = (x + c) / sig;
  float ea = exp(-a * a); float eb = exp(-b * b);
  return vec2(ea + eb, (-2.0 * a / sig) * ea + (-2.0 * b / sig) * eb);
}
`;

/** 计算路面的颜色、粗糙度、世界法线，结果放在 rAlb / rRough / rNW / rEmis。 */
const FRAG_MAIN = /* glsl */ `
vec3 rAlb;
{
  vec2 wp = vRW.xz;
  float u = vRUv.x;
  float s = vRUv.y * 12.0;
  float x = (u - 0.5) * uRoadW;                 // 离路中心的横向距离（米，右为正）
  float edgeD = (0.5 - abs(u - 0.5)) * uRoadW;  // 离路边（米）
  float dist = length(cameraPosition - vRW);
  float near = 1.0 - smoothstep(30.0, 110.0, dist);
  vec3 N = normalize(vRN);
  // 横向（u 增大方向）的世界向量：由屏幕导数求切线框架。
  vec3 dp1 = dFdx(vRW); vec3 dp2 = dFdy(vRW);
  vec2 du1 = dFdx(vRUv); vec2 du2 = dFdy(vRUv);
  vec3 T = cross(dp2, N) * du1.x + cross(N, dp1) * du2.x;
  T = length(T) > 1e-8 ? normalize(T - N * dot(T, N)) : vec3(1.0, 0.0, 0.0);

  // 两层细节（3.1 米和 7.3 米、旋转错开），用低频噪声混合，打散重复。
  vec4 d1 = texture2D(uDetail, wp / ROAD_TILE);
  vec2 dn = d1.rg * 2.0 - 1.0;
  float stone = d1.a;
  #if ROAD_Q > 0
    mat2 R = mat2(0.8, -0.6, 0.6, 0.8);
    vec4 d2 = texture2D(uDetail, (R * wp) / (ROAD_TILE * 2.35) + 0.37);
    float mixK = smoothstep(0.3, 0.7, rNoise(wp * 0.19 + 5.0));
    dn = mix(dn, (d2.rg * 2.0 - 1.0) * R, mixK * 0.6) + (d2.rg * 2.0 - 1.0) * R * 0.25;
  #endif
  // ── 外部贴图（世界坐标、两种尺度、旋转错开，大尺度噪声决定比例）──
  vec2 tuA = (TR1 * wp) / TEX_TILE;
  vec2 tuB = (TR2 * wp) / (TEX_TILE / 0.37) + vec2(0.31, 0.73);
  float tw = 0.0;
  vec2 dnP = dn;   // 原来的程序化细节法线（露出来的碎石还用它，保留石块的立体感）
  vec3 tcol = texture2D(uTC, tuA).rgb;
  #if ROAD_Q > 0
    tw = 0.15 + 0.7 * smoothstep(0.25, 0.75, rFbm2(wp * 0.07 + 4.0));
    tcol = mix(tcol, texture2D(uTC, tuB).rgb, tw);
    vec2 tn = (texture2D(uTN, tuA).xy * 2.0 - 1.0) * TR1;
    #if ROAD_Q > 1
      tn = mix(tn, (texture2D(uTN, tuB).xy * 2.0 - 1.0) * TR2, tw);
    #endif
    tn *= rTexK(tw);
    dn = mix(dn, tn * TEX_NK, uTexOn * 0.75);
  #endif
  // 比值：1 = 贴图平均色。离平均的偏差乘 TEX_CK（每种路面自己定强度）。
  vec3 tRatio = 1.0 + (tcol / TEX_MEAN - 1.0) * rTexK(tw) * TEX_CK * uTexOn;
  tRatio = clamp(tRatio, 0.55, 1.5);
  float m1 = rFbm(wp * 0.055);
  float m2 = rFbm2(wp * 0.31 + 2.0);
  float slopeX = 0.0;   // 横向坡度（dh/dx）
  float nk = 0.0;       // 细节法线强度

#if defined(ROAD_DIRT)
  // ── 秋林砂石：赭红土，两条更深更红的车辙，碎石，边缘不规则融进草和落叶，积水坑 ──
  float wob = (rNoise(vec2(s * 0.031, 1.7)) - 0.5) * 1.1;
  vec2 rA = rRut(x - wob, 0.86, 0.26);
  float wob2 = (rNoise(vec2(s * 0.024, 8.3)) - 0.5) * 1.6;
  vec2 rB = rRut(x - wob2, 2.35, 0.32);
  float rut = clamp(rA.x + rB.x * 0.55, 0.0, 1.0);
  slopeX = -(rA.y * 0.03 + rB.y * 0.016);
  vec3 dirtA = rLin(vec3(0.710, 0.450, 0.280));  // ≈#b57347
  vec3 dirtB = rLin(vec3(0.615, 0.380, 0.240));  // ≈#9d613d
  vec3 dirtL = rLin(vec3(0.745, 0.560, 0.400));  // 干的浅色浮土
  vec3 rutC  = rLin(vec3(0.500, 0.265, 0.165));  // 车辙：更深更红
  rAlb = mix(dirtB, dirtA, smoothstep(0.25, 0.75, m1));
  rAlb = mix(rAlb, dirtL, smoothstep(0.55, 0.85, m2) * 0.35 * (1.0 - rut));
  rAlb *= 0.92 + 0.16 * (d1.b - 0.5) * 2.0 * 0.5 + 0.08 * (rNoise(wp * 2.3) - 0.5);
  rAlb = mix(rAlb, rutC, rut * 0.85);
  // 贴图细节。内侧两条车辙（离中心 ±0.86 米）用 dirt_rut：它的两条车辙在 u = 0.289 / 0.711，
  // 间距 0.422 张图 → 贴图横向铺 4.08 米正好对上，并且跟着程序化车辙一起摆动（wob）。
  #if ROAD_Q > 0
    vec2 tR = vec2(0.5 + (x - wob) / 4.08, s / 4.08);
    vec3 rutTex = texture2D(uT2C, tR).rgb / vec3(0.2278, 0.0873, 0.0356);   // 车辙带中心的平均色
    tRatio = mix(tRatio, clamp(1.0 + (rutTex - 1.0) * 0.8 * uTexOn, 0.55, 1.6), clamp(rA.x * 1.2, 0.0, 1.0));
    #if ROAD_Q > 1
      // 车辙贴图的法线（沿路的框架：横向 T、沿路 B）；程序化车辙的坡度相应减一点，免得沟太深。
      vec3 B = cross(dp2, N) * du1.y + cross(N, dp1) * du2.y;
      B = length(B) > 1e-8 ? normalize(B - N * dot(B, N)) : vec3(0.0, 0.0, 1.0);
      vec2 rn = texture2D(uT2N, tR).xy * 2.0 - 1.0;
      vec3 rnW = T * rn.x + B * rn.y;
      dn += vec2(rnW.x, rnW.z) * clamp(rA.x * 1.4, 0.0, 1.0) * 0.45 * uTexOn;
      slopeX += rA.y * 0.012 * uTexOn;
    #endif
  #endif
  rAlb *= tRatio;
  rRough = 0.96 - rut * 0.08;
  nk = 0.55 + 0.25 * (1.0 - rut);
  // 路边：不规则的边，先是一条浅色浮土碎石带，再融进草和落叶。
  float e = edgeD + (rFbm(wp * 0.62) - 0.5) * 1.25 + (rNoise(wp * 3.1) - 0.5) * 0.3;
  float berm = smoothstep(0.2, 0.9, e) * (1.0 - smoothstep(0.9, 2.1, e));
  rAlb = mix(rAlb, dirtL * 1.02, berm * 0.45);
  // 碎石：路中间和路边多，车辙里少（被压实）。
  float dens = clamp(0.08 + 0.22 * (1.0 - rut) + berm * 0.35, 0.0, 1.0) * (0.2 + 0.8 * rNoise(wp * 0.45 + 9.0)) * (1.0 - smoothstep(18.0, 60.0, dist));
  // 每块石头的 A 值是它自己的随机数：A > 1 - 密度 的才露出来（整块出现或消失）。
  float st = smoothstep(1.0 - dens, 1.03 - dens, stone) * step(0.01, stone);
  vec3 stoneC = rLin(mix(vec3(0.27, 0.22, 0.19), vec3(0.52, 0.47, 0.42), step(0.8, fract(stone * 7.3))));
  rAlb = mix(rAlb, stoneC, st * 0.75);
  dn = mix(dn, dnP, st);
  rRough = mix(rRough, 0.78, st);
  nk += st * 0.6;
  float grass = 1.0 - smoothstep(0.05, 0.45, e);
  vec3 gC = mix(uVergeA, uVergeB, smoothstep(0.3, 0.7, rNoise(wp * 0.55 + 3.0)));
  gC *= 0.8 + 0.4 * d1.b;
  #if ROAD_Q > 0
    // 落叶：草上多，路边少量。
    vec3 lc = rCells(wp * 5.5);
    float leafP = mix(0.0, 0.55, grass) + 0.12 * (1.0 - smoothstep(0.4, 2.4, e));
    float leaf = (1.0 - smoothstep(0.16, 0.24, lc.x)) * step(1.0 - leafP, lc.y);
    vec3 leafC = rLin(mix(vec3(0.824, 0.478, 0.173), vec3(0.886, 0.659, 0.263), fract(lc.y * 13.7)));
    leafC = mix(leafC, rLin(vec3(0.55, 0.30, 0.16)), step(0.8, fract(lc.y * 7.1)));
    gC = mix(gC, leafC, leaf);
    rAlb = mix(rAlb, leafC, leaf * (1.0 - grass) * 0.9);
  #endif
  rAlb = mix(rAlb, gC, grass);
  rRough = mix(rRough, 0.92, grass);
  slopeX += grass * 0.0;
  #if ROAD_Q > 0
    // 积水坑：只在一些路段、偏车辙和路中间低处；深色，光滑，平，能反射天空（环境贴图 + 菲涅尔）。
    float pz = smoothstep(0.62, 0.74, rNoise(vec2(s * 0.011, 4.0)));
    float pm = rFbm(wp * 0.16 + 11.0) + rut * 0.16 - grass * 0.5 - (1.0 - smoothstep(1.0, 2.0, edgeD)) * 0.3;
    // [修] 车辙加成会把水坑连成沿车辙的两条长带（宣传片里像两条黑带子）：用 ~2 米的噪声把它打碎成一个个水坑。
    pm -= (1.0 - smoothstep(0.32, 0.62, rNoise(wp * 0.42 + 17.0))) * 0.2;
    pm -= (1.0 - smoothstep(0.42, 0.62, rNoise(vec2(s * 0.16, x * 0.3 + 5.0)))) * 0.35;   // 沿路每 5~8 米断开
    float wet = smoothstep(0.58, 0.66, pm) * pz;
    float pud = smoothstep(0.665, 0.685, pm) * pz;
    rAlb = mix(rAlb, rAlb * 0.55, wet);
    rRough = mix(rRough, 0.45, wet);
    rAlb = mix(rAlb, rLin(vec3(0.20, 0.15, 0.11)), pud);
    rRough = mix(rRough, 0.03, pud);
    rPud = pud;
    nk *= 1.0 - wet * 0.85;
    slopeX *= 1.0 - pud;
    st *= 1.0 - pud;
  #endif

#elif defined(ROAD_SNOW)
  // ── 压实的雪：白，车辙是蓝色阴影，路肩隆起的雪，细微闪光 ──
  float wob = (rNoise(vec2(s * 0.03, 2.9)) - 0.5) * 1.2;
  vec2 rA = rRut(x - wob, 0.86, 0.24);
  float wob2 = (rNoise(vec2(s * 0.022, 6.1)) - 0.5) * 1.8;
  vec2 rB = rRut(x - wob2, 2.3, 0.28);
  float wob3 = (rNoise(vec2(s * 0.05, 9.4)) - 0.5) * 2.0;
  vec2 rC = rRut(x - wob3, 1.5, 0.2);
  float rut = clamp(rA.x + rB.x * 0.6 + rC.x * 0.35, 0.0, 1.0);
  slopeX = -(rA.y * 0.05 + rB.y * 0.03 + rC.y * 0.015);
  vec3 snowA = rLin(vec3(0.914, 0.933, 0.961));  // #e9eef5
  vec3 snowB = rLin(vec3(0.850, 0.885, 0.935));
  vec3 rutC  = rLin(vec3(0.616, 0.702, 0.824));  // #9db3d2
  rAlb = mix(snowB, snowA, smoothstep(0.2, 0.8, m1));
  rAlb *= 0.95 + 0.1 * d1.b;
  rAlb = mix(rAlb, rutC, rut * 0.75);
  rAlb *= tRatio;
  rRough = mix(0.72, 0.42, rut);
  #if ROAD_Q > 1 && !defined(ROAD_ICE)
    rRough *= mix(1.0, texture2D(uTR, tuA).r / 0.821, uTexOn * 0.8);
  #endif
  nk = 0.5 * (1.0 - rut * 0.5);
  // 路肩：隆起、更白的雪，边不规则。
  float e = edgeD + (rFbm(wp * 0.5) - 0.5) * 1.1 + (rNoise(wp * 2.7) - 0.5) * 0.25;
  float bank = 1.0 - smoothstep(0.1, 1.1, e);
  rAlb = mix(rAlb, mix(uVergeA, uVergeB, rNoise(wp * 0.7)), bank);
  slopeX += sign(x) * bank * 0.22;
  rRough = mix(rRough, 0.8, bank);
  #if ROAD_Q > 0
    // 闪光：很小的冰晶，随视角一闪一闪（发光，进轻泛光）。
    vec3 gc = rCells(wp * 26.0);
    vec3 V = normalize(cameraPosition - vRW);
    float flick = fract(gc.y * 91.7 + dot(V, vec3(3.1, 5.7, 2.3)) * 3.0);
    float glint = (1.0 - smoothstep(0.05, 0.11, gc.x)) * step(0.9, gc.y) * step(0.82, flick) * (1.0 - smoothstep(6.0, 28.0, dist));
    rEmis += vec3(1.0, 0.98, 0.93) * glint * 1.6 * (1.0 - rut * 0.7);
  #endif
  #ifdef ROAD_ICE
    // 冰面：沿路遮罩 + 噪声打散边缘；深蓝灰、像镜子，白色裂纹，零星的薄雪。
    vec4 im = texture2D(uIce, vec2(s / uIceLen, 0.5));
    float ice = u < 0.5 ? im.r : im.g;
    ice = smoothstep(0.3, 0.7, ice + (rFbm(wp * 0.33) - 0.5) * 0.6);
    float dust = smoothstep(0.58, 0.8, rFbm(wp * 0.45 + 3.0)) * 0.8 + (1.0 - smoothstep(0.6, 1.8, e)) ;
    dust = clamp(dust, 0.0, 1.0);
    vec3 cr = rCells(wp * 0.8);
    float crack = (1.0 - smoothstep(0.0, 0.018, cr.z)) * step(0.55, cr.y) * near * smoothstep(0.3, 0.6, rNoise(wp * 0.25 + 1.3));
    vec3 iceC = rLin(vec3(0.38, 0.47, 0.58));
    // 冰贴图（一层，5.3 米，旋转错开）：冰下的明暗、气泡和白色裂纹。
    vec2 tI = (TR2 * wp) / 5.3 + vec2(0.17, 0.41);
    vec3 iceTex = texture2D(uT2C, tI).rgb / vec3(0.208, 0.3159, 0.4682);
    float iceHi = max(dot(iceTex, vec3(0.3, 0.4, 0.3)) - 1.15, 0.0) * uTexOn;   // 白色裂纹 / 划痕
    iceC *= clamp(1.0 + (iceTex - 1.0) * 1.0 * uTexOn, 0.6, 2.2);
    iceC = mix(iceC, rLin(vec3(0.80, 0.87, 0.95)), crack * 0.5);
    rIce = ice * (1.0 - dust);
    rAlb = mix(rAlb, iceC, rIce);
    rRough = mix(rRough, mix(0.03, 0.35, max(crack, clamp(iceHi * 1.5, 0.0, 1.0))), rIce);
    nk *= 1.0 - rIce * 0.9;
    #if ROAD_Q > 1
      // 冰的法线很轻：只让倒影有一点起伏（反射取样按法线偏移）。
      vec2 iN = (texture2D(uT2N, tI).xy * 2.0 - 1.0) * TR2;
      dn += iN * rIce * 0.5 * uTexOn;
      nk = max(nk, rIce * 0.35 * uTexOn);
    #endif
    slopeX *= 1.0 - rIce;
  #endif

#else
  // ── 柏油（塞拉隆达悬崖段）：灰色细颗粒，补丁，轮迹略深，白边线，中间虚线 ──
  vec3 tA = rLin(vec3(0.36, 0.37, 0.39));
  vec3 tB = rLin(vec3(0.30, 0.31, 0.33));
  rAlb = mix(tB, tA, smoothstep(0.3, 0.7, m1));
  // 补丁（修补过的深色块）。
  float patchN = rNoise(floor(wp / 3.0) * 1.7 + 0.5);
  rAlb *= mix(1.0, 0.82, step(0.86, patchN) * step(0.5, rNoise(wp * 0.3)));
  rAlb = mix(rAlb, rLin(vec3(0.58, 0.57, 0.55)), smoothstep(0.1, 0.5, stone) * mix(0.55, 0.2, uTexOn));
  rAlb *= tRatio;
  float lane = abs(abs(x) - uRoadW * 0.25);
  float polish = exp(-pow(lane / 0.5, 2.0)) * 0.6 + exp(-pow((abs(x) - uRoadW * 0.25 - 0.8) / 0.4, 2.0)) * 0.4;
  rAlb *= 1.0 - polish * 0.12;
  rRough = 0.82 - polish * 0.12;
  #if ROAD_Q > 1
    rRough *= mix(1.0, texture2D(uTR, tuA).r / 0.794, uTexOn);
  #endif
  nk = 0.35;
  // 白边线（有磨损）和中间虚线。
  float wear = smoothstep(0.25, 0.6, rFbm(wp * 1.7));
  float edgeLine = (1.0 - smoothstep(0.0, 0.02, abs(edgeD - 0.42) - 0.07)) * wear;
  float dash = (1.0 - smoothstep(0.0, 0.02, abs(x) - 0.06)) * step(fract(s / 9.0), 0.45) * wear;
  vec3 lineC = mix(rLin(vec3(0.86, 0.85, 0.82)), rLin(vec3(0.89, 0.83, 0.60)), step(uRoadW * 0.4, edgeD));
  rAlb = mix(rAlb, lineC, max(edgeLine, dash));
  rRough = mix(rRough, 0.6, max(edgeLine, dash));
  // 外缘一圈碎石路肩，融进草。
  float e = edgeD + (rFbm(wp * 0.7) - 0.5) * 0.35;
  float sh = 1.0 - smoothstep(0.08, 0.3, e);
  rAlb = mix(rAlb, mix(rLin(vec3(0.45, 0.42, 0.37)), uVergeA, 1.0 - smoothstep(-0.1, 0.0, e)), sh);
#endif

  // 法线：车辙 / 路肩的横向坡 + 世界坐标细节（只在近处，远处由 mip 平均掉）。
  vec3 nW = N - T * slopeX;
  nW += vec3(dn.x, 0.0, dn.y) * nk * mix(0.25, 1.0, near);
  rNW = normalize(nW);
}
diffuseColor.rgb *= rAlb;
`;

const FRAG_EMIS = /* glsl */ `
totalEmissiveRadiance += rEmis;
#ifdef ROAD_DIRT
// [修] 积水坑要倒映天空：只靠环境贴图（强度 0.5、正视时菲涅尔 4%）在追车视角下整片发黑，看起来像沥青带子。
// 这里补一个便宜的天空倒影（地平线 = 雾色，往上偏蓝），菲涅尔下限抬到 0.2（有泥的水面 + 卡通风格）。
if (rPud > 0.01) {
  vec3 Vv = normalize(cameraPosition - vRW);
  float ndv = clamp(dot(rNW, Vv), 0.0, 1.0);
  float F = mix(0.2, 0.85, pow(1.0 - ndv, 4.0));
  vec3 Rr = reflect(-Vv, rNW);
  vec3 sky = mix(uSkyH, uSkyH * vec3(0.6, 0.78, 1.08), smoothstep(0.0, 0.7, Rr.y));
  totalEmissiveRadiance += sky * F * rPud * 0.85;
  diffuseColor.rgb *= 1.0 - F * rPud * 0.6;
}
#endif
#ifdef ROAD_ICE
if (uReflOn > 0.5 && rIce > 0.01) {
  vec3 Vv = normalize(cameraPosition - vRW);
  float ndv = clamp(dot(rNW, Vv), 0.0, 1.0);
  float F = mix(0.45, 1.0, pow(1.0 - ndv, 3.0));
  vec4 rp = uReflMat * vec4(vRW + vec3(rNW.x, 0.0, rNW.z) * 0.15, 1.0);
  // 5 点取样，反射略柔（参考视频里的冰面倒影也是软的），也盖住半分辨率的锯齿。
  vec2 ruv = rp.xy / rp.w;
  vec2 tx = uReflTexel * 1.6;
  vec3 refl = texture2D(uRefl, ruv).rgb * 0.4
    + (texture2D(uRefl, ruv + vec2(tx.x, tx.y)).rgb + texture2D(uRefl, ruv + vec2(-tx.x, tx.y)).rgb
    + texture2D(uRefl, ruv + vec2(tx.x, -tx.y)).rgb + texture2D(uRefl, ruv - tx).rgb) * 0.15;
  totalEmissiveRadiance += refl * F * rIce * 0.85;
  diffuseColor.rgb *= 1.0 - F * rIce * 0.6;
}
#endif
`;

export const makeRoadMaterial = (kind: RoadKind, opts: RoadMaterialOptions = {}): THREE.MeshStandardMaterial => {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 });
  const detail = getRoadDetailTex(kind === 'dirt' ? 'gravel' : kind);
  const verge = kind === 'snow' ? ROAD_VERGE.snow : ROAD_VERGE.dirt;
  const uniforms: Record<string, THREE.IUniform> = {
    uDetail: { value: detail },
    uRoadW: { value: opts.width ?? 9.5 },
    uVergeA: { value: new THREE.Color(verge[0]) },
    uVergeB: { value: new THREE.Color(verge[1]) },
    uTexOn: { value: 0 },
    uTC: { value: null },
    uTN: { value: null },
    uTR: { value: null },
    uT2C: { value: null },
    uT2N: { value: null },
  };
  const tc = TEX_CFG[kind];
  const f = (n: number): string => n.toFixed(4);
  const defines: Record<string, string | number> = {
    ROAD_Q: qLevel(visQuality()),
    ROAD_TILE: kind === 'tarmac' ? '2.2' : kind === 'snow' ? '3.6' : '3.1',
    TEX_TILE: f(tc.tile),
    TEX_MEAN: `vec3(${tc.mean.map(f).join(', ')})`,
    TEX_CK: f(tc.ck),
    TEX_NK: f(tc.nk),
  };
  defines[kind === 'dirt' ? 'ROAD_DIRT' : kind === 'snow' ? 'ROAD_SNOW' : 'ROAD_TARMAC'] = '';

  let reflector: IceReflector | null = null;
  let iceTex: THREE.DataTexture | null = null;
  if (kind === 'snow' && opts.track) {
    const mask = buildIceMask(opts.track);
    if (mask.any) {
      iceTex = mask.tex;
      defines.ROAD_ICE = '';
      reflector = new IceReflector(findIceZones(opts.track), 0.6);
      uniforms.uIce = { value: iceTex };
      uniforms.uIceLen = { value: opts.track.length };
      uniforms.uRefl = { value: reflector.target.texture };
      uniforms.uReflMat = { value: reflector.textureMatrix };
      uniforms.uReflOn = { value: 0 };
      uniforms.uReflTexel = { value: new THREE.Vector2(1 / 512, 1 / 512) };
      const refl = reflector;
      mat.onBeforeRender = (renderer, scene, camera, _geo, object) => {
        // [性能 9] 车漆反射的立方体面里不再为冰面另画一遍整个场景（128² 的模糊反射里看不出区别，用环境贴图）。
        if (visQuality() !== 'high' || isCarReflecting()) {
          uniforms.uReflOn.value = 0;
          return;
        }
        refl.update(renderer, scene, camera, object);
        uniforms.uReflOn.value = refl.on;
        (uniforms.uReflTexel.value as THREE.Vector2).set(1 / refl.target.width, 1 / refl.target.height);
      };
    } else mask.tex.dispose();
  }
  if (kind === 'dirt') {
    const skyH = new THREE.Color(0.75, 0.8, 0.86);
    uniforms.uSkyH = { value: skyH };
    mat.onBeforeRender = (_r, scene) => {
      const fog = scene.fog as THREE.Fog | THREE.FogExp2 | null;
      if (fog) skyH.copy(fog.color);
    };
  }
  mat.defines = defines;

  // 外部贴图：只加载当前档位要用的；全部到了才把 uTexOn 置 1（之前是原来的程序化效果）。
  const hasIce = iceTex !== null;
  const ready = new Set<string>();
  const asked = new Set<string>();
  let disposed = false;
  const refreshTex = (): void => {
    const need = neededTex(kind, defines.ROAD_Q as number, hasIce);
    for (const [slot, name, tk] of need) {
      const key = `${name}_${tk}`;
      uniforms[slot].value = loadTex(name, tk);
      if (!asked.has(key)) {
        asked.add(key);
        onTexReady(name, tk, () => {
          ready.add(key);
          if (!disposed) refreshTex();
        });
      }
    }
    uniforms.uTexOn.value = need.every(([, n, k]) => ready.has(`${n}_${k}`)) ? 1 : 0;
  };
  refreshTex();
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>\n${VERT_PARS}`)
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>\n vRUv = uv; vRW = (modelMatrix * vec4(transformed, 1.0)).xyz; vRN = normalize(mat3(modelMatrix) * objectNormal);`,
      );
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAG_PARS}`)
      .replace('#include <map_fragment>', `#include <map_fragment>\n${FRAG_MAIN}`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = rRough;')
      .replace('#include <normal_fragment_maps>', 'normal = normalize((viewMatrix * vec4(rNW, 0.0)).xyz);')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${FRAG_EMIS}`);
  };
  mat.customProgramCacheKey = () => `road-${kind}-${defines.ROAD_Q}-${iceTex ? 1 : 0}`;
  applyCloudShadow(mat); // [收尾] 地面云影（E 包）
  const off = onQualityChange((q) => {
    defines.ROAD_Q = qLevel(q);
    refreshTex();
    mat.needsUpdate = true;
  });
  mat.addEventListener('dispose', () => {
    off();
    disposed = true;
    reflector?.dispose();
    iceTex?.dispose();
  });
  return mat;
};
