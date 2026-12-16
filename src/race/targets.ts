/**
 * 铜/银/金目标时间。基准是脚本拇指（sim/race.ts 的 pilot 机器人）每台车在每条赛段上原地起步跑一次的成绩，
 * 由 tools/gen-targets.sh 重测生成（改了手感或赛道后重跑）。金牌要比机器人慢不到 3%，银牌 10%，铜牌 20%。
 * 表里没有的车/赛段按赛道的参考圈速估。
 */
import type { TrackDefinition } from '../core/types';

export type Medal = 'gold' | 'silver' | 'bronze' | null;

/** 机器人原地起步一次的成绩（秒）。 */
export const BOT_STAGE_TIME: Record<string, Record<string, number>> = {
  'rally-test': { jifeng: 56.42, shanque: 58.67, xuexian: 55.40, zhiyuan: 60.05, fengniao: 54.87, chisun: 53.16 },
  'alpine-snow': { jifeng: 53.95, shanque: 55.42, xuexian: 50.79, zhiyuan: 57.32, fengniao: 52.32, chisun: 50.62 },
  'brands-touge': { jifeng: 57.30, shanque: 60.83, xuexian: 57.32, zhiyuan: 61.96, fengniao: 56.17, chisun: 55.28 },
  'noris': { jifeng: 36.66, shanque: 41.07, xuexian: 36.95, zhiyuan: 41.66, fengniao: 35.86, chisun: 34.95 },
  'spiel': { jifeng: 61.87, shanque: 66.49, xuexian: 62.23, zhiyuan: 67.82, fengniao: 60.77, chisun: 59.10 },
  'brands': { jifeng: 55.83, shanque: 58.77, xuexian: 55.81, zhiyuan: 60.77, fengniao: 54.69, chisun: 53.47 },
  'buda': { jifeng: 67.86, shanque: 71.60, xuexian: 67.90, zhiyuan: 73.47, fengniao: 66.38, chisun: 64.99 },
  'oscher': { jifeng: 58.14, shanque: 62.76, xuexian: 58.09, zhiyuan: 64.37, fengniao: 56.77, chisun: 55.02 },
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
