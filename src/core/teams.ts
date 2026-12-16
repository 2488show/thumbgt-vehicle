/**
 * The grid: six car models, two entries each. A "team" here is one car model (its CarSpec is in core/cars.ts); the two
 * entries of a model differ in paint (first = primary colour, second = secondary colour) and in the driver.
 * Fictional throughout.
 */
import type { DriverDef, TeamDef } from './types';

const team = (id: string, name: string, shortName: string, primaryColor: string, secondaryColor: string, accentColor: string, engineSupplier: string, pitBoxIndex: number): TeamDef => ({
  id,
  name,
  shortName,
  country: 'JP',
  primaryColor,
  secondaryColor,
  accentColor,
  liveryStyle: 'solid',
  engineSupplier,
  performance: { power: 1, aero: 1, reliability: 1, pitCrew: 1 },
  pitBoxIndex,
  carId: id,
});

export const TEAMS: TeamDef[] = [
  team('shanque', '山雀 16', 'SQ16', '#2aa7a0', '#f4efe4', '#d8442a', '1.6 L 直四 自吸 · 前驱', 0),
  team('zhiyuan', '纸鸢 16', 'ZY16', '#8fbf9f', '#2b2e33', '#f4efe4', '1.6 L 直四 自吸 · 后驱', 1),
  team('jifeng', '疾风 20T', 'JF20', '#ee7b22', '#1f4f9c', '#f2e3c2', '2.0 L 直四 涡轮 · 后驱', 2),
  team('fengniao', '蜂鸟 RE', 'FNRE', '#f1c21b', '#f3f0e6', '#2b2e33', '1.3 L 双转子 涡轮 · 后驱', 3),
  team('xuexian', '雪线 4T', 'XX4T', '#eef1f2', '#2b3a5c', '#c8321e', '2.0 L 水平对置 涡轮 · 四驱', 4),
  team('chisun', '赤隼 V6', 'CSV6', '#c8321e', '#6a3d9a', '#f1c21b', '3.2 L V6 自吸 · 中置后驱', 5),
];

const driver = (id: string, name: string, code: string, number: number, teamId: string, country: string, helmet: [string, string, string], skill: [number, number, number, number, number, number], bio: string): DriverDef => ({
  id,
  name,
  code,
  number,
  teamId,
  country,
  helmet,
  skill: { pace: skill[0], consistency: skill[1], aggression: skill[2], racecraft: skill[3], wet: skill[4], defending: skill[5] },
  bio,
});

/** First entry of every model first, so a small grid is one of each car. */
export const DRIVERS: DriverDef[] = [
  driver('sq-a', '陈野', 'CHE', 61, 'shanque', 'CN', ['#2aa7a0', '#141414', '#d8442a'], [0.93, 0.94, 0.7, 0.9, 0.88, 0.86], '带速过弯的信徒，几乎不踩刹车。'),
  driver('zy-a', '早濑 澪', 'MIO', 16, 'zhiyuan', 'JP', ['#8fbf9f', '#f4efe4', '#2b2e33'], [0.96, 0.95, 0.72, 0.95, 0.9, 0.9], '马力不够，就把每一个弯都开成直线。'),
  driver('jf-a', '白川 迅', 'SHI', 20, 'jifeng', 'JP', ['#ee7b22', '#f2e3c2', '#141414'], [0.95, 0.88, 0.9, 0.92, 0.86, 0.84], '山路出身，方向盘永远比车头早半拍。'),
  driver('fn-a', 'Elena Kovač', 'KOV', 7, 'fengniao', 'HR', ['#f1c21b', '#2b2e33', '#f3f0e6'], [0.95, 0.91, 0.82, 0.92, 0.87, 0.86], '只在 7000 转以上换挡，耳朵比转速表准。'),
  driver('xx-a', 'Ingrid Halvorsen', 'HAL', 4, 'xuexian', 'NO', ['#eef1f2', '#c8321e', '#2b3a5c'], [0.94, 0.95, 0.66, 0.93, 0.97, 0.9], '雪地拉力出身，四个轮子一起滑才觉得踏实。'),
  driver('cs-a', 'Luca Ferrante', 'FER', 32, 'chisun', 'IT', ['#c8321e', '#f1c21b', '#141414'], [0.97, 0.9, 0.84, 0.95, 0.85, 0.9], '中置车的钟摆在他手里是节拍器。'),
  driver('sq-b', 'Mira Okafor', 'OKA', 27, 'shanque', 'NG', ['#f4efe4', '#d8442a', '#141414'], [0.89, 0.9, 0.82, 0.86, 0.84, 0.8], '晚刹车，靠松油把车尾甩进弯。'),
  driver('zy-b', '林半夏', 'LIN', 8, 'zhiyuan', 'CN', ['#2b2e33', '#8fbf9f', '#f4efe4'], [0.9, 0.9, 0.78, 0.88, 0.86, 0.82], '轮胎叫得越响，她笑得越开。'),
  driver('jf-b', 'Tomas Reyes', 'REY', 72, 'jifeng', 'ES', ['#1f4f9c', '#f2e3c2', '#f1c21b'], [0.9, 0.86, 0.78, 0.84, 0.8, 0.82], '等涡轮起压的那半秒，他已经在回方向了。'),
  driver('fn-b', '高木 岳', 'TAK', 13, 'fengniao', 'JP', ['#f3f0e6', '#f1c21b', '#2b2e33'], [0.92, 0.89, 0.86, 0.88, 0.84, 0.85], '转子不拖车，所以刹车点比别人晚一个车身。'),
  driver('xx-b', '周砚', 'ZHO', 44, 'xuexian', 'CN', ['#eef1f2', '#2b2e33', '#c8321e'], [0.9, 0.92, 0.74, 0.87, 0.9, 0.88], '起步从不丢位，出弯油门比谁都早。'),
  driver('cs-b', '黑泽 凛', 'KUR', 9, 'chisun', 'JP', ['#6a3d9a', '#c8321e', '#f4efe4'], [0.92, 0.93, 0.72, 0.9, 0.88, 0.92], '线路干净得像尺子画的，从不多打一把方向。'),
];

export const TEAM_BY_ID: Record<string, TeamDef> = Object.fromEntries(TEAMS.map((t) => [t.id, t]));
export const DRIVER_BY_ID: Record<string, DriverDef> = Object.fromEntries(DRIVERS.map((d) => [d.id, d]));

export const driversOfTeam = (teamId: string): DriverDef[] => DRIVERS.filter((d) => d.teamId === teamId);
