/**
 * 路边物品（物品包）：警示带和木桩、反光桩、护栏、弯道牌、原木堆、栅栏、石墙、标志牌、雪地标杆、冰面红旗、
 * 雪林木屋村（木屋、路灯、串灯、栏杆）、起终点门架、红色桁架铁桥、长路的零散木屋和垭口牌。
 *
 * 画法：所有物品共用一个 MeshStandardMaterial（图集，见 atlas.ts），每种物品一个实例化网格（一次绘制），
 * 实例按距离装填（layer.ts）：长路 18 km 也只画镜头附近的。整块的门架和铁桥合成一个网格。
 * 数量乘 visDensity()，显示半径和阴影跟画质档走。无描边。
 *
 * 场景包在 TrackScene / LongHighwayScene 里把旧的路边物品包在 `if (!PROPS_V2)` 里；PROPS_V2 = true 时旧的关掉。
 */
import * as THREE from 'three';
import type { TrackSpline } from '../../../core/track/TrackSpline';
import type { TrackDefinition } from '../../../core/types';
import { getPassSignTex } from '../../RallyMaterials';
import { visDensity, visQuality } from '../quality';
import { UV, getHaloTex, getPropMaterial } from './atlas';
import { InstLayer, HaloLayer } from './layer';
import {
  bulbGeo,
  chaletGeo,
  chevronGeo,
  fencePostGeo,
  iceFlagGeo,
  lampGeo,
  lightPoolGeo,
  logPileGeo,
  railBeamGeo,
  railFenceSpanGeo,
  railPostGeo,
  reflectorPostGeo,
  signGeo,
  snowPoleGeo,
  stakeGeo,
  stoneWallSpanGeo,
  stringPoleGeo,
  stringWireGeo,
  tapeSpanGeo,
  xRailSpanGeo,
  COL,
} from './models';
import { place, type Kind } from './place';
import { noReflect } from '../layers';

export const PROPS_V2 = true;

export interface RoadsideProps {
  group: THREE.Group;
  /** 每帧调用（按镜头位置装填附近的物品）。 */
  update?(dt: number, camPos: THREE.Vector3): void;
  dispose(): void;
  /** 调试 / 报告：各种物品的总数和当前显示的三角形。 */
  stats?(): { kinds: number; instances: number; liveTriangles: number; counts: Record<string, number>; perKind: Record<string, [number, number, number]> };
}

/** 每种物品：几何体工厂、显示半径（米，高画质）、是否投影。 */
interface KindSpec {
  geo: () => THREE.BufferGeometry;
  radius: number;
  shadow: boolean;
  extent?: number;
}

export function buildRoadsideProps(track: TrackSpline, def: TrackDefinition, heightAt: (x: number, z: number) => number): RoadsideProps {
  const group = new THREE.Group();
  group.name = 'roadside-props';
  const q = visQuality();
  const density = visDensity();
  const snowy = (def.environment.theme as string) === 'snow';
  const shadows = q !== 'low';
  // 小件的显示半径随画质档缩短；大件（房子、路灯、门架）始终看得远。
  const near = q === 'high' ? 1 : q === 'mid' ? 0.8 : 0.6;

  const pl = place({ track, def, heightAt, density });

  const specs: Record<Kind, KindSpec> = {
    stake: { geo: stakeGeo, radius: 200 * near, shadow: true },
    tape: { geo: () => tapeSpanGeo(0.09), radius: 240 * near, shadow: true, extent: 8 },
    reflector: { geo: reflectorPostGeo, radius: 260 * near, shadow: true },
    snowPole: { geo: snowPoleGeo, radius: 300 * near, shadow: true },
    iceFlag: { geo: iceFlagGeo, radius: 320 * near, shadow: true },
    railBeam: { geo: railBeamGeo, radius: 400 * near, shadow: true, extent: 6 },
    railPost: { geo: railPostGeo, radius: 220 * near, shadow: true },
    chevL: { geo: () => chevronGeo(true), radius: 360 * near, shadow: true },
    chevR: { geo: () => chevronGeo(false), radius: 360 * near, shadow: true },
    signKm1: { geo: () => signGeo(UV.km[0], 0.5, 0.5, 0.9), radius: 420, shadow: true },
    signKm2: { geo: () => signGeo(UV.km[1], 0.5, 0.5, 0.9), radius: 420, shadow: true },
    signKm3: { geo: () => signGeo(UV.km[2], 0.5, 0.5, 0.9), radius: 420, shadow: true },
    signKm4: { geo: () => signGeo(UV.km[3], 0.5, 0.5, 0.9), radius: 420, shadow: true },
    signSpectator: { geo: () => signGeo(UV.spectator, 0.8, 0.8, 0.9, true), radius: 420, shadow: true },
    signStage: { geo: () => signGeo(UV.stage, 0.9, 0.9, 1.1, true), radius: 420, shadow: true },
    signVillage: { geo: () => signGeo(UV.village, 1.8, 0.9, 1.2, true), radius: 500, shadow: true },
    logBig: { geo: () => logPileGeo(true, snowy), radius: 340 * near, shadow: true },
    logSmall: { geo: () => logPileGeo(false, snowy), radius: 340 * near, shadow: true },
    fenceSpan: { geo: () => railFenceSpanGeo(snowy ? COL.woodGrey : COL.woodFence), radius: 320 * near, shadow: true, extent: 6 },
    fencePost: { geo: () => fencePostGeo(snowy ? COL.woodGrey : COL.woodFence, 1.05, snowy), radius: 260 * near, shadow: true },
    xRail: { geo: () => xRailSpanGeo(snowy), radius: 520, shadow: true, extent: 4 },
    xPost: { geo: () => fencePostGeo(COL.redBrownDark, 1.15, snowy), radius: 520, shadow: true },
    stoneWall: { geo: () => stoneWallSpanGeo(snowy), radius: 320 * near, shadow: true, extent: 3 },
    lamp: { geo: lampGeo, radius: 900, shadow: true },
    stringPole: { geo: stringPoleGeo, radius: 900, shadow: true },
    stringWire: { geo: () => stringWireGeo(0.9), radius: 700, shadow: false, extent: 16 },
    bulb: { geo: bulbGeo, radius: 700, shadow: false },
    chaletA0: { geo: () => chaletGeo(false, 0), radius: 1400, shadow: true, extent: 14 },
    chaletA1: { geo: () => chaletGeo(false, 1), radius: 1400, shadow: true, extent: 14 },
    chaletB0: { geo: () => chaletGeo(true, 0), radius: 1400, shadow: true, extent: 14 },
    chaletB1: { geo: () => chaletGeo(true, 1), radius: 1400, shadow: true, extent: 14 },
    pool: { geo: lightPoolGeo, radius: 600, shadow: false, extent: 10 },
  };

  const mat = getPropMaterial();
  // 路灯下雪地上的暖光斑：加色、不写深度
  const poolMat = new THREE.MeshBasicMaterial({
    map: getHaloTex(),
    color: new THREE.Color(0xffc870).multiplyScalar(0.32),
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  });
  const haloMat = new THREE.PointsMaterial({
    map: getHaloTex(),
    size: 2.2,
    sizeAttenuation: true,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    color: 0xffd9a0,
  });

  const layers: InstLayer[] = [];
  for (const [kind, list] of pl.lists) {
    if (!list.length) continue;
    const sp = specs[kind];
    const layer = new InstLayer(kind, sp.geo(), kind === 'pool' ? poolMat : mat, list, {
      radius: sp.radius,
      castShadow: shadows && sp.shadow,
      receiveShadow: kind !== 'pool' && kind !== 'bulb',
      extent: sp.extent,
      renderOrder: kind === 'pool' ? 1 : 0,
    });
    layers.push(layer);
    // [收尾] 小件（显示半径 < 450 米：标桩、彩带、护栏、木桩、路牌、木堆、石墙）不进车漆动态反射。
    if (sp.radius < 450) noReflect(layer.mesh);
    group.add(layer.mesh);
  }
  const halo = pl.halos.length ? new HaloLayer(pl.halos.map((p) => ({ p, size: 2.2 })), haloMat, 700) : null;
  if (halo) group.add(halo.points);

  // 整块：门架、铁桥
  const solidGeo = pl.solid.triangles ? pl.solid.build() : null;
  if (solidGeo) {
    const m = new THREE.Mesh(solidGeo, mat);
    m.name = 'props:solid';
    m.castShadow = shadows;
    m.receiveShadow = true;
    m.matrixAutoUpdate = false;
    group.add(m);
  }

  // 垭口牌（长路）：各自一张贴图，按距离显示
  const passMeshes: { mesh: THREE.Group; mat: THREE.Material; geo: THREE.BufferGeometry[] }[] = [];
  for (const ps of pl.passSigns) {
    const g = new THREE.Group();
    const face = new THREE.PlaneGeometry(4.4, 1.4);
    const sMat = new THREE.MeshStandardMaterial({ map: getPassSignTex(ps.title, ps.elevM), roughness: 0.55, metalness: 0.05 });
    const fm = new THREE.Mesh(face, sMat);
    // 牌面朝来车（−x），底边离地 1.6 m
    fm.position.set(-0.06, 2.3, 0);
    fm.rotation.y = -Math.PI / 2;
    g.add(fm);
    const back = new THREE.BoxGeometry(0.08, 1.5, 4.5);
    const bm = new THREE.Mesh(back, mat);
    bm.position.set(0, 2.3, 0);
    g.add(bm);
    const postG = new THREE.CylinderGeometry(0.06, 0.07, 3.3, 8);
    for (const z of [-1.6, 1.6]) {
      const pm = new THREE.Mesh(postG, mat);
      pm.position.set(0.06, 1.35, z);
      g.add(pm);
    }
    for (const c of g.children) {
      c.castShadow = shadows;
      c.receiveShadow = true;
    }
    g.position.copy(ps.pos);
    g.rotation.y = ps.yaw;
    g.visible = false;
    group.add(g);
    passMeshes.push({ mesh: g, mat: sMat, geo: [face, back, postG] });
  }
  // 垭口牌背面和立柱用共享材质的白色区：把 uv 指到图集的灰色金属区
  for (const pm of passMeshes)
    for (const g of pm.geo) {
      const uv = g.getAttribute('uv') as THREE.BufferAttribute | undefined;
      if (!uv || g === pm.geo[0]) continue;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, (UV.paintedMetal[0] + UV.paintedMetal[2]) / 2, (UV.paintedMetal[1] + UV.paintedMetal[3]) / 2);
      if (!g.getAttribute('color')) {
        const n = g.getAttribute('position').count;
        const c = new Float32Array(n * 3);
        const col = new THREE.Color(COL.signBack);
        for (let i = 0; i < n; i++) c.set([col.r, col.g, col.b], i * 3);
        g.setAttribute('color', new THREE.BufferAttribute(c, 3));
      }
    }

  /* ── 按镜头位置装填 ── */
  const last = new THREE.Vector3(1e9, 0, 1e9);
  const refill = (p: THREE.Vector3): void => {
    const dx = p.x - last.x;
    const dz = p.z - last.z;
    if (dx * dx + dz * dz < 18 * 18) return;
    last.copy(p);
    for (const l of layers) l.refill(p.x, p.z);
    halo?.refill(p.x, p.z);
    for (const pm of passMeshes) pm.mesh.visible = pm.mesh.position.distanceToSquared(p) < 900 * 900;
  };
  // 车库 / 固定机位时 Game 不调 update：让一个始终在渲染列表里的网格在绘制前按当前镜头装填一次。
  const driver = layers.find((l) => l.total > 0);
  if (driver) {
    driver.mesh.frustumCulled = false;
    driver.alwaysVisible = true;
    driver.mesh.visible = true;
    driver.mesh.onBeforeRender = (_r, _s, cam) => {
      if ((cam as THREE.PerspectiveCamera).isPerspectiveCamera) refill(cam.position);
    };
  }
  // 开局先按起点装一次（第一帧就有东西）
  refill(track.trackToWorld(0, 0, new THREE.Vector3()));

  return {
    group,
    update(_dt: number, camPos: THREE.Vector3): void {
      refill(camPos);
    },
    dispose(): void {
      for (const l of layers) l.dispose();
      halo?.dispose();
      solidGeo?.dispose();
      poolMat.dispose();
      haloMat.dispose();
      for (const pm of passMeshes) {
        pm.mat.dispose();
        for (const g of pm.geo) g.dispose();
      }
    },
    stats() {
      let instances = 0;
      let live = 0;
      const perKind: Record<string, [number, number, number]> = {};
      for (const l of layers) {
        instances += l.total;
        live += l.liveTriangles;
        perKind[l.mesh.name.slice(6)] = [l.total, l.mesh.count, Math.round(l.liveTriangles)];
      }
      return { kinds: layers.length, instances, liveTriangles: live + (solidGeo ? solidGeo.getAttribute('position').count / 3 : 0), counts: pl.counts, perKind };
    },
  };
}
