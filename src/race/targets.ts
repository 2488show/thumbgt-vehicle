/**
 * 铜/银/金目标时间。基准是脚本拇指（sim/race.ts 的 pilot 机器人）每台车在每条赛段上原地起步跑一次的成绩，
 * 由 tools/gen-targets.sh 重测生成（改了手感或赛道后重跑）。金牌要比机器人慢不到 3%，银牌 10%，铜牌 20%。
 * 表里没有的车/赛段按赛道的参考圈速估。
 */
import type { TrackDefinition } from '../core/types';

export type Medal = 'gold' | 'silver' | 'bronze' | null;

/** 机器人原地起步一次的成绩（秒）。 */
export const BOT_STAGE_TIME: Record<string, Record<string, number>> = {
  'rally-test': { jifeng: 50.21, shanque: 53.72, xuexian: 50.03, zhiyuan: 54.35, fengniao: 48.81, chisun: 47.47 },
  'snow-test': { jifeng: 58.08, shanque: 59.77, xuexian: 54.29, zhiyuan: 62.28, fengniao: 56.20, chisun: 54.45 },
  'brands-touge': { jifeng: 56.97, shanque: 60.86, xuexian: 57.35, zhiyuan: 62.07, fengniao: 56.42, chisun: 54.37 },
  'noris': { jifeng: 36.24, shanque: 40.88, xuexian: 37.41, zhiyuan: 41.41, fengniao: 35.76, chisun: 34.47 },
  'spiel': { jifeng: 61.95, shanque: 66.54, xuexian: 62.32, zhiyuan: 67.96, fengniao: 61.02, chisun: 59.34 },
  'brands': { jifeng: 59.09, shanque: 60.50, xuexian: 57.59, zhiyuan: 61.52, fengniao: 57.12, chisun: 55.07 },
  'buda': { jifeng: 69.99, shanque: 72.30, xuexian: 69.87, zhiyuan: 74.26, fengniao: 68.53, chisun: 66.97 },
  'oscher': { jifeng: 60.87, shanque: 62.48, xuexian: 59.12, zhiyuan: 63.23, fengniao: 58.22, chisun: 56.46 },
};

export const MEDAL_FACTOR = { gold: 1.03, silver: 1.1, bronze: 1.2 } as const;

export interface StageTargets {
  gold: number;
  silver: number;
  bronze: number;
}

const up = (t: number): number => Math.ceil(t * 10) / 10;

export const stageTargets = (track: TrackDefinition, carId: string): StageTargets => {
  const base = BOT_STAGE_TIME[track.id]?.[carId] ?? track.referenceLapTime * 1.08;
  return { gold: up(base * MEDAL_FACTOR.gold), silver: up(base * MEDAL_FACTOR.silver), bronze: up(base * MEDAL_FACTOR.bronze) };
};

export const medalFor = (time: number, t: StageTargets): Medal => (time <= 0 ? null : time <= t.gold ? 'gold' : time <= t.silver ? 'silver' : time <= t.bronze ? 'bronze' : null);

export const MEDAL_NAME: Record<'gold' | 'silver' | 'bronze', string> = { gold: '金牌', silver: '银牌', bronze: '铜牌' };
