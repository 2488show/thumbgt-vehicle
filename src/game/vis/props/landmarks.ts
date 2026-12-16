/**
 * 物品包放的地标在哪里（场景包可以读，用来把那一段地形整平、不让树长进房子里）。
 */
import type { TrackSpline } from '../../../core/track/TrackSpline';
import type { TrackDefinition } from '../../../core/types';
import { SEG_STARTS } from '../../../core/courses';

export interface Span {
  s0: number;
  s1: number;
}

/** 控制点序号 → 沿路米数：有样条就用样条的 cpS，没有就按控制点折线累加（差不到 1%）。 */
function cpToS(def: TrackDefinition, cp: number, track?: TrackSpline): number {
  if (track) return track.cpS[Math.max(0, Math.min(track.cpS.length - 1, cp))];
  const pts = def.controlPoints;
  let s = 0;
  for (let i = 0; i < cp && i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    s += Math.hypot(b.x - a.x, (b.y ?? 0) - (a.y ?? 0), b.z - a.z);
  }
  return s;
}

/**
 * 雪林木屋村的路段：阿尔卑斯雪林的起步直道（第 0 段，165 m，几乎平）从门架后 12 m 起，延伸进雪林入弯（r 62 m 的缓弯）
 * 前 25 m。两侧各 6–16 m（护栏外）是房子、路灯、栏杆，场景包请把这一段两侧地形放平、不种树。
 */
export function villageSpans(def: TrackDefinition, track?: TrackSpline): Span[] {
  if (def.id !== 'alpine-snow') return [];
  const seg = SEG_STARTS['alpine-snow'];
  const s1 = seg ? cpToS(def, seg[1], track) + 25 : 190;
  return [{ s0: 12, s1 }];
}

/** 木屋村两侧房子占的横向范围（从路中心算，米），场景包不种树的范围。 */
export const VILLAGE_CLEAR = { from: 5, to: 18 };

/**
 * 物品包放的大件（木屋）的位置，场景包种树时避开（半径 `r` 米）。长路的零散木屋也在里面。
 * 由 buildRoadsideProps 填（建场景之前读到的是上一次的结果，所以场景包最好在建树之前调用 computeReserved）。
 */
export interface Reserved {
  x: number;
  z: number;
  r: number;
}

export interface ChaletSpot {
  s: number;
  /** 横向位置（米，左正右负）。 */
  lat: number;
  x: number;
  z: number;
  tall: boolean;
  variant: 0 | 1;
}

/**
 * 塞拉隆达（长路）上零散木屋的位置：草甸和雪线路段，约每 230 m 一栋，左右交替，只放在林边 / 开阔一侧，护栏线外 9–12 m。
 * 只由样条决定（确定性），场景包种树时可以先调这个函数避开这些点（半径 9 m）。
 */
export function longRoadChaletSpots(track: TrackSpline, def: TrackDefinition): ChaletSpot[] {
  const out: ChaletSpot[] = [];
  if (!(def.longRoad || track.length > 4500) || def.flat) return out;
  const sm = track.sample(0);
  let next = 150;
  let k = 0;
  for (let s = 0; s < track.length - 50; s += 10) {
    if (s < next) continue;
    track.sample(s, sm);
    const cp = def.controlPoints[sm.cpIndex];
    const biome = cp?.biome;
    if (biome !== 'meadow' && biome !== 'snow') continue;
    const side = k % 2 ? 1 : -1;
    const tag = side > 0 ? cp.sideL : cp.sideR;
    if (tag === 'rail' || tag === 'cliff' || tag === 'wall' || Math.abs(sm.curvature) > 1 / 90) continue;
    const h = Math.sin(s * 12.9898) * 43758.5453;
    const r = h - Math.floor(h);
    const lat = side * ((side > 0 ? sm.barrierL : sm.barrierR) + 9 + r * 3);
    const p = track.trackToWorld(s, lat);
    out.push({ s, lat, x: p.x, z: p.z, tall: r > 0.45, variant: (k % 2) as 0 | 1 });
    k++;
    next = s + 200 + r * 80;
  }
  return out;
}
