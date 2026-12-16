/**
 * 手感方案：每个方案是一组完整的调参值（键是 settings.ts 里 TUNABLES 的 id）。
 * 游戏里的“方案切换”按钮按顺序在这些方案之间切换，所有者同一条路连跑几次，直接说哪个好。
 *
 * 归属：方案的内容由工作包甲（手感核心）填写；切换按钮和应用逻辑由工作包丁（界面）实现。
 * 丁只读这个数组，不改里面的数值。甲可以增删方案，但保持这个接口不变。
 *
 * 所有方案都跑在同一个内核上（physics/Feel.ts：力经四个轮子落地、没有假推力、发动机曲线决定加速）。
 * 每个方案都写全 arc.* / pilot.* / game.timeScale，切换时不会留下上一个方案的值。
 * 默认值（settings.ts 的滑杆默认）就是“爽感高抓”。
 */
export interface FeelPreset {
  id: string;
  /** 按钮上显示的短名，例如“甲”“乙”“丙”。 */
  name: string;
  /** 一句话说明这套方案的取向，显示在切换时的提示里。 */
  note: string;
  values: Record<string, number>;
}

/** 所有方案共用、不需要比较的值。 */
const COMMON = {
  'pilot.gripZone': 0.55,
  'pilot.driftMax': 0.72,
  'pilot.exitBoost': 1,
  'pilot.edgeHelp': 1,
};

export const FEEL_PRESETS: FeelPreset[] = [
  {
    id: 'current',
    name: '现状',
    note: '接近 12-16 的手感：2.2 g 转弯、整体速度 1.3 倍。假推力已经去掉；侧倾中心提到 0.24 米才不翻',
    values: {
      ...COMMON,
      'arc.grip': 2.2,
      'arc.gripDrift': 0.35,
      'arc.scrub': 0.03,
      'arc.sweetPush': 0.22,
      'arc.entry': 0.84,
      'arc.kb': 110,
      'arc.kd': 17,
      'arc.rollCentre': 0.24,
      'arc.circle': 0.6,
      'game.timeScale': 1.3,
    },
  },
  {
    id: 'rally',
    name: '拟真',
    note: '拉力拟真：柏油 1.3 g、砂石约 0.9 g，真实时间。甩尾掉速多，驱动形式差异最明显',
    values: {
      ...COMMON,
      'arc.grip': 1.3,
      'arc.gripDrift': 0.2,
      'arc.scrub': 0.08,
      'arc.sweetPush': 0.1,
      'arc.entry': 0.9,
      'arc.kb': 80,
      'arc.kd': 15,
      'arc.rollCentre': 0.16,
      'arc.circle': 0.8,
      'game.timeScale': 1,
    },
  },
  {
    id: 'middle',
    name: '中间',
    note: '两者之间：柏油 1.65 g，真实时间',
    values: {
      ...COMMON,
      'arc.grip': 1.65,
      'arc.gripDrift': 0.3,
      'arc.scrub': 0.05,
      'arc.sweetPush': 0.16,
      'arc.entry': 0.87,
      'arc.kb': 85,
      'arc.kd': 15,
      'arc.rollCentre': 0.18,
      'arc.circle': 0.7,
      'game.timeScale': 1,
    },
  },
  {
    id: 'grippy',
    name: '高抓',
    note: '爽感高抓（默认）：柏油 2.1 g，真实时间，侧倾中心 0.21 米防翻',
    values: {
      ...COMMON,
      'arc.grip': 2.1,
      'arc.gripDrift': 0.35,
      'arc.scrub': 0.03,
      'arc.sweetPush': 0.22,
      'arc.entry': 0.84,
      'arc.kb': 90,
      'arc.kd': 16,
      'arc.rollCentre': 0.21,
      'arc.circle': 0.6,
      'game.timeScale': 1,
    },
  },
];
