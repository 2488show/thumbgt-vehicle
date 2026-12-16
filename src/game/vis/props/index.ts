/**
 * 路边物品（场景物品包负责）。占位实现：返回空组，Game.ts 已经接好。
 * 物品包把这里换成真实现；场景包在 TrackScene / LongHighwayScene 里把旧的路边物品包在 `if (!PROPS_V2)` 里，
 * 物品包做好以后把 PROPS_V2 改成 true，旧的就关掉了。
 */
import * as THREE from 'three';
import type { TrackSpline } from '../../../core/track/TrackSpline';
import type { TrackDefinition } from '../../../core/types';

export const PROPS_V2 = false;

export interface RoadsideProps {
  group: THREE.Group;
  /** 每帧调用（路灯闪烁、旗子飘动等），可选。 */
  update?(dt: number, camPos: THREE.Vector3): void;
  dispose(): void;
}

export function buildRoadsideProps(
  _track: TrackSpline,
  _def: TrackDefinition,
  _heightAt: (x: number, z: number) => number,
): RoadsideProps {
  const group = new THREE.Group();
  group.name = 'roadside-props';
  return { group, dispose: () => undefined };
}
