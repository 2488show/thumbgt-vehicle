/**
 * 一套植被和石头（几何 + 材质 + 距离分级），按主题建：秋林、雪林。
 * TrackScene 和 LongHighwayScene 共用：两边只负责“往哪儿放”，长什么样都在这里。
 */
import * as THREE from 'three';
import { visQuality } from '../quality';
import { bushGeometry, broadleafGeometry, grassGeometry, leafLitterGeometry, pineGeometry, snowMoundGeometry } from './veg';
import { rockGeometry, slabGeometry } from './rocks';
import { vegMaterial } from './material';
import type { ScatterKind } from './scatter';

/** 种类序号（Scatter.add 的第一个参数）。 */
export const K = {
  pineA: 0,
  pineB: 1,
  larch: 2,
  broad: 3,
  bush: 4,
  grass: 5,
  tallGrass: 6,
  litter: 7,
  rock: 8,
  slab: 9,
  mound: 10,
} as const;

export type KitTheme = 'autumn' | 'snow';

export interface Kit {
  kinds: ScatterKind[];
  /** 各种东西的颜色表（sRGB），放的时候随机挑。 */
  colors: Record<'pine' | 'larch' | 'broad' | 'bush' | 'grass' | 'dryGrass' | 'litter' | 'rock', THREE.Color[]>;
  dispose(): void;
}

const C = (...hex: number[]): THREE.Color[] => hex.map((h) => new THREE.Color(h));

export const buildKit = (theme: KitTheme): Kit => {
  const q = visQuality();
  const snow = theme === 'snow';
  const geos: THREE.BufferGeometry[] = [];
  const G = (g: THREE.BufferGeometry): THREE.BufferGeometry => {
    geos.push(g);
    return g;
  };
  const tiersA = q === 'low' ? 4 : 6;
  const tiersB = q === 'low' ? 4 : 5;
  const pineA = G(pineGeometry({ seed: 11, height: 11.5, radius: 2.7, tiers: tiersA, snow }));
  const pineB = G(pineGeometry({ seed: 23, height: 8.5, radius: 2.4, tiers: tiersB, tips: q === 'low' ? 7 : 8, snow }));
  const pineFar = G(pineGeometry({ seed: 31, height: 11, radius: 2.6, tiers: 3, far: true, snow }));
  const larch = snow ? G(pineGeometry({ seed: 47, height: 10, radius: 2.1, tiers: q === 'low' ? 4 : 6, sparse: true, snow })) : G(pineGeometry({ seed: 47, height: 10, radius: 1.9, tiers: q === 'low' ? 5 : 7, sparse: true }));
  const broad = G(broadleafGeometry(61, 7.5, false, snow));
  const broadFar = G(broadleafGeometry(67, 7.5, true, snow));
  const bush = G(bushGeometry(71, 1.1));
  const grass = G(grassGeometry(81, { blades: q === 'low' ? 7 : 11, height: 0.5, spread: 0.32, width: 0.045, segs: q === 'low' ? 1 : 2 }));
  const tallGrass = G(grassGeometry(83, { blades: q === 'low' ? 7 : 10, height: 1.05, spread: 0.28, width: 0.035, segs: 2 }));
  const litter = G(leafLitterGeometry(91, 1.0, q === 'low' ? 10 : 18));
  const rock = G(rockGeometry(5, 0, snow));
  const slab = G(slabGeometry(9, snow));
  const mound = G(snowMoundGeometry(13));

  const shadowsOn = q !== 'low';
  // [贴图] 树干贴 bark_pine，石头贴 rock，雪堆贴 snow_field（见 ground.ts）
  const treeMat = vegMaterial({ wind: 0.45, windFreq: 0.9, translucency: 0.06, doubleSide: true, bark: true });
  const leafMat = vegMaterial({ wind: 0.55, windFreq: 1.1, translucency: 0.1, bark: true });
  const grassMat = vegMaterial({ doubleSide: true, wind: 0.22, windFreq: 2.1, translucency: 0.12, forceLambert: q !== 'high' });
  const flatMat = vegMaterial({ doubleSide: true });
  const rockMat = vegMaterial({ roughness: 0.95, surfaceTex: 'rock' });
  const moundMat = vegMaterial({ roughness: 0.95, surfaceTex: 'snow' });

  // 距离是高档的值，Scatter 里再按画质档乘 1 / 0.8 / 0.6
  const nearTree = 150;
  const kinds: ScatterKind[] = [];
  kinds[K.pineA] = { near: { geo: pineA, mat: treeMat, range: nearTree, castShadow: shadowsOn }, far: { geo: pineFar, mat: treeMat, range: 4000 } };
  kinds[K.pineB] = { near: { geo: pineB, mat: treeMat, range: nearTree, castShadow: shadowsOn }, far: { geo: pineFar, mat: treeMat, range: 4000 } };
  kinds[K.larch] = { near: { geo: larch, mat: treeMat, range: nearTree, castShadow: shadowsOn }, far: { geo: pineFar, mat: treeMat, range: 4000 } };
  kinds[K.broad] = { near: { geo: broad, mat: leafMat, range: nearTree, castShadow: shadowsOn }, far: { geo: broadFar, mat: leafMat, range: 4000 } };
  kinds[K.bush] = { near: { geo: bush, mat: leafMat, range: 150, castShadow: false } };
  kinds[K.grass] = { near: { geo: grass, mat: grassMat, range: 80, castShadow: false } };
  kinds[K.tallGrass] = { near: { geo: tallGrass, mat: grassMat, range: 95, castShadow: false } };
  kinds[K.litter] = { near: { geo: litter, mat: flatMat, range: 80, castShadow: false } };
  kinds[K.rock] = { near: { geo: rock, mat: rockMat, range: 170, castShadow: shadowsOn } };
  kinds[K.slab] = { near: { geo: slab, mat: rockMat, range: 900, castShadow: shadowsOn } };
  kinds[K.mound] = { near: { geo: mound, mat: moundMat, range: 260, castShadow: false } };

  const colors: Kit['colors'] = snow
    ? {
        pine: C(0x2b4a42, 0x24403a, 0x30524a, 0x203a35, 0x2a4640),
        larch: C(0x34524a, 0x2c4a44),
        broad: C(0x8a8f96, 0x7c8088),
        bush: C(0x6e6a5a, 0x7a705c),
        grass: C(0xb49a5a, 0xa58e58, 0xc2a868),
        dryGrass: C(0xc9a35a, 0xb8924e),
        litter: C(0xb0a080),
        rock: C(0x7f8794, 0x8c94a0, 0x737b88),
      }
    : {
        pine: C(0x3d6656, 0x375f50, 0x315747, 0x436c5c, 0x3a6251, 0x2f5446),
        larch: C(0xd27a2c, 0xe2a843, 0xcf8a32, 0xdc9a3a, 0xc86a2a),
        broad: C(0xd98a32, 0xc8642a, 0xb8502a, 0xd0a040, 0xe09a38, 0xd27a2c),
        bush: C(0x8a8540, 0xa5904a, 0xb8762e, 0x7f7a3a, 0xc08a3a, 0x96803e),
        grass: C(0x8a8540, 0xa5904a, 0x98963f, 0x7d7c38, 0xb0984c),
        dryGrass: C(0xc9994a, 0xd3a656, 0xbc8c44, 0xb99a50),
        litter: C(0xd27a2c, 0xe2a843, 0xb0582a, 0xc89040),
        rock: C(0x8a8278, 0x968c80, 0x7c756c, 0x8f8577),
      };

  return {
    kinds,
    colors,
    dispose(): void {
      for (const g of geos) g.dispose();
    },
  };
};

/** 从颜色表里按随机数挑一个，再按 jitter 抖一点亮度（返回同一个临时对象，用完即弃）。 */
const _tmp = new THREE.Color();
export const pick = (list: THREE.Color[], r: number, jitter = 0.08, r2 = 0.5): THREE.Color => {
  const c = list[Math.min(list.length - 1, Math.floor(r * list.length))];
  const k = 1 + (r2 - 0.5) * 2 * jitter;
  return _tmp.copy(c).multiplyScalar(k);
};
