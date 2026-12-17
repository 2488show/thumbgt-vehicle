/**
 * [收尾] 渲染图层：车漆动态反射（vis/car/surface.ts 的立方体相机）只看第 0 层，
 * 草、蕨、小石头、倒木、路边小物件放在 LAYER_NO_REFL 层：主相机（含阴影，three 按主相机的图层判断投影）、
 * 后视镜、冰面反射都打开这一层，所以画面不变，只是反射里不画这些小东西（128² 的反射里本来就看不出来）。
 */
import type * as THREE from 'three';

export const LAYER_NO_REFL = 3;

/** 把一个物体（连子物体）移到「反射里不画」那一层。 */
export const noReflect = (o: THREE.Object3D): void => {
  o.traverse((c) => c.layers.set(LAYER_NO_REFL));
};

/** 看所有层的相机（主相机、后视镜、冰面反射）。 */
export const seeAllLayers = (cam: THREE.Camera): void => {
  cam.layers.enable(LAYER_NO_REFL);
};
