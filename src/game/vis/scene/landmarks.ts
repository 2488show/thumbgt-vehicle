/**
 * 地标：景包和物品包对齐用的几段路。
 * - bridgeSpans：秋林砂石起步直道上过河的那一段（景包把两边地形下切成河谷、谷底放水面；物品包在这段放红色桁架桥）。
 * - riverSpec：那条河的走向（从西边山里流下来，穿过桥下，汇进环线里面的小湖）。
 * - villageGuessSpans：雪图木屋村的路段（物品包的 villageSpans 合并前的占位，景包在这一段把两侧地形放平）。
 * - iceSpans：冰面路段（按 TrackSpline.looseSurfaceAt 算）。
 */
import * as THREE from 'three';
import type { TrackDefinition } from '../../../core/types';
import type { TrackSpline } from '../../../core/track/TrackSpline';
import type { RiverSpec } from './water';

export interface Span {
  s0: number;
  s1: number;
}

/** 桥的起止 s（米）。秋林砂石：起步直道 62–112 米（长 50 米，路是直的、平的）。 */
export const bridgeSpans = (def: TrackDefinition): Span[] => {
  if (def.id === 'rally-test') return [{ s0: 62, s1: 112 }];
  return [];
};

/**
 * 河。秋林砂石的起步直道沿 +z（x≈0），所以河大致沿 x 走：从西边（-x）的山谷流来，过桥（z≈87），
 * 汇进环线内侧（x≈100）的小湖。河面比路面低约 6 米。
 */
export const riverSpec = (def: TrackDefinition): RiverSpec | null => {
  if (def.id !== 'rally-test') return null;
  return {
    path: [
      new THREE.Vector2(-760, 20),
      new THREE.Vector2(-520, 70),
      new THREE.Vector2(-330, 118),
      new THREE.Vector2(-170, 74),
      new THREE.Vector2(-70, 92),
      new THREE.Vector2(0, 87),
      new THREE.Vector2(48, 91),
      new THREE.Vector2(86, 100),
      new THREE.Vector2(112, 104),
    ],
    widths: [26, 22, 20, 18, 16, 15, 17, 44, 52],
    level: -6,
  };
};

/** 雪图木屋村（占位，合并时换成物品包 src/game/vis/props/landmarks.ts 的 villageSpans）：起步直道。 */
export const villageGuessSpans = (def: TrackDefinition): Span[] => {
  if (def.id === 'alpine-snow') return [{ s0: 8, s1: 170 }];
  return [];
};

/** 冰面路段（路中心是冰的 s 区间）。 */
export const iceSpans = (track: TrackSpline): Span[] => {
  const out: Span[] = [];
  let cur: Span | null = null;
  for (let s = 0; s < track.length; s += 2) {
    const ice = track.looseSurfaceAt(s, 0) === 'ice';
    if (ice && !cur) cur = { s0: s, s1: s };
    if (ice && cur) cur.s1 = s;
    if (!ice && cur) {
      out.push(cur);
      cur = null;
    }
  }
  if (cur) out.push(cur);
  return out;
};

/** s 是否落在某段里（环线，带余量）。 */
export const inSpans = (spans: Span[], s: number, margin = 0, length = Infinity): boolean => {
  for (const sp of spans) {
    if (s >= sp.s0 - margin && s <= sp.s1 + margin) return true;
    if (length < Infinity && (s + length >= sp.s0 - margin && s + length <= sp.s1 + margin)) return true;
    if (length < Infinity && (s - length >= sp.s0 - margin && s - length <= sp.s1 + margin)) return true;
  }
  return false;
};
