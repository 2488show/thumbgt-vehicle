/**
 * [光] 每个主题 / 生态区的「光 + 天 + 雾 + 调色」一套数值。颜色是 sRGB 十六进制（和美术说明里的色号一致）。
 *
 * 参考视频的画风：低角度暖阳（15–25°，约 #ffd9a0，强）、天空蓝半球光、远处偏蓝灰、山谷有薄雾、暗部不发黑、对比柔和。
 * 秋林偏暖金，雪林偏冷蓝。
 */

export type LookId = 'autumn' | 'snow' | 'forest' | 'cliff' | 'meadow' | 'alpine' | 'dusk';

export interface LookPreset {
  /* 太阳 */
  sunColor: number;
  /** DirectionalLight 强度（three 的物理光照单位：平地受光 = 反照率 × 强度 × sin(高度角) / π）。 */
  sunIntensity: number;
  /** 太阳高度角（度）。 */
  sunElev: number;
  /* 天光 */
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  /** 场景环境贴图（天空 PMREM）的强度：给标准材质的漫反射天光和反射。 */
  envIntensity: number;
  /* 天空 */
  skyZenith: number;
  skyMid: number;
  skyHorizon: number;
  /** 太阳一侧地平线的暖色。 */
  skyHorizonSun: number;
  sunHalo: number;
  /** 0..1 远处薄云的量。 */
  cloud: number;
  cloudColor: number;
  /* 雾 */
  /** 背阳一侧的雾色（远处偏蓝灰）。 */
  fogColor: number;
  /** 向阳一侧的雾色（逆光时的暖色散射）。 */
  fogSunColor: number;
  /** 0..1 向阳暖雾的量。 */
  fogSun: number;
  /** 距离雾从这里开始（米）。 */
  fogNear: number;
  /** 距离雾的特征距离（米）：near 之后每走这么远，剩下的透明度乘 1/e。 */
  fogScale: number;
  /** 雾最浓到多少（0..1）。 */
  fogMax: number;
  /** 高度雾：浓度（每米），雾层底在车下方 offset 米，往上每 falloff 米浓度降到 1/e。 */
  hfogDensity: number;
  hfogOffset: number;
  hfogFalloff: number;
  /* 调色（在后期里做，线性空间之后的显示空间） */
  exposure: number;
  /** 暗部抬起（RGB），让暗部不发黑、带一点冷色。 */
  lift: [number, number, number];
  /** 亮部增益（RGB）：暖金 / 冷蓝的主色调。 */
  gain: [number, number, number];
  gamma: number;
  saturation: number;
  contrast: number;
  /* 泛光和光柱 */
  bloomThreshold: number;
  bloomStrength: number;
  shafts: number;
  /** 镜头光斑（逆光时）的量。 */
  flare: number;
  vignette: number;
}

const base: LookPreset = {
  sunColor: 0xffd9a0,
  sunIntensity: 6.2,
  sunElev: 20,
  hemiSky: 0xbcd4ee,
  hemiGround: 0x6e5c44,
  hemiIntensity: 1.0,
  envIntensity: 0.5,
  skyZenith: 0x4f84c0,
  skyMid: 0x93b8da,
  skyHorizon: 0xdfe4e6,
  skyHorizonSun: 0xffe2b4,
  sunHalo: 0xffc982,
  cloud: 0.55,
  cloudColor: 0xf6efe6,
  fogColor: 0x9fb2c6,
  fogSunColor: 0xffdcaa,
  fogSun: 0.75,
  fogNear: 18,
  fogScale: 900,
  fogMax: 0.9,
  hfogDensity: 0.007,
  hfogOffset: 4,
  hfogFalloff: 9,
  exposure: 1.0,
  lift: [0.03, 0.03, 0.045],
  gain: [1.0, 1.0, 1.0],
  gamma: 1.0,
  saturation: 1.05,
  contrast: 1.04,
  bloomThreshold: 1.05,
  bloomStrength: 0.32,
  shafts: 0.55,
  flare: 0.45,
  vignette: 0.32,
};

export const LOOKS: Record<LookId, LookPreset> = {
  /** 秋林（起伏试验路 rally-test）：暖金、干燥、逆光有尘雾。参考 v000.5 v003.0 v018.0 v036.0 v042.0 v045.0。 */
  autumn: {
    ...base,
    gain: [1.05, 1.0, 0.9],
    lift: [0.035, 0.03, 0.045],
    saturation: 1.08,
  },
  /** 雪林（阿尔卑斯雪林 alpine-snow）：冷蓝、雪面高光发光、冷白雾。参考 v063.0 v078.0 v087.0。 */
  snow: {
    ...base,
    sunColor: 0xffd8a8,
    sunIntensity: 5.4,
    sunElev: 17,
    hemiSky: 0xc4d8f2,
    hemiGround: 0x8ea3c2,
    hemiIntensity: 1.2,
    envIntensity: 0.6,
    skyZenith: 0x3d70b0,
    skyMid: 0x8fb6de,
    skyHorizon: 0xe4ebf2,
    skyHorizonSun: 0xffe6c6,
    sunHalo: 0xffd4a0,
    cloud: 0.45,
    fogColor: 0xc3d1e2,
    fogSunColor: 0xffe2bf,
    fogSun: 0.6,
    fogNear: 12,
    fogScale: 700,
    hfogDensity: 0.008,
    exposure: 0.88,
    lift: [0.025, 0.035, 0.06],
    gain: [0.96, 1.0, 1.05],
    saturation: 1.0,
    contrast: 1.08,
    bloomThreshold: 0.95,
    bloomStrength: 0.38,
  },
  /** 塞拉隆达长路：森林段（和秋林同一套，稍绿一点）。 */
  forest: {
    ...base,
    gain: [1.04, 1.0, 0.92],
    lift: [0.03, 0.032, 0.045],
  },
  /** 石灰岩崖壁段：更高更冷，空气更通透。 */
  cliff: {
    ...base,
    sunColor: 0xffe0b0,
    sunElev: 23,
    hemiSky: 0xc0d6f0,
    hemiGround: 0x7a7468,
    skyZenith: 0x3f76b6,
    skyMid: 0x8ab3da,
    skyHorizon: 0xdce6ee,
    fogColor: 0xa6b9cc,
    fogScale: 1100,
    hfogDensity: 0.008,
    gain: [1.0, 1.0, 0.97],
    lift: [0.03, 0.035, 0.05],
  },
  /** 阳光草甸段：最亮最暖。 */
  meadow: {
    ...base,
    sunElev: 24,
    sunIntensity: 6.0,
    hemiSky: 0xc6dcf2,
    hemiGround: 0x6a6e3e,
    skyZenith: 0x4a84c4,
    skyMid: 0x9cc2e2,
    fogScale: 1000,
    hfogDensity: 0.009,
    gain: [1.04, 1.0, 0.92],
    saturation: 1.1,
  },
  /** 长路高山雪段：和雪林一致。 */
  alpine: {
    ...base,
    sunColor: 0xffd8a8,
    sunIntensity: 5.4,
    sunElev: 19,
    hemiSky: 0xc4d8f2,
    hemiGround: 0x8ea3c2,
    hemiIntensity: 1.2,
    envIntensity: 0.6,
    skyZenith: 0x4d7db6,
    skyMid: 0x9ec0e0,
    skyHorizon: 0xe4ebf2,
    skyHorizonSun: 0xffe6c6,
    sunHalo: 0xffd4a0,
    fogColor: 0xc3d1e2,
    fogSunColor: 0xffe2bf,
    fogSun: 0.6,
    fogScale: 800,
    hfogDensity: 0.012,
    exposure: 0.92,
    lift: [0.025, 0.035, 0.06],
    gain: [0.96, 1.0, 1.05],
    saturation: 0.97,
    bloomThreshold: 0.95,
    bloomStrength: 0.38,
  },
  /** 平地赛道（黄昏柏油）：保留原来的黄昏色，只换成新的光照管线。 */
  dusk: {
    ...base,
    sunColor: 0xffc98a,
    sunIntensity: 4.6,
    sunElev: 12,
    hemiSky: 0xffd2b0,
    hemiGround: 0x564c6e,
    hemiIntensity: 1.5,
    envIntensity: 0.45,
    skyZenith: 0x2b2a5a,
    skyMid: 0x8a3f7c,
    skyHorizon: 0xf2a070,
    skyHorizonSun: 0xffc65a,
    sunHalo: 0xffb060,
    cloud: 0.3,
    cloudColor: 0xf4b890,
    fogColor: 0xc88a78,
    fogSunColor: 0xffc070,
    fogSun: 0.7,
    fogNear: 60,
    fogScale: 1600,
    hfogDensity: 0.004,
    gain: [1.04, 0.98, 0.94],
    lift: [0.04, 0.025, 0.05],
    saturation: 1.05,
  },
};

/** 赛道主题 / 生态区名字 → 预设。 */
export const lookIdOf = (theme: string, flat = false): LookId => {
  if (theme === 'snow') return 'snow';
  if (theme === 'autumn-dirt' || theme === 'dirt') return 'autumn';
  if (theme === 'forest' || theme === 'cliff' || theme === 'meadow') return theme;
  if (theme === 'alpine' || theme === 'high-snow') return 'alpine';
  if (theme in LOOKS) return theme as LookId;
  return flat ? 'dusk' : 'forest';
};
