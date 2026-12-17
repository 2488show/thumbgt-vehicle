/** 最佳成绩（含影子车轨迹）的本机存取。原在 Ghost.ts，报告 9 挪出来；Ghost.ts 照旧导出。 */
import type { StageRun } from '../race/StageDirector';

const KEY = 'thumb-gt.stage.v1';

export interface StageBest extends StageRun {
  /** 每帧 7 个整数：x,y,z（厘米），qx,qy,qz,qw（万分之一）。 */
  frames: number[];
  /** 存下的日期（毫秒）。 */
  at: number;
}

/** 最好成绩按手感分开记：拟真和次拟真的影子车不混在一起（次拟真沿用原来的键，老成绩还在）。 */
const keyOf = (trackId: string, carId: string, feel = 'grippy'): string => `${KEY}:${trackId}:${carId}${feel === 'grippy' ? '' : `:${feel}`}`;

export const loadBest = (trackId: string, carId: string, feel = 'grippy'): StageBest | null => {
  try {
    const raw = localStorage.getItem(keyOf(trackId, carId, feel));
    if (!raw) return null;
    const b = JSON.parse(raw) as StageBest;
    return b && b.time > 0 && Array.isArray(b.frames) && Array.isArray(b.trace) ? b : null;
  } catch {
    return null;
  }
};

export const saveBest = (trackId: string, carId: string, best: StageBest, feel = 'grippy'): boolean => {
  try {
    localStorage.setItem(keyOf(trackId, carId, feel), JSON.stringify(best));
    return true;
  } catch {
    return false;
  }
};

