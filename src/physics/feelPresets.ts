/**
 * 手感方案：每个方案是一组完整的调参值（键是 settings.ts 里 TUNABLES 的 id）。
 * 游戏里的“方案切换”按钮按顺序在这些方案之间切换，所有者同一条路连跑几次，直接说哪个好。
 *
 * 归属：方案的内容由工作包甲（手感核心）填写；切换按钮和应用逻辑由工作包丁（界面）实现。
 * 丁只读这个数组，不改里面的数值。甲可以增删方案，但保持这个接口不变。
 *
 * 所有方案都跑在同一个内核上（physics/Feel.ts：力经四个轮子落地、没有假推力、发动机曲线决定加速）。
 * 每个方案都写全 arc.* / pilot.* / game.timeScale，切换时不会留下上一个方案的值。
 * 只留两套：拟真、次拟真（默认，id 仍是 'grippy'，老存档不受影响）。默认值（settings.ts 的滑杆默认）就是次拟真。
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
    id: 'rally',
    name: '拟真',
    note: '贴近真车：砂石上抓地少、甩尾掉速多，前驱、后驱、四驱差别最明显。要提前刹、用油门把车尾控住',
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
    id: 'grippy',
    name: '次拟真',
    note: '逼近现实（默认）：同一套真车物理，抓地和出弯推力放宽一档，甩起来更顺、更容易连着漂',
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
