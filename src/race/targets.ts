/**
 * 铜/银/金目标时间。基准是脚本拇指（sim/race.ts 的 pilot 机器人）每台车在每条赛段上原地起步跑一次的成绩，
 * 由 tools/gen-targets.sh 重测生成（改了手感或赛道后重跑）。金牌要比机器人慢不到 3%，银牌 10%，铜牌 20%。
 * 表里没有的车/赛段按赛道的参考圈速估。
 */
import type { TrackDefinition } from '../core/types';

export type Medal = 'gold' | 'silver' | 'bronze' | null;

/** 机器人原地起步一次的成绩（秒）。 */
export const BOT_STAGE_TIME: Record<string, Record<string, number>> = {
  'rally-test': { jifeng: 57.72, shanque: 59.84, xuexian: 56.56, zhiyuan: 61.24, fengniao: 56.09, chisun: 54.41 },
  'alpine-snow': { jifeng: 54.75, shanque: 56.23, xuexian: 51.67, zhiyuan: 58.07, fengniao: 53.10, chisun: 51.42 },
  'sella-ronda': { jifeng: 680.65, shanque: 708.81, xuexian: 673.47, zhiyuan: 733.25, fengniao: 661.99, chisun: 646.62 },
  'brands-touge': { jifeng: 58.13, shanque: 61.59, xuexian: 58.12, zhiyuan: 62.57, fengniao: 56.74, chisun: 55.45 },
  'noris': { jifeng: 37.87, shanque: 41.69, xuexian: 37.97, zhiyuan: 42.31, fengniao: 37.00, chisun: 35.45 },
  'spiel': { jifeng: 63.67, shanque: 67.99, xuexian: 63.93, zhiyuan: 69.03, fengniao: 62.25, chisun: 60.71 },
  'brands': { jifeng: 55.97, shanque: 59.52, xuexian: 56.25, zhiyuan: 60.67, fengniao: 54.60, chisun: 53.32 },
  'buda': { jifeng: 69.39, shanque: 73.09, xuexian: 69.82, zhiyuan: 74.55, fengniao: 67.81, chisun: 66.17 },
  'oscher': { jifeng: 58.23, shanque: 62.07, xuexian: 58.31, zhiyuan: 62.83, fengniao: 57.84, chisun: 56.39 },
};

export const MEDAL_FACTOR = { gold: 1.03, silver: 1.1, bronze: 1.2 } as const;

export interface StageTargets {
  gold: number;
  silver: number;
  bronze: number;
}

const up = (t: number): number => Math.ceil(t * 10) / 10;

/**
 * 表里的基准是次拟真（默认手感）。拟真抓地低、甩尾掉速多，同一个机器人慢约 21%（三条赛段测得 1.20–1.22），
 * 奖牌时间按同样比例放宽，两种手感拿金牌的难度一样。
 */
export const FEEL_PACE: Record<string, number> = { grippy: 1, rally: 1.21 };

export const stageTargets = (track: TrackDefinition, carId: string, feel = 'grippy'): StageTargets => {
  const base = (BOT_STAGE_TIME[track.id]?.[carId] ?? track.referenceLapTime * 1.08) * (FEEL_PACE[feel] ?? 1);
  return { gold: up(base * MEDAL_FACTOR.gold), silver: up(base * MEDAL_FACTOR.silver), bronze: up(base * MEDAL_FACTOR.bronze) };
};

export const medalFor = (time: number, t: StageTargets): Medal => (time <= 0 ? null : time <= t.gold ? 'gold' : time <= t.silver ? 'silver' : time <= t.bronze ? 'bronze' : null);

export const MEDAL_NAME: Record<'gold' | 'silver' | 'bronze', string> = { gold: '金牌', silver: '银牌', bronze: '铜牌' };
