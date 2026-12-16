/**
 * 路边物品的摆放：沿样条每 1 m 走一遍，按路段风格（秋林砂石 / 雪林 / 长路的林间、悬崖、草甸、雪线 / 平地赛道）
 * 决定放什么，产出每种物品的实例矩阵和几个整块的网格（门架、铁桥、垭口牌）。
 *
 * 规则对照参考帧：
 *  - 红白警示带挂在木桩上，沿弯道外侧和林边成段（v000.5 v009 v018 v024 v048 v054）；
 *  - 黑白反光桩带红色反光片，两侧交错每 25 m 一根（v003 v027 v039 v057）；
 *  - 钢护栏放在路边是陡坡（'rail'）的一侧，悬崖路段的弯道外侧也放（v015 v036 v051）；
 *  - 黄箭头弯道牌放在急弯外侧（v015）；
 *  - 原木堆、木栅栏、石墙、里程牌、观众止步牌、赛段牌点缀；
 *  - 雪林：红白标杆、积雪木栅栏，木屋村（木屋、路灯、串灯、红棕色 X 栏杆，v072–v078），冰面两侧红旗（v081）；
 *  - 起终点门架：红色立柱、黑白格横幅（v093）；秋林砂石第一段长直道上的红色桁架铁桥（v030 v031）。
 * 物品都放在护栏线（corridor 边界）以外，车身不会穿过去。
 */
import * as THREE from 'three';
import type { TrackSpline, TrackSample } from '../../../core/track/TrackSpline';
import type { TrackDefinition } from '../../../core/types';
import { UV } from './atlas';
import { GeoBuilder } from './geo';
import { COL } from './models';
import { villageSpans, longRoadChaletSpots, type Span } from './landmarks';
import { bridgeSpans } from '../scene/landmarks';

export type Style = 'dirt' | 'snow' | 'cliff' | 'meadow' | 'circuit';
type Tag = 'cliff' | 'rail' | 'trees' | 'open' | 'wall' | 'field';

/** 物品种类（每种一个实例化网格）。 */
export type Kind =
  | 'stake'
  | 'tape'
  | 'reflector'
  | 'snowPole'
  | 'iceFlag'
  | 'railBeam'
  | 'railPost'
  | 'chevL'
  | 'chevR'
  | 'signKm1'
  | 'signKm2'
  | 'signKm3'
  | 'signKm4'
  | 'signSpectator'
  | 'signStage'
  | 'signVillage'
  | 'logBig'
  | 'logSmall'
  | 'fenceSpan'
  | 'fencePost'
  | 'xRail'
  | 'xPost'
  | 'stoneWall'
  | 'lamp'
  | 'stringPole'
  | 'stringWire'
  | 'bulb'
  | 'chaletA0'
  | 'chaletA1'
  | 'chaletB0'
  | 'chaletB1'
  | 'pool';

export interface Placement {
  lists: Map<Kind, THREE.Matrix4[]>;
  halos: THREE.Vector3[];
  /** 整块网格（共享材质）：门架、铁桥。 */
  solid: GeoBuilder;
  /** 垭口牌（各自的贴图）。 */
  passSigns: { pos: THREE.Vector3; yaw: number; title: string; elevM?: number }[];
  counts: Record<string, number>;
}

export interface PlaceInput {
  track: TrackSpline;
  def: TrackDefinition;
  heightAt: (x: number, z: number) => number;
  density: number;
}

/* ── 小工具 ── */
const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
function hash1(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}
/** 一维值噪声，−1..1。 */
function noise1(x: number, seed: number): number {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  return (hash1(i + seed * 57.3) * (1 - u) + hash1(i + 1 + seed * 57.3) * u) * 2 - 1;
}
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const UP = new THREE.Vector3(0, 1, 0);
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();

export function place(inp: PlaceInput): Placement {
  const { track, def, heightAt, density } = inp;
  const L = track.length;
  const isSnowLoop = (def.environment.theme as string) === 'snow';
  const isLong = !!def.longRoad || L > 4500;
  const flat = !!def.flat;
  const rand = rng(4711 + Math.round(L));
  const lists = new Map<Kind, THREE.Matrix4[]>();
  const push = (k: Kind, m: THREE.Matrix4): void => {
    let l = lists.get(k);
    if (!l) lists.set(k, (l = []));
    l.push(m);
  };
  const halos: THREE.Vector3[] = [];
  const solid = new GeoBuilder();
  const passSigns: Placement['passSigns'] = [];

  /* ── 每 1 m 的路段数据 ── */
  const N = Math.floor(L);
  const K = new Float32Array(N);
  const BLa = new Float32Array(N);
  const BRa = new Float32Array(N);
  const HWa = new Float32Array(N);
  const tagL: Tag[] = new Array(N);
  const tagR: Tag[] = new Array(N);
  const styleA: Style[] = new Array(N);
  const sm = track.sample(0) as TrackSample;
  const cor = { kind: 'track' as const, minLateral: 0, maxLateral: 0 };
  for (let i = 0; i < N; i++) {
    track.sample(i, sm);
    K[i] = sm.curvature;
    HWa[i] = sm.width / 2;
    track.corridorAt(i, 0, cor);
    // 没有维修区的赛段：corridor 就是护栏线；有维修区墙的地方取两者较大值，物品不会摆进维修区里。
    BLa[i] = Math.max(sm.barrierL, Math.min(cor.maxLateral, sm.barrierL + 6));
    BRa[i] = Math.max(sm.barrierR, Math.min(-cor.minLateral, sm.barrierR + 6));
    const cp = def.controlPoints[sm.cpIndex];
    tagL[i] = (cp?.sideL as Tag) ?? 'trees';
    tagR[i] = (cp?.sideR as Tag) ?? 'trees';
    if (flat) styleA[i] = 'circuit';
    else if (isLong) {
      const b = cp?.biome ?? 'forest';
      styleA[i] = b === 'forest' ? 'dirt' : b === 'cliff' ? 'cliff' : b === 'meadow' ? 'meadow' : 'snow';
    } else styleA[i] = isSnowLoop ? 'snow' : 'dirt';
  }
  const W = (i: number): number => ((Math.round(i) % N) + N) % N;
  // 弯道：±20 m 窗口里曲率绝对值最大的那个（带符号），这样警示带、弯道牌从入弯前就开始。
  const Kw = new Float32Array(N);
  {
    const win = 20;
    for (let i = 0; i < N; i++) {
      let best = 0;
      for (let j = -win; j <= win; j += 2) {
        const k = K[W(i + j)];
        if (Math.abs(k) > Math.abs(best)) best = k;
      }
      Kw[i] = best;
    }
  }
  const outside = (side: number, k: number): boolean => (k > 0 ? side < 0 : side > 0);
  const B = (i: number, side: number): number => (side > 0 ? BLa[W(i)] : BRa[W(i)]);
  const tag = (i: number, side: number): Tag => (side > 0 ? tagL[W(i)] : tagR[W(i)]);

  /* ── 不放普通路边物品的区段 ── */
  const bridges = isLong || flat ? [] : bridgeSpans(def);
  const villages = isLong || flat ? [] : villageSpans(def, track);
  const ice: Span[] = [];
  {
    let run = -1;
    for (let i = 0; i <= N; i++) {
      const on = i < N && track.looseSurfaceAt(i, 0) === 'ice';
      if (on && run < 0) run = i;
      if (!on && run >= 0) {
        ice.push({ s0: run, s1: i });
        run = -1;
      }
    }
  }
  const inSpan = (s: number, spans: readonly Span[], pad = 0): boolean => {
    for (const sp of spans) {
      const d0 = track.deltaS(sp.s0 - pad, s);
      const len = sp.s1 - sp.s0 + 2 * pad;
      if (d0 >= 0 && d0 <= len) return true;
    }
    return false;
  };
  const gate: Span[] = [{ s0: -14, s1: 14 }];
  const blocked = (s: number): boolean => inSpan(s, gate) || inSpan(s, bridges, 4) || inSpan(s, villages, 6) || inSpan(s, ice, 10);

  /* ── 位置和矩阵 ── */
  const tmp = new THREE.Vector3();
  const fwd = new THREE.Vector3();
  const lft = new THREE.Vector3();
  const frame = (s: number): void => {
    track.sample(track.wrapS(s), sm);
    fwd.set(sm.tangent.x, 0, sm.tangent.z).normalize();
    lft.copy(sm.left);
  };
  /** 路边 (s, lat) 处的地面高度：护栏线以内是路面高度，往外 12 m 内渐变到地形高度。 */
  const groundY = (s: number, lat: number, x: number, z: number): number => {
    const i = W(s);
    const side = lat >= 0 ? 1 : -1;
    const hw = HWa[i];
    const yRoad = track.heightAt(track.wrapS(s), Math.max(-hw, Math.min(hw, lat)));
    const out = Math.abs(lat);
    const b = B(i, side);
    if (out <= b + 0.3) return yRoad;
    const yT = heightAt(x, z);
    return yRoad + (yT - yRoad) * smooth(b, b + 12, out);
  };
  const at = (s: number, lat: number, dy = 0, out = new THREE.Vector3()): THREE.Vector3 => {
    track.trackToWorld(track.wrapS(s), lat, out);
    out.y = groundY(s, lat, out.x, out.z) + dy;
    return out;
  };
  /** 直立物品：x 轴沿路，z 轴指向路右侧；`faceRoad` 且在左侧时转 180°，让模型的 −z 面朝路。 */
  const upright = (s: number, lat: number, opts: { dy?: number; faceRoad?: boolean; yaw?: number; scale?: number; sx?: number; sy?: number; sz?: number } = {}): THREE.Matrix4 => {
    frame(s);
    const p = at(s, lat, opts.dy ?? 0);
    let a = Math.atan2(-fwd.z, fwd.x);
    if (opts.faceRoad && lat > 0) a += Math.PI;
    a += opts.yaw ?? 0;
    _q.setFromAxisAngle(UP, a);
    const sc = opts.scale ?? 1;
    return new THREE.Matrix4().compose(p, _q, _s.set((opts.sx ?? 1) * sc, (opts.sy ?? 1) * sc, (opts.sz ?? 1) * sc));
  };
  /** 跨段：x 轴从 A 拉到 B（含高差，剪切），y 竖直，z 水平垂直。 */
  const span = (A: THREE.Vector3, Bp: THREE.Vector3): THREE.Matrix4 => {
    const X = new THREE.Vector3().subVectors(Bp, A);
    const Z = new THREE.Vector3(-X.z, 0, X.x).normalize();
    return new THREE.Matrix4().makeBasis(X, UP, Z).setPosition(A);
  };
  const counts: Record<string, number> = {};
  const count = (k: string, n = 1): void => {
    counts[k] = (counts[k] ?? 0) + n;
  };

  /* ── 1. 警示带（砂石 / 长路林间）、雪地红白标杆 ── */
  for (const side of [1, -1]) {
    let prev: THREE.Vector3 | null = null;
    let prevS = -1;
    const STEP = 3.2;
    for (let s = 0; s < N; s += 1) {
      const st = styleA[s];
      const tg = tag(s, side);
      const bend = outside(side, Kw[s]) && Math.abs(Kw[s]) > 1 / 130;
      const patch = tg === 'trees' && noise1(s / 70, side > 0 ? 3 : 11) > 0.2;
      const want = st === 'dirt' && !blocked(s) && tg !== 'rail' && tg !== 'cliff' && tg !== 'wall' && (bend || patch);
      if (!want) {
        prev = null;
        continue;
      }
      if (prev && s - prevS < STEP) continue;
      const lat = side * (B(s, side) + 0.25);
      const lean = (rand() - 0.5) * 0.08;
      push('stake', upright(s, lat, { dy: -0.05, yaw: rand() * 3, sy: 0.95 + rand() * 0.1 }).multiply(new THREE.Matrix4().makeRotationZ(lean)));
      count('stake');
      const top = at(s, lat, 0.9 + rand() * 0.05);
      if (prev && s - prevS < STEP * 2.2) {
        push('tape', span(prev, top));
        count('tape');
      }
      prev = top;
      prevS = s;
    }
  }
  // 雪地红白标杆：弯道外侧每 9 m、直道两侧每 45 m（参考 v093）。
  for (const side of [1, -1]) {
    let last = -999;
    for (let s = 0; s < N; s++) {
      if (styleA[s] !== 'snow' || blocked(s)) continue;
      const bend = outside(side, Kw[s]) && Math.abs(Kw[s]) > 1 / 140;
      const gap = bend ? 9 : 45 / Math.max(0.4, density);
      if (s - last < gap) continue;
      if (!bend && (s + (side > 0 ? 0 : 22)) % Math.round(gap) !== 0) continue;
      last = s;
      push('snowPole', upright(s, side * (B(s, side) + 0.35), { dy: -0.05, yaw: rand() * 3 }));
      count('snowPole');
    }
  }

  /* ── 2. 护栏（陡坡一侧；悬崖路段的弯道外侧；平地赛道林子以外的一侧） ── */
  const railAt = new Uint8Array(N * 2);
  for (const side of [1, -1]) {
    let prev: THREE.Vector3 | null = null;
    let prevS = -1;
    const SEG = 4;
    for (let s = 0; s <= N; s++) {
      const i = W(s);
      const st = styleA[i];
      const tg = tag(i, side);
      const want =
        s < N &&
        !inSpan(s, gate) &&
        !inSpan(s, bridges, 1) &&
        (st === 'circuit' ? tg !== 'trees' : tg === 'rail' || (st === 'cliff' && outside(side, Kw[i]) && Math.abs(Kw[i]) > 1 / 150));
      if (!want) {
        prev = null;
        continue;
      }
      railAt[i * 2 + (side > 0 ? 0 : 1)] = 1;
      if (prev && s - prevS < SEG) continue;
      const lat = side * (B(i, side) + 0.3);
      const p = at(s, lat, 0);
      frame(s);
      // 立柱的防阻块朝路：模型里防阻块在 +z 侧往外，路在 −z 侧……右侧不用转，左侧转 180°。
      push('railPost', upright(s, lat, { faceRoad: true, dy: -0.02 }));
      count('railPost');
      if (prev) {
        push('railBeam', span(prev, p));
        count('railBeam');
      }
      prev = p;
      prevS = s;
    }
  }
  const hasRail = (s: number, side: number): boolean => railAt[W(s) * 2 + (side > 0 ? 0 : 1)] === 1;

  /* ── 3. 反光桩：两侧交错 ── */
  if (!flat) {
    for (const side of [1, -1]) {
      for (let s = 0; s < N; s++) {
        const st = styleA[s];
        const gap = Math.round((st === 'dirt' || st === 'snow' ? 25 : 48) / Math.max(0.5, density));
        if ((s + (side > 0 ? 0 : Math.round(gap / 2))) % gap !== 0) continue;
        if (blocked(s) || hasRail(s, side)) continue;
        if (tag(s, side) === 'cliff' && st !== 'cliff') continue;
        push('reflector', upright(s, side * (B(s, side) + 0.12), { dy: -0.03, yaw: (rand() - 0.5) * 0.15 }));
        count('reflector');
      }
    }
  }

  /* ── 4. 弯道牌：急弯外侧每 8 m ── */
  for (const side of [1, -1]) {
    let last = -999;
    for (let s = 0; s < N; s++) {
      const k = K[s];
      if (!outside(side, k) || Math.abs(k) < (flat ? 1 / 48 : 1 / 85)) continue;
      if (s - last < 8 || inSpan(s, gate) || inSpan(s, bridges, 2) || inSpan(s, villages, 2)) continue;
      last = s;
      const lat = side * (B(s, side) + (hasRail(s, side) ? 0.75 : 0.6));
      // 左弯（k > 0）时牌子在右侧，箭头朝左。
      push(k > 0 ? 'chevL' : 'chevR', upright(s, lat, { dy: -0.02 }));
      count('chev');
    }
  }

  /* ── 5. 原木堆、栅栏、石墙、标志牌（拉力路段） ── */
  if (!flat) {
    // 原木堆
    let nextLog = 60;
    for (let s = 0; s < N; s++) {
      if (s < nextLog) continue;
      const st = styleA[s];
      if (st === 'circuit') continue;
      const side = rand() < 0.5 ? 1 : -1;
      const tg = tag(s, side);
      if (blocked(s) || tg === 'rail' || tg === 'cliff' || tg === 'wall' || (outside(side, Kw[s]) && Math.abs(Kw[s]) > 1 / 130)) continue;
      const lat = side * (B(s, side) + 3.6 + rand() * 2.6);
      const big = rand() < 0.5;
      push(big ? 'logBig' : 'logSmall', upright(s, lat, { dy: -0.08, yaw: (rand() - 0.5) * 0.5 + (rand() < 0.3 ? Math.PI / 2 : 0) }));
      count('log');
      nextLog = s + (110 + rand() * 120) / Math.max(0.4, density);
    }
    // 木栅栏 / 石墙：开阔一侧（草甸、田野）成段，林边偶尔一段
    for (const side of [1, -1]) {
      let prevF: THREE.Vector3 | null = null;
      let prevFS = -1;
      let prevW: THREE.Vector3 | null = null;
      let prevWS = -1;
      for (let s = 0; s < N; s++) {
        const st = styleA[s];
        const tg = tag(s, side);
        const n = noise1(s / 60, side > 0 ? 21 : 37);
        const open = tg === 'open' || tg === 'field';
        const ok = !blocked(s) && tg !== 'rail' && tg !== 'cliff' && !(st === 'dirt' && outside(side, Kw[s]) && Math.abs(Kw[s]) > 1 / 130);
        const wantFence = ok && ((open && n > -0.1) || (tg === 'trees' && (st === 'snow' || st === 'meadow') && n > 0.25)) && st !== 'cliff';
        const wantWall = ok && !wantFence && ((open && st === 'dirt') || (tg === 'trees' && st === 'dirt' && n < -0.55) || (st === 'cliff' && open));
        const lat = side * (B(s, side) + (st === 'snow' ? 1.3 : 2.0));
        if (wantFence) {
          if (!prevF || s - prevFS >= 2.8) {
            const p = at(s, lat, 0);
            push('fencePost', upright(s, lat, { dy: -0.05, yaw: (rand() - 0.5) * 0.2 }));
            count('fencePost');
            if (prevF && s - prevFS < 6) {
              push('fenceSpan', span(prevF, p));
              count('fence');
            }
            prevF = p;
            prevFS = s;
          }
        } else prevF = null;
        if (wantWall) {
          if (!prevW || s - prevWS >= 1.5) {
            const p = at(s, side * (B(s, side) + 2.4), -0.05);
            if (prevW && s - prevWS < 3) {
              push('stoneWall', span(prevW, p));
              count('wall');
            }
            prevW = p;
            prevWS = s;
          }
        } else prevW = null;
      }
    }
    // 标志牌：里程牌（环线每公里，右侧）、赛段牌、观众止步牌（每隔一个急弯，外侧警示带后面）
    if (!isLong) {
      for (let km = 1; km <= 4; km++) {
        const s = km * 1000;
        if (s > L - 150) break;
        push(`signKm${km}` as Kind, upright(s, -(B(s, -1) + 1.0), { dy: -0.02 }));
        count('sign');
      }
      // 赛段牌：起点后 28 m 右侧；那里是木屋村时放到村子后面
      const sStage = villages.length ? villages[0].s1 + 15 : 28;
      push('signStage', upright(sStage, -(B(sStage, -1) + 1.4), { dy: -0.02 }));
      count('sign');
    }
    let inBend = false;
    let bendNo = 0;
    for (let s = 0; s < N; s++) {
      const tight = Math.abs(K[s]) > 1 / 65;
      if (tight && !inBend) {
        inBend = true;
        bendNo++;
        const sm2 = Math.min(N - 1, s + 12);
        const side = K[sm2] > 0 ? -1 : 1;
        if (bendNo % 2 === 1 && !blocked(sm2) && tag(sm2, side) !== 'cliff' && styleA[sm2] !== 'circuit') {
          push('signSpectator', upright(sm2, side * (B(sm2, side) + 3.0), { dy: -0.02, yaw: side * 0.25 }));
          count('sign');
        }
      }
      if (!tight) inBend = false;
    }
  }

  /* ── 6. 冰面红旗（v081）：冰区前后各 12 m，两侧每 9 m，每第三根换红白标杆 ── */
  for (const sp of ice) {
    let k = 0;
    for (let s = sp.s0 - 12; s <= sp.s1 + 12; s += 9, k++) {
      for (const side of [1, -1]) {
        const lat = side * (B(s, side) + 0.5);
        if (k % 3 === 2) push('snowPole', upright(s, lat, { dy: -0.05 }));
        else push('iceFlag', upright(s + (side > 0 ? 0 : 4), lat, { dy: -0.05, yaw: side > 0 ? 0 : Math.PI, scale: 0.95 + rand() * 0.1 }));
        count('iceFlag');
      }
    }
  }

  /* ── 7. 雪林木屋村 ── */
  const pools: THREE.Matrix4[] = [];
  for (const vs of villages) {
    // 红棕色 X 栏杆：两侧连续，护栏线外 0.35 m
    for (const side of [1, -1]) {
      let prev: THREE.Vector3 | null = null;
      for (let s = vs.s0; s <= vs.s1; s += 2.6) {
        const lat = side * (B(s, side) + 0.35);
        const p = at(s, lat, -0.02);
        push('xPost', upright(s, lat, { dy: -0.02 }));
        if (prev) push('xRail', span(prev, p));
        prev = p;
        count('xRail');
      }
    }
    // 路灯：两侧交错每 22 m（参考 v075：路两边都有，暖黄）
    let li = 0;
    for (let s = vs.s0 + 6; s <= vs.s1 - 4; s += 11, li++) {
      const side = li % 2 ? 1 : -1;
      const lat = side * (B(s, side) + 0.9);
      push('lamp', upright(s, lat, { dy: -0.02 }));
      const top = at(s, lat, 3.82);
      halos.push(top);
      const g = at(s, lat * 0.82, 0.04);
      frame(s);
      _q.setFromAxisAngle(UP, Math.atan2(-fwd.z, fwd.x));
      pools.push(new THREE.Matrix4().compose(g, _q.clone(), new THREE.Vector3(9, 1, 9)));
      count('lamp');
    }
    // 串灯：每 34 m 一对高杆，杆顶之间挂一串（参考 v075）
    for (let s = vs.s0 + 20; s <= vs.s1 - 10; s += 34) {
      const pL = at(s, B(s, 1) + 1.6, 0);
      const pR = at(s + 3, -(B(s + 3, -1) + 1.6), 0);
      push('stringPole', upright(s, B(s, 1) + 1.6, { dy: -0.02 }));
      push('stringPole', upright(s + 3, -(B(s + 3, -1) + 1.6), { dy: -0.02 }));
      const a = pL.clone().setY(pL.y + 5.55);
      const b = pR.clone().setY(pR.y + 5.55);
      push('stringWire', span(a, b));
      const nB = 14;
      const sag = 0.9;
      for (let k = 1; k < nB; k++) {
        const t = k / nB;
        const p = a.clone().lerp(b, t);
        p.y -= sag * 4 * t * (1 - t) + 0.08;
        push('bulb', new THREE.Matrix4().makeTranslation(p.x, p.y, p.z));
      }
      count('string');
    }
    // 木屋：两侧，护栏线外 7–11 m，沿路每 16–22 m 一栋，两种房型 × 两种颜色
    for (const side of [1, -1]) {
      let s = vs.s0 + (side > 0 ? 4 : 13);
      let k = 0;
      while (s < vs.s1 - 6) {
        const tall = (k + (side > 0 ? 1 : 0)) % 3 !== 0;
        const out = B(s, side) + (tall ? 8.6 : 7.8) + rand() * 2.2;
        const lat = side * out;
        // 房子底座取占地内最低的地面，基座往下埋，避免一角悬空
        frame(s);
        const c = at(s, lat, 0);
        let yMin = c.y;
        for (const [dx, dz] of [
          [-4, -3],
          [4, -3],
          [-4, 3],
          [4, 3],
        ]) {
          tmp.copy(c).addScaledVector(fwd, dx).addScaledVector(lft, dz * Math.sign(lat));
          yMin = Math.min(yMin, groundY(s + dx, lat + dz * Math.sign(lat), tmp.x, tmp.z));
        }
        const m = upright(s, lat, { faceRoad: true, yaw: (rand() - 0.5) * 0.12 });
        m.elements[13] = yMin;
        push(`chalet${tall ? 'B' : 'A'}${(k + (side > 0 ? 0 : 1)) % 2}` as Kind, m);
        count('chalet');
        s += (tall ? 17 : 15) + rand() * 6;
        k++;
      }
    }
    // 村名牌：村口右侧
    {
      const s = vs.s0 - 8;
      push('signVillage', upright(s, -(B(s, -1) + 1.5), { dy: -0.02 }));
      count('sign');
    }
  }
  if (pools.length) lists.set('pool', pools);

  /* ── 8. 长路：零散木屋（草甸、雪线）门前一盏灯；垭口牌 ── */
  if (isLong) {
    for (const ch of longRoadChaletSpots(track, def)) {
      const m = upright(ch.s, ch.lat, { faceRoad: true, yaw: (rand() - 0.5) * 0.2 });
      const c = at(ch.s, ch.lat, 0);
      m.elements[13] = c.y - 0.3;
      push(`chalet${ch.tall ? 'B' : 'A'}${ch.variant}` as Kind, m);
      const side = Math.sign(ch.lat);
      const lampLat = side * (B(ch.s, side) + 0.9);
      push('lamp', upright(ch.s - 3, lampLat, { dy: -0.02 }));
      halos.push(at(ch.s - 3, lampLat, 3.82));
      count('chalet');
    }
    for (const lm of track.landmarksWithS()) {
      const s = lm.s;
      const lat = -(B(s, -1) + 2.6);
      frame(s);
      const p = at(s, lat, 0);
      passSigns.push({ pos: p, yaw: Math.atan2(-fwd.z, fwd.x), title: lm.name, elevM: lm.elevM });
    }
  }

  /* ── 9. 起终点门架（v093）：红色立柱、黑白格横幅 ── */
  if (true) {
    const s = 0;
    frame(s);
    const bl = B(s, 1) + 0.55;
    const br = B(s, -1) + 0.55;
    const pl = at(s, bl, 0);
    const pr = at(s, -br, 0);
    const yTop = Math.max(pl.y, pr.y);
    const H = 5.4; // 横幅下沿离地
    const BH = 1.3;
    const T = 0.3;
    const yaw = Math.atan2(-fwd.z, fwd.x);
    const post = (p: THREE.Vector3): void => {
      const h = yTop + H + BH + 0.2 - p.y;
      solid.bevelBox(p.x, p.y + h / 2 - 0.3, p.z, 0.5, h + 0.6, 0.5, 0.06, COL.bridgeRed, UV.paintedMetal, 'solid', yaw);
      solid.bevelBox(p.x, p.y + 0.35, p.z, 0.8, 0.9, 0.8, 0.08, 0x9a958c, UV.white, 'solid', yaw);
      solid.box(p.x, p.y + 1.25, p.z, 0.54, 0.9, 0.54, 0xffffff, UV.hazard, 'fit', yaw);
    };
    post(pl);
    post(pr);
    // 横幅：盒子，正面（朝来车，−x）是图集横幅，左右用黑白格补满
    const a = pl.clone().setY(yTop + H);
    const b = pr.clone().setY(yTop + H);
    const wSpan = a.distanceTo(b);
    const dirLR = new THREE.Vector3().subVectors(b, a).normalize(); // 从左到右（来车看）
    const back = fwd.clone().multiplyScalar(T / 2);
    const P = (t: number, y: number, front: boolean): THREE.Vector3 => a.clone().addScaledVector(dirLR, t).setY(yTop + H + y).add(front ? back.clone().negate() : back);
    const mid = BH * 4;
    const t0 = (wSpan - mid) / 2;
    const t1 = t0 + mid;
    // 正面（法线朝 −fwd）：a(左下) b(右下) c(右上) d(左上)
    const frontQuad = (u0: number, u1: number, r: readonly [number, number, number, number]): void => {
      solid.quad(P(u0, 0, true), P(u1, 0, true), P(u1, BH, true), P(u0, BH, true), 0xffffff, r);
    };
    const backQuad = (u0: number, u1: number, r: readonly [number, number, number, number]): void => {
      solid.quad(P(u1, 0, false), P(u0, 0, false), P(u0, BH, false), P(u1, BH, false), 0xffffff, r);
    };
    frontQuad(t0, t1, UV.bannerFront);
    backQuad(t0, t1, UV.bannerBack);
    for (const [u0, u1] of [
      [0, t0],
      [t1, wSpan],
    ]) {
      const n = Math.max(1, Math.round((u1 - u0) / BH));
      for (let k = 0; k < n; k++) {
        const x0 = u0 + ((u1 - u0) * k) / n;
        const x1 = u0 + ((u1 - u0) * (k + 1)) / n;
        frontQuad(x0, x1, UV.checker);
        backQuad(x0, x1, UV.checker);
      }
    }
    // 顶、底、两端（红）
    solid.quad(P(0, BH, true), P(wSpan, BH, true), P(wSpan, BH, false), P(0, BH, false), COL.bridgeRed, UV.paintedMetal);
    solid.quad(P(0, 0, false), P(wSpan, 0, false), P(wSpan, 0, true), P(0, 0, true), 0x7a2416, UV.paintedMetal);
    // 横幅上方的红色桁梁
    solid.beam(P(-0.2, BH + 0.12, true).add(back), P(wSpan + 0.2, BH + 0.12, true).add(back), 0.36, 0.24, COL.bridgeRed, UV.paintedMetal);
    count('gate');
  }

  /* ── 10. 红色桁架铁桥（v030 v031） ── */
  for (const br of bridges) buildBridge(solid, track, br, B, at);
  if (bridges.length) count('bridge', bridges.length);

  return { lists, halos, solid, passSigns, counts };
}

/** 一座下承式华伦桁架桥：两侧桁架（上下弦、斜杆、竖杆）、顶部横撑和交叉撑、桥面、横梁、桥台和桥墩。 */
function buildBridge(
  b: GeoBuilder,
  track: TrackSpline,
  sp: Span,
  Bf: (i: number, side: number) => number,
  at: (s: number, lat: number, dy?: number, out?: THREE.Vector3) => THREE.Vector3,
): void {
  const len = sp.s1 - sp.s0;
  const n = Math.max(4, Math.round(len / 6.5));
  const H = 5.4;
  const red = COL.bridgeRed;
  const uv = UV.paintedMetal;
  const roadY = (s: number): number => track.heightAt(track.wrapS(s), 0);
  const node = (k: number, side: number, top: boolean): THREE.Vector3 => {
    const s = sp.s0 + (len * k) / n;
    const lat = side * (Bf(Math.round(s), side) + 0.3);
    const p = track.trackToWorld(track.wrapS(s), lat, new THREE.Vector3());
    p.y = roadY(s) + (top ? H : 0.15);
    return p;
  };
  for (const side of [1, -1]) {
    for (let k = 0; k < n; k++) {
      const b0 = node(k, side, false);
      const b1 = node(k + 1, side, false);
      const t0 = node(k, side, true);
      const t1 = node(k + 1, side, true);
      // 下弦（同时是桥面边梁，深一点）、上弦
      b.beam(b0.clone().setY(b0.y - 0.25), b1.clone().setY(b1.y - 0.25), 0.42, 0.85, red, uv);
      b.beam(t0, t1, 0.42, 0.42, red, uv);
      // 斜杆（华伦式，交替方向）
      if (k % 2 === 0) b.beam(b0, t1, 0.3, 0.3, red, uv);
      else b.beam(t0, b1, 0.3, 0.3, red, uv);
      // 竖杆，下部两道白色反光环（v031）
      b.beam(b0, t0, 0.28, 0.28, red, uv, 'solid', new THREE.Vector3(1, 0, 0));
      for (const y of [0.7, 1.25]) b.beam(b0.clone().setY(b0.y + y), b0.clone().setY(b0.y + y + 0.22), 0.3, 0.3, COL.white, UV.white, 'solid', new THREE.Vector3(1, 0, 0));
    }
    const bn = node(n, side, false);
    const tn = node(n, side, true);
    b.beam(bn, tn, 0.28, 0.28, red, uv, 'solid', new THREE.Vector3(1, 0, 0));
    for (const y of [0.7, 1.25]) b.beam(bn.clone().setY(bn.y + y), bn.clone().setY(bn.y + y + 0.22), 0.3, 0.3, COL.white, UV.white, 'solid', new THREE.Vector3(1, 0, 0));
    // 护栏扶手：桁架内侧一道横杆
    for (let k = 0; k < n; k++) {
      const a = node(k, side, false);
      const c = node(k + 1, side, false);
      const inset = (p: THREE.Vector3, s: number): THREE.Vector3 => {
        const l = track.sample(track.wrapS(s)).left;
        return p.clone().addScaledVector(l, -side * 0.3).setY(p.y + 0.95);
      };
      b.beam(inset(a, sp.s0 + (len * k) / n), inset(c, sp.s0 + (len * (k + 1)) / n), 0.08, 0.12, COL.white, UV.metal);
    }
  }
  // 顶部横撑和交叉撑
  for (let k = 0; k <= n; k++) {
    const l = node(k, 1, true);
    const r = node(k, -1, true);
    b.beam(l, r, 0.28, 0.34, red, uv);
    if (k < n) {
      const l1 = node(k + 1, 1, true);
      const r1 = node(k + 1, -1, true);
      b.beam(l, r1, 0.14, 0.14, red, uv);
      b.beam(r, l1, 0.14, 0.14, red, uv);
    }
    // 桥面下的横梁
    const lb = node(k, 1, false).setY(node(k, 1, false).y - 0.75);
    const rb = node(k, -1, false).setY(node(k, -1, false).y - 0.75);
    b.beam(lb, rb, 0.3, 0.6, 0x5a2a1e, uv);
  }
  // 桥面：路面两边到桁架之间的钢板（路面本身由路面包画），下表面深色
  for (let k = 0; k < n * 2; k++) {
    const s0 = sp.s0 + (len * k) / (n * 2);
    const s1 = sp.s0 + (len * (k + 1)) / (n * 2);
    const w0 = Bf(Math.round(s0), 1) + 0.3;
    const w1 = Bf(Math.round(s1), 1) + 0.3;
    const p = (s: number, lat: number, dy: number): THREE.Vector3 => {
      const v = track.trackToWorld(track.wrapS(s), lat, new THREE.Vector3());
      v.y = roadY(s) + dy;
      return v;
    };
    b.quad(p(s0, w0, -0.04), p(s0, -w0, -0.04), p(s1, -w1, -0.04), p(s1, w1, -0.04), 0x6c6862, UV.metal);
    b.quad(p(s0, -w0, -0.55), p(s0, w0, -0.55), p(s1, w1, -0.55), p(s1, -w1, -0.55), 0x3b2a24, UV.white);
  }
  // 桥台（两端）和中间桥墩：混凝土，往下 14–20 m
  const pier = (s: number, depth: number, thick: number): void => {
    const w = Bf(Math.round(s), 1) + 1.2;
    const c = track.trackToWorld(track.wrapS(s), 0, new THREE.Vector3());
    const y = roadY(s) - 0.7;
    const f = track.sample(track.wrapS(s)).tangent;
    const yaw = Math.atan2(-f.z, f.x);
    b.bevelBox(c.x, y - depth / 2, c.z, thick, depth, w * 2, 0.15, 0xa39d92, UV.stone, 'fit', yaw);
  };
  pier(sp.s0 - 1.2, 14, 3.0);
  pier(sp.s1 + 1.2, 14, 3.0);
  if (len > 40) pier((sp.s0 + sp.s1) / 2, 22, 2.2);
  void at;
}
