/**
 * 【临时版本，物品包写的】场景包负责这个文件：秋林砂石的河谷和铁桥位置。
 * 物品包在自己的分支上先用这个临时版本放红色桁架桥；合并时以场景包的版本为准（函数签名保持一致）。
 */
import type { TrackDefinition } from '../../../core/types';
import { SEG_STARTS } from '../../../core/courses';

/** 桥的起止（沿路米数）。只有秋林砂石有：第一段长直道（起步直道）上，长 50 m。 */
export function bridgeSpans(def: TrackDefinition): { s0: number; s1: number }[] {
  if (def.id !== 'rally-test') return [];
  // 第 0 段是 150 m 的起步直道：桥放在 85–135 m（离起终点门架够远，进入山弯之前）。
  void SEG_STARTS;
  return [{ s0: 85, s1: 135 }];
}
