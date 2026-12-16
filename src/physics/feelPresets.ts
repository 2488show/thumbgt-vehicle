/**
 * 手感方案：每个方案是一组完整的调参值（键是 settings.ts 里 TUNABLES 的 id）。
 * 游戏里的“方案切换”按钮按顺序在这些方案之间切换，所有者同一条路连跑几次，直接说哪个好。
 *
 * 归属：方案的内容由工作包甲（手感核心）填写；切换按钮和应用逻辑由工作包丁（界面）实现。
 * 丁只读这个数组，不改里面的数值。甲可以增删方案，但保持这个接口不变。
 */
export interface FeelPreset {
  id: string;
  /** 按钮上显示的短名，例如“甲”“乙”“丙”。 */
  name: string;
  /** 一句话说明这套方案的取向，显示在切换时的提示里。 */
  note: string;
  values: Record<string, number>;
}

export const FEEL_PRESETS: FeelPreset[] = [
  {
    id: 'current',
    name: '现状',
    note: '2026-12-16 的版本：2.2 g 转弯，0.5 g 额外推力，整体速度 1.3 倍',
    values: {
      'arc.grip': 2.2,
      'arc.gripDrift': 0.35,
      'arc.scrub': 0.03,
      'arc.sweetPush': 0.22,
      'arc.thrust': 0.5,
      'arc.entry': 0.84,
      'arc.kb': 110,
      'arc.kd': 16.5,
      'game.timeScale': 1.3,
    },
  },
];
