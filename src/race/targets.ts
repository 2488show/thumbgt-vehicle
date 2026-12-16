/**
 * 铜/银/金目标时间。基准是脚本拇指（sim/race.ts 的 pilot 机器人）每台车在每条赛段上原地起步跑一次的成绩，
 * 由 tools/gen-targets.sh 重测生成（改了手感或赛道后重跑）。金牌要比机器人慢不到 3%，银牌 10%，铜牌 20%。
 * 表里没有的车/赛段按赛道的参考圈速估。
 */
import type { TrackDefinition } from '../core/types';

export type Medal = 'gold' | 'silver' | 'bronze' | null;

/** 机器人原地起步一次的成绩（秒）。 */
export const BOT_STAGE_TIME: Record<string, Record<string, number>> = {
  'rally-test': { jifeng: 58.13, shanque: 60.45, xuexian: 56.85, zhiyuan: 62.00, fengniao: 56.40, chisun: 54.90 },
  'alpine-snow': { jifeng: 56.70, shanque: 58.32, xuexian: 53.59, zhiyuan: 60.18, fengniao: 55.01, chisun: 53.34 },
  'sella-ronda': { jifeng: 693.15, shanque: 719.77, xuexian: 681.68, zhiyuan: 744.05, fengniao: 672.67, chisun: 656.02 },
  'brands-touge': { jifeng: 59.57, shanque: 62.74, xuexian: 59.52, zhiyuan: 63.51, fengniao: 58.22, chisun: 56.71 },
  'noris': { jifeng: 38.70, shanque: 42.37, xuexian: 38.98, zhiyuan: 42.60, fengniao: 38.03, chisun: 36.82 },
  'spiel': { jifeng: 66.08, shanque: 70.21, xuexian: 66.27, zhiyuan: 71.14, fengniao: 64.82, chisun: 62.42 },
  'brands': { jifeng: 57.32, shanque: 60.02, xuexian: 57.77, zhiyuan: 60.69, fengniao: 56.07, chisun: 54.37 },
  'buda': { jifeng: 71.14, shanque: 74.77, xuexian: 71.37, zhiyuan: 76.20, fengniao: 69.08, chisun: 67.17 },
  'oscher': { jifeng: 59.85, shanque: 63.36, xuexian: 59.60, zhiyuan: 63.93, fengniao: 58.11, chisun: 56.22 },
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
