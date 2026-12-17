/**
 * 场景深度图（A 镜头包负责实现；底座是占位版本，texture 为 null）。
 * 读的一方（软粒子、雾、体积光等）在 texture 为 null 时要能退化处理。
 */
import * as THREE from 'three';

export interface SceneDepth {
  texture: THREE.Texture | null;
  near: number;
  far: number;
  resolution: THREE.Vector2;
}

const current: SceneDepth = { texture: null, near: 0.1, far: 1000, resolution: new THREE.Vector2(1, 1) };

export const getSceneDepth = (): SceneDepth => current;

/** 只给 A 包（后期管线）调用。 */
export const setSceneDepth = (d: Partial<SceneDepth>): void => {
  Object.assign(current, d);
};
