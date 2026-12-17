/**
 * 一套植被和石头（几何 + 材质 + 距离分级），按主题建：秋林、雪林。
 * TrackScene 和 LongHighwayScene 共用：两边只负责“往哪儿放”，长什么样都在这里。
 */
import * as THREE from 'three';
import { visQuality } from '../quality';
import { bushGeometry, broadleafGeometry, fernGeometry, grassGeometry, leafLitterGeometry, logGeometry, pineGeometry, snowMoundGeometry } from './veg';
import { rockGeometry, slabGeometry } from './rocks';
import { VEG_TUNE, vegDepthMaterial, vegMaterial } from './material';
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
  /** [植被] 蕨。 */
  fern: 11,
  /** [植被] 倒木。 */
  log: 12,
} as const;

export type KitTheme = 'autumn' | 'snow';

export interface Kit {
  kinds: ScatterKind[];
  /** 各种东西的颜色表（sRGB），放的时候随机挑。 */
  colors: Record<'pine' | 'larch' | 'broad' | 'bush' | 'grass' | 'dryGrass' | 'litter' | 'rock' | 'fern', THREE.Color[]>;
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
  // [植被] 针叶卡片簇：画质档决定层数、每层枝条卡片数、卡片分段
  const hi = q === 'high';
  const lo = q === 'low';
  const tiersA = lo ? 4 : hi ? 7 : 6;
  const tiersB = lo ? 4 : hi ? 6 : 5;
  const br = lo ? 6 : hi ? 9 : 8;
  const segs = lo ? 1 : 2;
  const pineA = G(pineGeometry({ seed: 11, height: 11.5, radius: 2.9, tiers: tiersA, branches: br, segs, snow }));
  const pineB = G(pineGeometry({ seed: 23, height: 8.5, radius: 2.6, tiers: tiersB, branches: br - 1, segs, snow }));
  const pineFar = G(pineGeometry({ seed: 31, height: 11, radius: 2.8, tiers: lo ? 3 : 4, branches: 5, far: true, snow }));
  const larch = snow
    ? G(pineGeometry({ seed: 47, height: 10, radius: 2.3, tiers: lo ? 4 : 6, branches: br - 1, segs, sparse: true, snow }))
    : G(pineGeometry({ seed: 47, height: 10.5, radius: 1.9, tiers: lo ? 5 : 8, branches: br - 2, segs, sparse: true }));
  const broad = G(broadleafGeometry(61, 7.5, false));
  const broadFar = G(broadleafGeometry(67, 7.5, true));
  const bush = G(bushGeometry(71, 1.1, lo));
  const grass = G(grassGeometry(81, { cards: lo ? 2 : hi ? 4 : 3, height: 0.62, width: 0.75, segs: lo ? 1 : 2 }));
  const tallGrass = G(grassGeometry(83, { cards: lo ? 2 : 3, height: 1.15, width: 0.55, segs: 2, lean: 0.35 }));
  const litter = G(leafLitterGeometry(91, 1.0, lo ? 10 : 18));
  const rock = G(rockGeometry(5, 0, snow));
  const slab = G(slabGeometry(9, snow));
  const mound = G(snowMoundGeometry(13));
  const fern = G(fernGeometry(101, 0.85, lo ? 5 : 7));
  const log = G(logGeometry(111));

  const shadowsOn = q !== 'low';
  const bl = VEG_TUNE.backlight;
  // 草、蕨缩进地里的距离跟 Scatter 的画质档距离系数一致（high 1 / mid 0.8 / low 0.6）
  const fk = hi ? 1 : lo ? 0.6 : 0.8;
  // [贴图] 树干贴 bark_pine，石头贴 rock，雪堆贴 snow_field（见 ground.ts）
  // [植被] 树、叶、草、蕨是卡片材质（图集透明测试 + 球面法线 + 背光透射），雪林松树加积雪
  const treeMat = vegMaterial({ wind: 0.45, windFreq: 0.9, translucency: 0.05, doubleSide: true, bark: true, cards: true, backlight: bl, snow });
  const leafMat = vegMaterial({ wind: 0.55, windFreq: 1.1, translucency: 0.07, doubleSide: true, bark: true, cards: true, backlight: bl * 1.2 });
  const grassMat = vegMaterial({ doubleSide: true, wind: 0.22, windFreq: 2.1, translucency: 0.1, forceLambert: q !== 'high', cards: true, backlight: bl * 0.5, fade: [55 * fk, 80 * fk] });
  const fernMat = vegMaterial({ doubleSide: true, wind: 0.15, windFreq: 1.6, translucency: 0.08, forceLambert: q !== 'high', cards: true, backlight: bl * 0.8, fade: [60 * fk, 85 * fk] });
  const flatMat = vegMaterial({ doubleSide: true });
  const logMat = vegMaterial({ bark: true, roughness: 0.95 });
  const rockMat = vegMaterial({ roughness: 0.95, surfaceTex: 'rock' });
  const moundMat = vegMaterial({ roughness: 0.95, surfaceTex: 'snow' });
  const treeDepth = vegDepthMaterial(0.45, 0.9);
  const leafDepth = vegDepthMaterial(0.55, 1.1);

  // 距离是高档的值，Scatter 里再按画质档乘 1 / 0.8 / 0.6
  const nearTree = 150;
  const kinds: ScatterKind[] = [];
  const tree = (geo: THREE.BufferGeometry, mat: THREE.Material, depth: THREE.Material, farGeo: THREE.BufferGeometry): ScatterKind => ({
    near: { geo, mat, range: nearTree, castShadow: shadowsOn, depthMat: depth },
    far: { geo: farGeo, mat, range: 4000, depthMat: depth },
  });
  kinds[K.pineA] = tree(pineA, treeMat, treeDepth, pineFar);
  kinds[K.pineB] = tree(pineB, treeMat, treeDepth, pineFar);
  kinds[K.larch] = tree(larch, treeMat, treeDepth, pineFar);
  kinds[K.broad] = tree(broad, leafMat, leafDepth, broadFar);
  kinds[K.bush] = { near: { geo: bush, mat: leafMat, range: 150, castShadow: false } };
  // 草、蕨按距离缩进地里（材质 fade），格子范围略大于缩完的距离
  kinds[K.grass] = { near: { geo: grass, mat: grassMat, range: 85, castShadow: false } };
  kinds[K.tallGrass] = { near: { geo: tallGrass, mat: grassMat, range: 95, castShadow: false } };
  kinds[K.litter] = { near: { geo: litter, mat: flatMat, range: 80, castShadow: false } };
  kinds[K.rock] = { near: { geo: rock, mat: rockMat, range: 170, castShadow: shadowsOn } };
  kinds[K.slab] = { near: { geo: slab, mat: rockMat, range: 900, castShadow: shadowsOn } };
  kinds[K.mound] = { near: { geo: mound, mat: moundMat, range: 260, castShadow: false } };
  kinds[K.fern] = { near: { geo: fern, mat: fernMat, range: 90, castShadow: false } };
  kinds[K.log] = { near: { geo: log, mat: logMat, range: 140, castShadow: shadowsOn } };

  const colors: Kit['colors'] = snow
    ? {
        pine: C(0x33554c, 0x2c4c44, 0x385a52, 0x28463f, 0x31524a),
        larch: C(0x34524a, 0x2c4a44),
        broad: C(0x8a8f96, 0x7c8088),
        bush: C(0x6e6a5a, 0x7a705c),
        grass: C(0xa08f62, 0x96875c, 0xaa9868),
        dryGrass: C(0xa8905c, 0x9a8454),
        litter: C(0xb0a080),
        rock: C(0x7f8794, 0x8c94a0, 0x737b88),
        fern: C(0x8a7f5a, 0x7d7656),
      }
    : {
        pine: C(0x4a6c5e, 0x456757, 0x3e5f52, 0x527463, 0x48695b, 0x3a5a4d),
        larch: C(0xc87a34, 0xd49e4a, 0xc48638, 0xcc9442, 0xbc6c30),
        broad: C(0xd98a32, 0xc8642a, 0xb8502a, 0xd0a040, 0xe09a38, 0xd27a2c),
        bush: C(0x8a8540, 0xa5904a, 0xb8762e, 0x7f7a3a, 0xc08a3a, 0x96803e),
        grass: C(0x6f7a46, 0x7f8250, 0x748448, 0x62703e, 0x86864e),
        dryGrass: C(0x9c8a56, 0x8e8450, 0xa6925c, 0x868048, 0x968050),
        litter: C(0xd27a2c, 0xe2a843, 0xb0582a, 0xc89040),
        rock: C(0x8a8278, 0x968c80, 0x7c756c, 0x8f8577),
        fern: C(0x7f8a3e, 0x96903f, 0xb0863a, 0x8c7a36),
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
