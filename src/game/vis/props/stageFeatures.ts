/**
 * 赛段特征的实物（物品包，从 TrackScene.ts 末尾搬来并按新画风重做）：跳台、坡顶、搓板路的警示牌和标杆，
 * 加速带（BOOST_VISIBLE = false 时不画路面箭头、门架和反光桩，开关保留）。
 *
 * 新画风：无描边，和路边物品共用一个 MeshStandardMaterial（图集），警示牌是黄色方牌 + 黑色图形 + 黑底字条
 * （和弯道牌同一家族），标杆红白相间，跳台是带倒角的木结构、唇口红白斜纹。
 * 一个网格画全部实物（一次绘制），加速带路面箭头另一次绘制（发光、滚动）。
 */
import * as THREE from 'three';
import { BOOST_VISIBLE } from '../../../core/constants';
import type { TrackSpline } from '../../../core/track/TrackSpline';
import { getBoostStripTex } from '../../RallyMaterials';
import { UV, type UvRect } from './atlas';
import { getPropMaterial } from './atlas';
import { GeoBuilder } from './geo';
import { COL } from './models';

export interface StageFeatures {
  group: THREE.Group;
  triangles: number;
  /** How many boost strips / ramps / crest boards were built (tests). */
  counts: { boost: number; kicker: number; crest: number; wash: number };
  dispose(): void;
}

let stripMat: THREE.MeshBasicMaterial | null = null;
const getStripMat = (): THREE.MeshBasicMaterial => {
  if (!stripMat) {
    stripMat = new THREE.MeshBasicMaterial({
      map: getBoostStripTex(),
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      fog: true,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });
  }
  return stripMat;
};

/** Scroll the boost chevrons forward (shared texture: call once a frame from the scene's update). */
export function tickStageFeatures(dt: number): void {
  const t = stripMat?.map;
  if (!t) return;
  t.offset.y = (t.offset.y - dt * 1.6) % 1;
}

/** A change of the feature lists (another pack fills boostZones later, a test adds some) rebuilds what is drawn. */
export function stageFeatureSignature(track: TrackSpline): string {
  const z = track.boostZones;
  const r = track.reliefs;
  let h = z.length * 131 + r.length * 7;
  for (const a of z) h = (h * 31 + Math.round(a.s0 * 10) + Math.round(a.len) * 17) % 1e9;
  for (const a of r) h = (h * 31 + Math.round(a.s0 * 10) + Math.round(a.amp * 100)) % 1e9;
  return `${z.length}:${r.length}:${h}`;
}

/** 加速带路面箭头（带透明度的顶点色）。 */
class StripBuf {
  readonly pos: number[] = [];
  readonly uv: number[] = [];
  readonly col: number[] = [];
  get triangles(): number {
    return this.pos.length / 9;
  }
  quad(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, r: readonly number[], ca: number, cc: number): void {
    const put = (p: THREE.Vector3, u: number, v: number, al: number): void => {
      this.pos.push(p.x, p.y, p.z);
      this.uv.push(u, v);
      this.col.push(1, 1, 1, al);
    };
    put(a, r[0], r[1], ca);
    put(b, r[2], r[1], ca);
    put(c, r[2], r[3], cc);
    put(a, r[0], r[1], ca);
    put(c, r[2], r[3], cc);
    put(d, r[0], r[3], cc);
  }
  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 4));
    g.computeBoundingSphere();
    return g;
  }
}

const UPV = new THREE.Vector3(0, 1, 0);

/**
 * Build the stage features whose start lies in [from, to) (the whole road when not given). `snow`: the stage is
 * snowy (posts a little darker so they read on white).
 */
export function buildStageFeatures(track: TrackSpline, opts: { snow: boolean; from?: number; to?: number }): StageFeatures {
  const group = new THREE.Group();
  group.name = 'stageFeatures';
  const counts = { boost: 0, kicker: 0, crest: 0, wash: 0 };
  const L = track.length;
  const from = opts.from ?? 0;
  const to = opts.to ?? L;
  const inRange = (s: number): boolean => {
    const w = track.wrapS(s);
    return w >= from && w < to;
  };
  const b = new GeoBuilder();
  const strip = new StripBuf();
  const sm = track.sample(0);
  const P = (s: number, lat: number, h: number, out = new THREE.Vector3()): THREE.Vector3 => {
    const w = track.wrapS(s);
    track.trackToWorld(w, lat, out);
    out.y = track.heightAt(w, lat) + h;
    return out;
  };
  const frame = (s: number): { f: THREE.Vector3; l: THREE.Vector3; hw: number; yaw: number } => {
    track.sample(track.wrapS(s), sm);
    const f = new THREE.Vector3(sm.tangent.x, 0, sm.tangent.z).normalize();
    return { f, l: sm.left.clone(), hw: sm.width / 2, yaw: Math.atan2(-f.z, f.x) };
  };
  const postCol = opts.snow ? 0x3d434b : COL.signPost;
  /** 护栏线（路中心到护栏的横向距离）。 */
  const barrier = (s: number, side: number): number => {
    track.sample(track.wrapS(s), sm);
    return side > 0 ? sm.barrierL : sm.barrierR;
  };

  /** 路边警示牌：黄色方牌，双柱，牌面朝来车。side：+1 左，−1 右。 */
  const board = (s: number, side: number, uv: UvRect, size: number, hBottom: number): void => {
    const { f, l, yaw } = frame(s);
    const lat = side * (barrier(s, side) + 0.7);
    const base = P(s, lat, -0.05);
    for (const k of [-0.32, 0.32]) {
      const p = base.clone().addScaledVector(l, k * size);
      b.cyl(p.x, p.y - 0.3, p.z, 0.035, 0.04, hBottom + size + 0.25, 6, postCol, UV.paintedMetal, 'solid', true);
    }
    // 牌面：正面朝 −f。来车看，牌子左边在 +l。
    const c = base.clone().addScaledVector(UPV, hBottom + size / 2).addScaledVector(f, -0.05);
    const hs = size / 2;
    const q = (k: number, sh: number): THREE.Vector3 => c.clone().addScaledVector(l, k * hs).addScaledVector(UPV, sh * hs);
    b.quad(q(1, -1), q(-1, -1), q(-1, 1), q(1, 1), 0xffffff, uv);
    // 背板（有厚度）
    const cb = c.clone().addScaledVector(f, 0.04);
    b.box(cb.x, cb.y, cb.z, 0.05, size + 0.04, size + 0.04, COL.signBack, UV.paintedMetal, 'solid', yaw);
  };
  /** 红白相间的标杆，可带小红旗。 */
  const pole = (s: number, lat: number, h: number, flag: boolean): void => {
    const { l } = frame(s);
    const base = P(s, lat, -0.05);
    const n = Math.max(3, Math.round(h / 0.35));
    b.cyl(base.x, base.y - 0.3, base.z, 0.05, 0.05, 0.3, 6, COL.red);
    for (let k = 0; k < n; k++) b.cyl(base.x, base.y + (k * h) / n, base.z, 0.048, 0.05, h / n, 6, k % 2 ? COL.white : COL.red);
    if (flag) {
      const top = base.clone().addScaledVector(UPV, h - 0.05);
      const side = Math.sign(lat) || 1;
      const a = top.clone();
      const bb = top.clone().addScaledVector(l, -side * 0.9).addScaledVector(UPV, -0.08);
      const c = bb.clone().addScaledVector(UPV, -0.55);
      const d = top.clone().addScaledVector(UPV, -0.62);
      b.quad(d, c, bb, a, 0xffffff, UV.flag, true);
    }
  };

  /* ── boost strips（BOOST_VISIBLE = false 时整段跳过）── */
  for (const z of BOOST_VISIBLE ? track.boostZones : []) {
    if (!inRange(z.s0) || z.len < 4) continue;
    counts.boost++;
    const tile = 2.6;
    const n = Math.max(2, Math.ceil(z.len / 1.0));
    const fadeLen = Math.min(3, z.len / 4);
    for (let k = 0; k < n; k++) {
      const x0 = (k / n) * z.len;
      const x1 = ((k + 1) / n) * z.len;
      const s0 = z.s0 + x0;
      const s1 = z.s0 + x1;
      const hw0 = Math.min(3.0, frame(s0).hw * 0.68);
      const hw1 = Math.min(3.0, frame(s1).hw * 0.68);
      const a0 = Math.min(1, x0 / fadeLen, (z.len - x0) / fadeLen);
      const a1 = Math.min(1, x1 / fadeLen, (z.len - x1) / fadeLen);
      const v0 = x0 / tile;
      const v1 = x1 / tile;
      const lats0 = [-hw0, 0, hw0];
      const lats1 = [-hw1, 0, hw1];
      for (let c = 0; c < 2; c++) {
        const u0 = c * 0.5;
        const u1 = u0 + 0.5;
        strip.quad(P(s0, lats0[c], 0.035), P(s0, lats0[c + 1], 0.035), P(s1, lats1[c + 1], 0.035), P(s1, lats1[c], 0.035), [1 - u0, v0, 1 - u1, v1], a0, a1);
      }
    }
    // 两侧反光桩（青色顶）
    for (let x = 2; x < z.len - 1; x += 6) {
      const s = z.s0 + x;
      const { yaw } = frame(s);
      for (const side of [1, -1]) {
        const p = P(s, side * (barrier(s, side) + 0.15), -0.03);
        b.bevelBox(p.x, p.y + 0.3, p.z, 0.1, 0.6, 0.1, 0.015, COL.postWhite, UV.white, 'solid', yaw);
        b.box(p.x, p.y + 0.66, p.z, 0.11, 0.14, 0.11, 0x2fd8f0, UV.glow, 'solid', yaw);
      }
    }
    // 起点门架：两根柱子 + 横梁
    {
      const s = z.s0;
      const { yaw } = frame(s);
      const span = barrier(s, 1) + 0.6;
      const pl = P(s, span, 0);
      const pr = P(s, -(barrier(s, -1) + 0.6), 0);
      const yTop = Math.max(pl.y, pr.y) + 4.6;
      for (const p of [pl, pr]) b.bevelBox(p.x, (p.y + yTop + 1.1) / 2 - 0.15, p.z, 0.22, yTop + 1.1 - p.y + 0.3, 0.22, 0.03, postCol, UV.paintedMetal, 'solid', yaw);
      b.beam(pl.clone().setY(yTop + 0.5), pr.clone().setY(yTop + 0.5), 0.2, 1.0, 0x0c1a2b, UV.paintedMetal);
    }
  }

  /* ── jumps, crests, washboard ── */
  for (const rf of track.reliefs) {
    if (!inRange(rf.s0)) continue;
    if (rf.kind === 'kicker') {
      counts.kicker++;
      const lipX = rf.len * 0.4;
      const deckEnd = lipX + 0.6;
      const seg = 1.2;
      const n = Math.max(2, Math.ceil(deckEnd / seg));
      for (let k = 0; k < n; k++) {
        const x0 = (deckEnd * k) / n;
        const x1 = (deckEnd * (k + 1)) / n;
        const s0 = rf.s0 + x0;
        const s1 = rf.s0 + x1;
        const w0 = frame(s0).hw * 0.82;
        const w1 = frame(s1).hw * 0.82;
        const last = k === n - 1;
        // 木板面：板缝横着路（图集木板沿 v 方向排）；最后一段是红白唇口
        const r: UvRect = last ? UV.hazard : UV.planks;
        b.quad(P(s0, w0, 0.05), P(s0, -w0, 0.05), P(s1, -w1, 0.05), P(s1, w1, 0.05), last ? 0xffffff : 0xd8c3a5, r);
        // 两侧木梁：内外两面 + 顶，往唇口方向升高
        const wall = (x: number): number => 0.1 + 0.6 * Math.min(1, x / lipX);
        const h0 = wall(x0);
        const h1 = wall(x1);
        for (const side of [1, -1]) {
          const iA = P(s0, side * (w0 + 0.03), 0);
          const iB = P(s1, side * (w1 + 0.03), 0);
          const oA = P(s0, side * (w0 + 0.26), -0.05);
          const oB = P(s1, side * (w1 + 0.26), -0.05);
          const up = (p: THREE.Vector3, h: number): THREE.Vector3 => p.clone().addScaledVector(UPV, h);
          const wood = last ? 0x8c5a34 : 0x9a6a42;
          // 两面都画（左右两侧共用同一套顶点顺序）
          b.quad(iA, iB, up(iB, h1), up(iA, h0), wood, UV.planks, true, wood, UV.planks);
          b.quad(oB, oA, up(oA, h0 + 0.05), up(oB, h1 + 0.05), wood, UV.planks, true, wood, UV.planks);
          b.quad(up(iA, h0), up(iB, h1), up(oB, h1 + 0.05), up(oA, h0 + 0.05), 0xffffff, UV.hazard, true);
          if (last) b.quad(iB, oB, up(oB, h1 + 0.05), up(iB, h1), 0xffffff, UV.hazard, true);
        }
      }
      // 唇口两侧高标杆带旗，起点两侧矮标杆；70 m 前两侧「飞跃」牌
      const sLip = rf.s0 + lipX;
      pole(sLip, barrier(sLip, 1) + 0.5, 3.6, true);
      pole(sLip, -(barrier(sLip, -1) + 0.5), 3.6, true);
      pole(rf.s0, barrier(rf.s0, 1) + 0.5, 1.5, false);
      pole(rf.s0, -(barrier(rf.s0, -1) + 0.5), 1.5, false);
      board(rf.s0 - 70, -1, UV.jump, 1.0, 1.0);
      board(rf.s0 - 70, 1, UV.jump, 1.0, 1.0);
    } else if (rf.kind === 'hump') {
      if (rf.amp < 0.12) continue;
      counts.crest++;
      board(rf.s0 - 55, -1, UV.crest, 0.9, 1.0);
      const sTop = rf.s0 + rf.len / 2;
      pole(sTop, barrier(sTop, 1) + 0.4, 1.5, false);
      pole(sTop, -(barrier(sTop, -1) + 0.4), 1.5, false);
    } else if (rf.kind === 'washboard') {
      counts.wash++;
      board(rf.s0 - 40, -1, UV.wash, 0.85, 1.0);
    }
  }

  const geos: THREE.BufferGeometry[] = [];
  if (b.triangles) {
    const g = b.build();
    geos.push(g);
    const m = new THREE.Mesh(g, getPropMaterial());
    m.castShadow = true;
    m.receiveShadow = true;
    m.matrixAutoUpdate = false;
    m.name = 'stageFeatures:solid';
    group.add(m);
  }
  if (strip.triangles) {
    const g = strip.build();
    geos.push(g);
    const m = new THREE.Mesh(g, getStripMat());
    m.renderOrder = 2;
    m.matrixAutoUpdate = false;
    group.add(m);
  }
  return {
    group,
    triangles: b.triangles + strip.triangles,
    counts,
    dispose(): void {
      for (const g of geos) g.dispose();
    },
  };
}
