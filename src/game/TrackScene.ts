/**
 * The mountain road as a drawing: everything is flat colour in a few triangles — road, paint, kerbs, verges, guard
 * rails, rock cuts, the hills around and a dusk sky. Built once per course from the TrackSpline the physics drives on,
 * so what the eye sees and what the tyres feel are the same road.
 */
import { BOOST_VISIBLE } from '../core/constants';
import * as THREE from 'three';
import type { TrackSpline, TrackSample } from '../core/track/TrackSpline';
import type { TrackDefinition } from '../core/types';
import { TRACK } from '../core/constants';
import { INK, PAL, Soup, lin, noise2, outlineGeometry, outlineMat, rng, toonMat } from './toon';
import { SIGN_CELL, getBoostStripTex, getChaletWindowTex, getRallyTapeTex, getRoadTextures, getStageSignAtlas, signCellUv } from './RallyMaterials';
import { buildLongHighwayScene } from './LongHighwayScene';
import { PROPS_V2 } from './vis/props';
import { visDensity, visQuality } from './vis/quality';
import { Scatter } from './vis/scene/scatter';
import { K as VK, buildKit, pick } from './vis/scene/kit';
import { fbm, smoothstep as sstep, vnoise } from './vis/scene/geo';
import { getGroundDetailTex, tickSceneTime } from './vis/scene/material';
import { hazeUniform, mountainLayers, mountainMaterial, mountainRingGeometry } from './vis/scene/mountains';
import { iceLakeGeometry, iceMaterial, riverGeometry, riverMaterial, riverWidthAt } from './vis/scene/water';
import { bridgeSpans, iceSpans, inSpans, riverSpec, villageGuessSpans } from './vis/scene/landmarks';

const STEP = 2;
const SHELF = 12;

type Side = 'cliff' | 'rail' | 'trees' | 'open' | 'wall' | 'field';

export interface TrackScene {
  group: THREE.Group;
  /** Ground height outside the road corridor. */
  heightAt(x: number, z: number): number;
  /** Centreline every few metres, for the minimap. */
  outline: { x: number; z: number }[];
  /** Unit vector towards the sun. */
  sunDir: THREE.Vector3;
  triangles: number;
  /** Optional per-frame streaming update for long multi-biome highways. */
  update?(
    carPos: THREE.Vector3,
    carS: number,
    scene?: THREE.Scene,
    renderer?: THREE.WebGLRenderer,
    hemi?: THREE.HemisphereLight,
    sunLight?: THREE.DirectionalLight,
  ): void;
  dispose(): void;
}

const scratch = (): TrackSample => ({
  s: 0,
  position: new THREE.Vector3(),
  tangent: new THREE.Vector3(),
  left: new THREE.Vector3(),
  normal: new THREE.Vector3(),
  width: 0,
  curvature: 0,
  grade: 0,
  heading: 0,
  kerbL: false,
  kerbR: false,
  runoffL: 'grass',
  runoffR: 'grass',
  barrierL: 0,
  barrierR: 0,
  sector: 0,
  cpIndex: 0,
});

/* ── [戊] Hot loops of the scenery build, kept small and separate so the engine compiles them on their own. ── */

/** Bilinear read of a field on a lattice of spacing `g`, `nx` × `nz` cells from (x0, z0). */
function latticeRead(f: Float32Array | Float64Array, x0: number, z0: number, g: number, nx: number, nz: number, x: number, z: number): number {
  const fx = Math.min(nx, Math.max(0, (x - x0) / g));
  const fz = Math.min(nz, Math.max(0, (z - z0) / g));
  const ix = Math.min(nx - 1, Math.floor(fx));
  const iz = Math.min(nz - 1, Math.floor(fz));
  const u = fx - ix;
  const v = fz - iz;
  const n00 = iz * (nx + 1) + ix;
  const n01 = n00 + nx + 1;
  return (f[n00] * (1 - u) + f[n00 + 1] * u) * (1 - v) + (f[n01] * (1 - u) + f[n01 + 1] * u) * v;
}

/** Distance from each lattice node to the nearest of every `step`-th centre point. */
function minDistField(X: Float32Array, Z: Float32Array, n: number, step: number, x0: number, z0: number, g: number, nx: number, nz: number): Float32Array {
  const out = new Float32Array((nx + 1) * (nz + 1));
  for (let iz = 0; iz <= nz; iz++) {
    const z = z0 + iz * g;
    for (let ix = 0; ix <= nx; ix++) {
      const x = x0 + ix * g;
      let m = 1e12;
      for (let i = 0; i < n; i += step) {
        const dx = X[i] - x;
        const dz = Z[i] - z;
        const d2 = dx * dx + dz * dz;
        if (d2 < m) m = d2;
      }
      out[iz * (nx + 1) + ix] = Math.sqrt(m);
    }
  }
  return out;
}

/** Inverse-distance weight 1/(d² + 40)^1.5 times the far side of a smooth cut-off between r1 and r2. */
function farField(c: Float64Array, x0: number, z0: number, g: number, nx: number, nz: number, r1: number, r2: number): [Float64Array, Float64Array] {
  const W = new Float64Array((nx + 1) * (nz + 1));
  const Hs = new Float64Array((nx + 1) * (nz + 1));
  const a2 = r1 * r1;
  const b2 = r2 * r2;
  for (let iz = 0; iz <= nz; iz++) {
    const z = z0 + iz * g;
    for (let ix = 0; ix <= nx; ix++) {
      const x = x0 + ix * g;
      let sw = 0;
      let sh = 0;
      for (let k = 0; k < c.length; k += 3) {
        const dx = c[k] - x;
        const dz = c[k + 1] - z;
        const d2 = dx * dx + dz * dz;
        if (d2 < a2) continue;
        const q = d2 + 40;
        let w = 1 / (q * Math.sqrt(q));
        if (d2 < b2) {
          const f = (Math.sqrt(d2) - r1) / (r2 - r1);
          w *= f * f * (3 - 2 * f);
        }
        sw += w;
        sh += w * c[k + 2];
      }
      W[iz * (nx + 1) + ix] = sw;
      Hs[iz * (nx + 1) + ix] = sh;
    }
  }
  return [W, Hs];
}

/** The near side of the same weights, summed over the listed control points; result in out[0] (Σw), out[1] (Σw·h). */
function nearSum(c: Float64Array, list: Int32Array, x: number, z: number, r1: number, r2: number, out: Float64Array): void {
  const a2 = r1 * r1;
  const b2 = r2 * r2;
  let sw = 0;
  let sh = 0;
  for (let q = 0; q < list.length; q++) {
    const k = list[q];
    const dx = c[k] - x;
    const dz = c[k + 1] - z;
    const d2 = dx * dx + dz * dz;
    if (d2 >= b2) continue;
    const qq = d2 + 40;
    let w = 1 / (qq * Math.sqrt(qq));
    if (d2 > a2) {
      const f = (Math.sqrt(d2) - r1) / (r2 - r1);
      w *= 1 - f * f * (3 - 2 * f);
    }
    sw += w;
    sh += w * c[k + 2];
  }
  out[0] = sw;
  out[1] = sh;
}
const _ws = new Float64Array(2);

/** Index (into X/Z) of the nearest listed centre point, and its squared distance in out[0]. */
function nearestOf(X: Float32Array, Z: Float32Array, list: Int32Array, x: number, z: number, out: Float64Array): number {
  let best = 1e12;
  let bi = 0;
  for (let k = 0; k < list.length; k++) {
    const i = list[k];
    const dx = X[i] - x;
    const dz = Z[i] - z;
    const d2 = dx * dx + dz * dz;
    if (d2 < best) {
      best = d2;
      bi = i;
    }
  }
  out[0] = best;
  return bi;
}

export const buildTrackScene = (track: TrackSpline, def: TrackDefinition): TrackScene => {
  if (def.longRoad || track.length > 4500) return buildLongHighwayScene(track, def);
  const group = new THREE.Group();
  const disposables: { dispose(): void }[] = [];
  const flat = !!def.flat;
  /** How far beyond the barrier the road's own ground reaches before the terrain takes over. */
  const shelf = flat ? 0.9 : SHELF;
  const N = Math.round(track.length / STEP);
  const ds = track.length / N;
  const sm = scratch();

  /* ── cross-sections ── */
  const X = new Float32Array(N);
  const Y = new Float32Array(N);
  const Z = new Float32Array(N);
  const LX = new Float32Array(N);
  const LZ = new Float32Array(N);
  const HW = new Float32Array(N);
  const BL = new Float32Array(N);
  const BR = new Float32Array(N);
  const K = new Float32Array(N);
  const S = new Float32Array(N);
  // Loose road (gravel) on each half of the road at each section.
  const looseL = new Uint8Array(N);
  const looseR = new Uint8Array(N);
  const kerbL: boolean[] = [];
  const kerbR: boolean[] = [];
  const sideL: Side[] = [];
  const sideR: Side[] = [];
  const corridor = { kind: 'track' as const, minLateral: 0, maxLateral: 0 };
  for (let i = 0; i < N; i++) {
    track.sample(i * ds, sm);
    S[i] = i * ds;
    looseL[i] = track.looseAt(i * ds, 1);
    looseR[i] = track.looseAt(i * ds, -1);
    X[i] = sm.position.x;
    Y[i] = sm.position.y;
    Z[i] = sm.position.z;
    LX[i] = sm.left.x;
    LZ[i] = sm.left.z;
    HW[i] = sm.width / 2;
    K[i] = sm.curvature;
    track.corridorAt(i * ds, 0, corridor);
    BL[i] = corridor.maxLateral;
    BR[i] = -corridor.minLateral;
    kerbL.push(sm.kerbL);
    kerbR.push(sm.kerbR);
    const cp = def.controlPoints[sm.cpIndex];
    sideL.push((cp.sideL as Side) ?? 'trees');
    sideR.push((cp.sideR as Side) ?? 'trees');
  }
  const W = (i: number): number => ((i % N) + N) % N;
  // Height across the width (crossfall, one-sided bumps) comes from the same function the tyres use.
  // (Only sections where some feature varies across the width pay for the lookup.)
  const latOn = new Uint8Array(N);
  if (track.hasLateralRelief) {
    for (let i = 0; i < N; i++) if (track.reliefAcross(S[i], 4) !== 0 || track.reliefAcross(S[i], -4) !== 0) latOn[W(i - 1)] = latOn[i] = latOn[W(i + 1)] = 1;
  }
  const across = (j: number, lat: number): number => (latOn[j] ? track.reliefAcross(S[j], lat) : 0);
  const P = (i: number, lat: number, y = 0): THREE.Vector3 => {
    const j = W(i);
    return new THREE.Vector3(X[j] + LX[j] * lat, Y[j] + across(j, lat) + y, Z[j] + LZ[j] * lat);
  };

  // How much of a rock cut stands on each side (0..1, eased across changes of scenery), and how tall it is.
  const cliffness = (tags: Side[]): Float32Array => {
    const raw = tags.map((t) => (t === 'cliff' ? 1 : 0));
    const out = new Float32Array(N);
    const win = 7;
    for (let i = 0; i < N; i++) {
      let a = 0;
      for (let j = -win; j <= win; j++) a += raw[W(i + j)];
      out[i] = a / (2 * win + 1);
    }
    return out;
  };
  const cliffL = cliffness(sideL);
  const cliffR = cliffness(sideR);
  const rockH = (i: number, seed: number): number => Math.max(1.4, 3.4 + 2.6 * (noise2((i * ds) / 37, seed) * 0.5 + 0.5) + 1.3 * noise2((i * ds) / 9, seed + 4.2));
  const sideBias = (t: Side): number => (t === 'field' ? 0 : t === 'cliff' ? 9 : t === 'rail' ? -7 : t === 'open' ? -5 : 1.5);

  /* ── terrain height field: the road's own height near the road, each side pulled up or down by what stands there ── */
  // [景] 林边的土坡高低起伏（参考视频里路两边是一人多高的土坡，不是平地）。
  const bankLift = (t: Side, i: number, seed: number): number => (flat || t !== 'trees' ? 0 : 4.2 * (vnoise((i * ds) / 46, seed, 3) + 0.6));
  const ctrl: number[] = []; // x, z, y triples
  for (let i = 0; i < N; i += 5) {
    ctrl.push(X[i], Z[i], Y[i]);
    const oL = BL[i] + 26;
    const oR = BR[i] + 26;
    ctrl.push(X[i] + LX[i] * oL, Z[i] + LZ[i] * oL, Y[i] + sideBias(sideL[i]) + bankLift(sideL[i], i, 1.7));
    ctrl.push(X[i] - LX[i] * oR, Z[i] - LZ[i] * oR, Y[i] + sideBias(sideR[i]) + bankLift(sideR[i], i, 8.3));
  }
  const smooth = (a: number, b: number, x: number): number => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };

  /*
   * [戊] Spatial lookups. Building the scenery used to visit every centre point and every height control point for
   * each terrain vertex and tree (0.3-0.6 s on a desktop, 0.5-1.5 s on a phone). Now:
   *  - nearest centre point: each 24 m cell keeps the short list of centre points that can be nearest to anywhere in it;
   *  - terrain height: the inverse-distance weights are split by a smooth cut-off into a near part (summed exactly over
   *    the control points close to the cell) and a far part (smooth, interpolated from a 24 m lattice).
   */
  const G = 24;
  const gb = track.bounds;
  const gPad = 520;
  const gx0 = gb.min.x - gPad;
  const gz0 = gb.min.z - gPad;
  const gnx = Math.ceil((gb.max.x - gb.min.x + 2 * gPad) / G);
  const gnz = Math.ceil((gb.max.z - gb.min.z + 2 * gPad) / G);
  const halfDiag = (G * Math.SQRT2) / 2;
  const cellOf = (x: number, z: number): number => {
    const ix = Math.min(gnx - 1, Math.max(0, Math.floor((x - gx0) / G)));
    const iz = Math.min(gnz - 1, Math.max(0, Math.floor((z - gz0) / G)));
    return iz * gnx + ix;
  };
  const centreIdx: number[] = [];
  for (let i = 0; i < N; i += 2) centreIdx.push(i);
  const nearLists: (Int32Array | undefined)[] = new Array(gnx * gnz);
  // Centre points bucketed by cell, so each cell's list comes from a few rings of neighbours, not the whole road.
  const buckets: number[][] = Array.from({ length: gnx * gnz }, () => []);
  for (const i of centreIdx) buckets[cellOf(X[i], Z[i])].push(i);
  const nearListOf = (cell: number): Int32Array => {
    let list = nearLists[cell];
    if (list) return list;
    const cix = cell % gnx;
    const ciz = Math.floor(cell / gnx);
    const cx = gx0 + (cix + 0.5) * G;
    const cz = gz0 + (ciz + 0.5) * G;
    // Grow rings of cells until no unseen cell can hold a point within (nearest + cell diagonal).
    const cand: number[] = [];
    let m = 1e12;
    for (let r = 0; r < Math.max(gnx, gnz); r++) {
      if (m < 1e12 && (r - 0.5) * G > Math.sqrt(m) + 2 * halfDiag) break;
      for (let iz = ciz - r; iz <= ciz + r; iz++) {
        if (iz < 0 || iz >= gnz) continue;
        for (let ix = cix - r; ix <= cix + r; ix++) {
          if (ix < 0 || ix >= gnx) continue;
          if (r > 0 && Math.abs(ix - cix) !== r && Math.abs(iz - ciz) !== r) continue;
          for (const i of buckets[iz * gnx + ix]) {
            cand.push(i);
            const dx = X[i] - cx;
            const dz = Z[i] - cz;
            const d2 = dx * dx + dz * dz;
            if (d2 < m) m = d2;
          }
        }
      }
    }
    const lim = (Math.sqrt(m) + 2 * halfDiag + 0.01) ** 2;
    const keep: number[] = [];
    for (const i of cand) {
      const dx = X[i] - cx;
      const dz = Z[i] - cz;
      if (dx * dx + dz * dz <= lim) keep.push(i);
    }
    list = Int32Array.from(keep);
    nearLists[cell] = list;
    return list;
  };
  const nearestCentre = (x: number, z: number): { i: number; d: number } => {
    const i = nearestOf(X, Z, nearListOf(cellOf(x, z)), x, z, _ws);
    return { i, d: Math.sqrt(_ws[0]) };
  };

  // Inverse-distance weights, split into a near part with compact support and a smooth far part.
  const R1 = 45;
  const R2 = 110;
  const nCtrl = ctrl.length / 3;
  const ctrlA = Float64Array.from(ctrl);
  /** Bilinear read of a field on a lattice of spacing `g` with `nxL` × `nzL` cells from (gx0, gz0). */
  const lattice = (f: Float32Array | Float64Array, g: number, nxL: number, nzL: number, x: number, z: number): number => latticeRead(f, gx0, gz0, g, nxL, nzL, x, z);
  // The far part of the weights changes slowly, and so does the distance to the road far from it: both live on a
  // lattice twice as coarse as the cells.
  const GF = 2 * G;
  const fnx = Math.ceil(gnx / 2);
  const fnz = Math.ceil(gnz / 2);
  const r1 = R1 * R1;
  const r2 = R2 * R2;
  const nodeD = minDistField(X, Z, N, 3, gx0, gz0, GF, fnx, fnz);
  const [farW, farH] = flat ? [new Float64Array(1), new Float64Array(1)] : farField(ctrlA, gx0, gz0, GF, fnx, fnz, R1, R2);
  /** Rough distance to the centre line (exact at the lattice nodes, within a cell size between them). */
  const roughDist = (x: number, z: number): number => lattice(nodeD, GF, fnx, fnz, x, z);
  const ctrlLists: (Int32Array | undefined)[] = new Array(gnx * gnz);
  const ctrlListOf = (cell: number): Int32Array => {
    let list = ctrlLists[cell];
    if (list) return list;
    const cx = gx0 + ((cell % gnx) + 0.5) * G;
    const cz = gz0 + (Math.floor(cell / gnx) + 0.5) * G;
    const lim = (R2 + halfDiag) ** 2;
    const keep: number[] = [];
    for (let k = 0; k < nCtrl; k++) {
      const dx = ctrlA[k * 3] - cx;
      const dz = ctrlA[k * 3 + 1] - cz;
      if (dx * dx + dz * dz <= lim) keep.push(k * 3);
    }
    list = Int32Array.from(keep);
    ctrlLists[cell] = list;
    return list;
  };
  /* ── [景] 地形改动：秋林的河谷（桥下）、雪林冰面路段两侧的冰湖、木屋村两侧的平地 ── */
  const snowTheme = (def.environment.theme as string) === 'snow';
  const river = flat ? null : riverSpec(def);
  const bridges = bridgeSpans(def);
  const RIVER_BANK = 13;
  const rivX: number[] = [];
  const rivZ: number[] = [];
  const rivW: number[] = [];
  let rivBox = { x0: 0, x1: 0, z0: 0, z1: 0 };
  if (river) {
    const curve = new THREE.SplineCurve(river.path);
    const n = Math.ceil(curve.getLength() / 3);
    for (let k = 0; k <= n; k++) {
      const p = curve.getPointAt(k / n);
      rivX.push(p.x);
      rivZ.push(p.y);
      rivW.push(riverWidthAt(river, k / n) / 2);
    }
    const pad = 40 + RIVER_BANK;
    rivBox = { x0: Math.min(...rivX) - pad, x1: Math.max(...rivX) + pad, z0: Math.min(...rivZ) - pad, z1: Math.max(...rivZ) + pad };
  }
  /** 到河中心线的距离和那里的半宽。 */
  const riverAt = (x: number, z: number): { d: number; hw: number } => {
    if (!river || x < rivBox.x0 || x > rivBox.x1 || z < rivBox.z0 || z > rivBox.z1) return { d: 1e9, hw: 0 };
    let best = 1e18;
    let bk = 0;
    for (let k = 0; k < rivX.length; k++) {
      const dx = rivX[k] - x;
      const dz = rivZ[k] - z;
      const d2 = dx * dx + dz * dz;
      if (d2 < best) {
        best = d2;
        bk = k;
      }
    }
    return { d: Math.sqrt(best), hw: rivW[bk] };
  };
  interface Lake { cx: number; cz: number; y: number; dx: number; dz: number; hl: number; hw: number; s0: number; s1: number }
  const lakes: Lake[] = [];
  if (!flat && snowTheme) {
    for (const sp of iceSpans(track)) {
      const mid = (sp.s0 + sp.s1) / 2;
      const i = W(Math.round(mid / ds));
      const t = track.sample(mid, scratch()).tangent;
      const l = Math.hypot(t.x, t.z) || 1;
      lakes.push({ cx: X[i], cz: Z[i], y: Y[i] - 0.32, dx: t.x / l, dz: t.z / l, hl: (sp.s1 - sp.s0) / 2 + 36, hw: 52, s0: sp.s0, s1: sp.s1 });
    }
  }
  const lakeAt = (lk: Lake, x: number, z: number): number => {
    const ox = x - lk.cx;
    const oz = z - lk.cz;
    const lx = ox * lk.dx + oz * lk.dz;
    const lz = -ox * lk.dz + oz * lk.dx;
    const a = Math.atan2(lz, lx);
    const wob = 1 + 0.1 * Math.sin(a * 3 + lk.cx) + 0.06 * Math.sin(a * 7 + lk.cx * 2.3);
    return Math.hypot(lx / lk.hl, lz / lk.hw) / wob;
  };
  const villages = snowTheme ? villageGuessSpans(def) : [];
  /** 景包的地形改动，叠在原来的高度上。iN 是最近的路段（-1 表示离路很远）。 */
  const modH = (x: number, z: number, h: number, dC: number, reach: number, iN: number): number => {
    let out = h;
    const sN = iN >= 0 ? S[iN] : -1;
    if (river) {
      const r = riverAt(x, z);
      if (r.d < r.hw + RIVER_BANK) {
        const edge = r.d - r.hw;
        const t = sstep(-1.5, RIVER_BANK, edge);
        const bed = river.level - 1.8 + 1.3 * sstep(-r.hw, 0, edge);
        const top = Math.max(h, river.level + 2.5);
        const target = bed + (top - bed) * Math.pow(t, 1.35);
        const m = iN >= 0 && !inSpans(bridges, sN, 4) ? sstep(reach + 5, reach + 24, dC) : 1;
        out += (target - out) * m;
      }
    }
    for (const lk of lakes) {
      const e = lakeAt(lk, x, z);
      if (e > 1.15) continue;
      const t = 1 - sstep(0.82, 1.12, e);
      const own = iN >= 0 && sN > lk.s0 - 50 && sN < lk.s1 + 50;
      const m = iN < 0 ? 1 : own ? sstep(reach + 0.5, reach + 7, dC) : sstep(reach + 6, reach + 26, dC);
      out += (lk.y - 0.7 - out) * t * m;
    }
    if (iN >= 0 && villages.length && inSpans(villages, sN, 25) && dC < reach + 50) {
      const t = 1 - sstep(reach + 30, reach + 50, dC);
      out += (Y[iN] + 0.3 - out) * t;
    }
    return out;
  };

  /** Terrain height given the distance to the centre line and the barrier reach there. */
  const heightFrom = (x: number, z: number, dCentre: number, reach: number, iN = -1): number => modH(x, z, heightBase(x, z, dCentre, reach), dCentre, reach, iN);
  const heightBase = (x: number, z: number, dCentre: number, reach: number): number => {
    // Distance to the nearest height control point (centre line, or the side points reach + 26 m out).
    const side = reach + 26;
    const d = dCentre <= side ? Math.min(dCentre, side - dCentre) : dCentre - side;
    // Flat ground: a field just below the road, hills only well away from it.
    if (flat) return -0.3 + smooth(130, 420, d) * (8 + 24 * (noise2(x / 120, z / 120) * 0.5 + 0.5) + 60 * smooth(260, 620, d));
    let sw = lattice(farW, GF, fnx, fnz, x, z);
    let sh = lattice(farH, GF, fnx, fnz, x, z);
    if (dCentre < R2 + reach + 40) {
      nearSum(ctrlA, ctrlListOf(cellOf(x, z)), x, z, R1, R2, _ws);
      sw += _ws[0];
      sh += _ws[1];
    }
    const far = smooth(45, 260, d);
    // [景] 多一层起伏（缓丘），近路弱、远处强。
    const roll = fbm(x / 95, z / 95, 5) * 12 * smooth(18, 80, d);
    const farB = smooth(35, 220, d);
    return sh / Math.max(sw, 1e-12) + noise2(x / 23, z / 23) * 1.6 * smooth(8, 40, d) + roll + farB * (20 + 34 * (noise2(x / 120, z / 120) * 0.5 + 0.5)) + far * 60 * smooth(200, 520, d);
  };
  /** Far from the road (beyond `FAR` m) the exact nearest-point search is skipped. */
  const FAR = 150;
  const heightAt = (x: number, z: number): number => {
    const r = roughDist(x, z);
    if (r > FAR + G) return heightFrom(x, z, r, 7);
    const near = nearestCentre(x, z);
    return heightFrom(x, z, near.d, Math.max(BL[near.i], BR[near.i]), near.i);
  };

  /* ── theme & sun direction ── */
  const isSnow = (def.environment.theme as string) === 'snow';
  const isRally = !flat;
  const startSm = track.sample(0, scratch());
  const baseSun = startSm.tangent.clone();
  const baseLeft = startSm.left.clone();
  // Position low golden sun ~28 deg ahead-left of grid tangent so pines cast diagonal shadows across the road
  const sunDir = isRally
    ? new THREE.Vector3(
        baseSun.x * 0.88 + baseLeft.x * 0.47,
        isSnow ? 0.22 : 0.27,
        baseSun.z * 0.88 + baseLeft.z * 0.47,
      ).normalize()
    : new THREE.Vector3(-0.62, 0.2, -0.76).normalize();

  /* ── road, verges, barriers ── */
  const soup = new Soup(N * 48);
  const cAsphalt = lin(PAL.asphalt);
  const cAsphaltDark = lin(PAL.asphaltDark);
  const cPaint = lin(PAL.paint);
  const cYellow = lin(PAL.paintYellow);
  const cRed = lin(PAL.kerbRed);
  // [景] 秋林：橄榄黄绿的草、赭土、暖灰岩；雪林：白雪、蓝影、蓝灰岩。
  const cGrass = lin(isSnow ? 0xe3e9f2 : isRally ? 0x8f8044 : PAL.grass);
  const cGrassDark = lin(isSnow ? 0xccd8ea : isRally ? 0x7b6f3c : PAL.grassDark);
  const cEarth = lin(isSnow ? 0xd3deec : isRally ? 0x8b6a4a : PAL.earth);
  const cRock = lin(isSnow ? 0x7d8796 : isRally ? 0x8a8278 : PAL.rock);
  const cRockDark = lin(isSnow ? 0x606b7c : isRally ? 0x6e675e : PAL.rockDark);
  const cRail = lin(PAL.rail);
  const cRailDark = lin(PAL.railDark);
  const cInk = lin(INK);
  type RGB = [number, number, number];
  let triangles = 0;

  const ribbon = (latA: (i: number) => number, latB: (i: number) => number, y: number, colour: (i: number) => RGB | null): void => {
    for (let i = 0; i < N; i++) {
      const c = colour(i);
      if (!c) continue;
      const j = W(i + 1);
      soup.quad(P(i, latA(i), y), P(i, latB(i), y), P(j, latB(j), y), P(j, latA(j), y), c);
    }
  };
  const kerbW = TRACK.kerbWidth;

  if (isRally) {
    // Dedicated UV-mapped PBR Rally Road (Dirt or Snow) with compacted twin wheel ruts & surface normal grain
    const rPos: number[] = [];
    const rUv: number[] = [];
    const pushV = (p: THREE.Vector3, u: number, v: number): void => {
      rPos.push(p.x, p.y, p.z);
      rUv.push(u, v);
    };
    const vStep = 1 / 12;
    for (let i = 0; i < N; i++) {
      const j = W(i + 1);
      const v0 = S[i] * vStep;
      const v1 = (i === N - 1 ? track.length : S[j]) * vStep;
      const L0 = P(i, HW[i], 0);
      const M0 = P(i, 0, 0.02);
      const R0 = P(i, -HW[i], 0);
      const L1 = P(j, HW[j], 0);
      const M1 = P(j, 0, 0.02);
      const R1 = P(j, -HW[j], 0);
      // Left half [u: 0..0.5]
      pushV(L0, 0, v0);
      pushV(M0, 0.5, v0);
      pushV(M1, 0.5, v1);
      pushV(L0, 0, v0);
      pushV(M1, 0.5, v1);
      pushV(L1, 0, v1);
      // Right half [u: 0.5..1.0]
      pushV(M0, 0.5, v0);
      pushV(R0, 1, v0);
      pushV(R1, 1, v1);
      pushV(M0, 0.5, v0);
      pushV(R1, 1, v1);
      pushV(M1, 0.5, v1);
    }
    const surfGeo = new THREE.BufferGeometry();
    surfGeo.setAttribute('position', new THREE.Float32BufferAttribute(rPos, 3));
    surfGeo.setAttribute('uv', new THREE.Float32BufferAttribute(rUv, 2));
    surfGeo.computeVertexNormals();
    const rTex = getRoadTextures(isSnow ? 'snow' : 'dirt');
    const surfMat = new THREE.MeshStandardMaterial({
      map: rTex.map,
      normalMap: rTex.normalMap,
      normalScale: new THREE.Vector2(isSnow ? 0.6 : 0.58, isSnow ? 0.6 : 0.58),
      roughnessMap: rTex.roughnessMap,
      roughness: isSnow ? 0.84 : 0.98,
      metalness: 0.01,
    });
    const surfMesh = new THREE.Mesh(surfGeo, surfMat);
    surfMesh.receiveShadow = true;
    surfMesh.matrixAutoUpdate = false;
    group.add(surfMesh);
    disposables.push(surfGeo, surfMat);
    triangles += N * 4;

    // Sculpted verges / snowbanks blending outer road shoulders into surrounding terrain
    const vergeY = isSnow ? 0.24 : 0.04;
    ribbon((i) => BL[i], (i) => HW[i], vergeY, (i) => (noise2((i * ds) / 14, 1.3) > 0.1 ? cGrassDark : cGrass));
    ribbon((i) => -HW[i], (i) => -BR[i], vergeY, (i) => (noise2((i * ds) / 14, 8.6) > 0.1 ? cGrassDark : cGrass));
    // [景] 路肩比路面高出 vergeY：补上路边的竖面，不然从低处能透过缝看到下面
    for (let i = 0; i < N; i++) {
      const j = W(i + 1);
      if (bridges.length && inSpans(bridges, S[i], 0)) continue;
      for (const sg of [1, -1]) {
        const a = P(i, sg * HW[i], vergeY);
        const b = P(j, sg * HW[j], vergeY);
        const c = P(j, sg * HW[j], -0.12);
        const d = P(i, sg * HW[i], -0.12);
        soup.quad(a, b, c, d, cGrassDark);
        soup.quad(b, a, d, c, cGrassDark);
      }
    }

    // Subtle organic washboard ripples on rally surface
    const cRip = lin(isSnow ? 0xaabbd4 : 0x5c4631);
    for (const wb of track.washboards) {
      for (let x = wb.wavelength; x < wb.len - wb.wavelength; x += wb.wavelength) {
        const s0 = wb.s0 + x - 0.16;
        const s1 = wb.s0 + x + 0.16;
        const hw = track.sample(s0, sm).width / 2 - 0.35;
        const a = track.trackToWorld(s0, hw);
        const b = track.trackToWorld(s0, -hw);
        const c = track.trackToWorld(s1, -hw);
        const d = track.trackToWorld(s1, hw);
        const f = track.wrapS(wb.s0 + x) / ds;
        const i0 = Math.floor(f);
        const y = Y[W(i0)] + (Y[W(i0 + 1)] - Y[W(i0)]) * (f - i0) + 0.025;
        for (const q of [a, b, c, d]) q.y = y;
        soup.quad(a, b, c, d, cRip);
      }
    }
  } else {
    // Original flat paved circuit dressing
    const cGravel = lin(PAL.gravel);
    const cGravelDark = lin(PAL.gravelDark);
    const cGravelLight = lin(PAL.gravelLight);
    const gravelTone = (i: number, seed: number): RGB => {
      const n = noise2((i * ds) / 5.5, seed);
      return n > 0.35 ? cGravelLight : n < -0.4 ? cGravelDark : cGravel;
    };
    const loose = (i: number, side: number): boolean => (side > 0 ? looseL[i] : looseR[i]) === 1;
    const tarmacOr = (side: number, c: RGB, seed: number) => (i: number): RGB => (loose(i, side) ? gravelTone(i, seed) : c);
    ribbon((i) => HW[i], (i) => HW[i] * 0.42, 0, tarmacOr(1, cAsphalt, 1.1));
    ribbon((i) => HW[i] * 0.42, () => 0, 0, tarmacOr(1, cAsphaltDark, 2.3));
    ribbon(() => 0, (i) => -HW[i] * 0.42, 0, tarmacOr(-1, cAsphaltDark, 3.7));
    ribbon((i) => -HW[i] * 0.42, (i) => -HW[i], 0, tarmacOr(-1, cAsphalt, 4.1));
    ribbon((i) => HW[i] - 0.22, (i) => HW[i] - 0.38, 0.02, (i) => (loose(i, 1) ? null : cPaint));
    ribbon((i) => -HW[i] + 0.38, (i) => -HW[i] + 0.22, 0.02, (i) => (loose(i, -1) ? null : cPaint));
    ribbon((i) => HW[i] + 0.02, (i) => HW[i] - 0.1, 0.022, () => cInk);
    ribbon((i) => -HW[i] + 0.1, (i) => -HW[i] - 0.02, 0.022, () => cInk);
    ribbon((i) => HW[i] + kerbW, (i) => HW[i], 0.012, (i) => (kerbL[i] ? ((i >> 1) % 2 ? cRed : cPaint) : null));
    ribbon((i) => -HW[i], (i) => -HW[i] - kerbW, 0.012, (i) => (kerbR[i] ? ((i >> 1) % 2 ? cRed : cPaint) : null));
    ribbon((i) => BL[i], (i) => HW[i] + (kerbL[i] ? kerbW : 0), 0, (i) => ((i >> 3) % 2 === 0 ? cGrassDark : cGrass));
    ribbon((i) => -HW[i] - (kerbR[i] ? kerbW : 0), (i) => -BR[i], 0, (i) => ((i >> 3) % 2 === 0 ? cGrassDark : cGrass));
    for (let r = 0; r < 2; r++) {
      for (let c = 0; c < 10; c++) {
        const hw = HW[0];
        const a = hw - (c * 2 * hw) / 10;
        const b = hw - ((c + 1) * 2 * hw) / 10;
        const z0 = r * 0.6 - 0.6;
        const p0 = track.trackToWorld(z0, a);
        const p1 = track.trackToWorld(z0, b);
        const p2 = track.trackToWorld(z0 + 0.6, b);
        const p3 = track.trackToWorld(z0 + 0.6, a);
        for (const p of [p0, p1, p2, p3]) p.y += 0.024;
        soup.quad(p0, p1, p2, p3, (r + c) % 2 ? cPaint : cInk);
      }
    }
    for (let g = 0; g < 12; g++) {
      const slot = track.gridSlot(g);
      const s0 = slot.s + 2.6;
      const l0 = slot.lateral;
      const a = track.trackToWorld(s0, l0 + 1.1);
      const b = track.trackToWorld(s0, l0 - 1.1);
      const c = track.trackToWorld(s0 + 0.16, l0 - 1.1);
      const d = track.trackToWorld(s0 + 0.16, l0 + 1.1);
      for (const p of [a, b, c, d]) p.y += 0.024;
      soup.quad(a, b, c, d, cPaint);
    }
  }

  // Roadside slopes, rocky cuts & guardrails/snowbanks
  const buildSide = (sign: 1 | -1, B: Float32Array, tags: Side[], cliff: Float32Array, seed: number): void => {
    const lat = (i: number, extra = 0): number => sign * (B[W(i)] + extra);
    const top = (i: number): number => rockH(W(i), seed) * cliff[W(i)];
    const outerY = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const p = P(i, lat(i, shelf));
      outerY[i] = heightAt(p.x, p.z);
    }
    const outer = (i: number): THREE.Vector3 => {
      const p = P(i, lat(i, shelf));
      p.y = outerY[W(i)];
      return p;
    };
    const face = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, col: RGB): void => {
      if (sign > 0) soup.quad(a, b, c, d, col);
      else soup.quad(a, d, c, b, col);
    };
    for (let i = 0; i < N; i++) {
      // [景] 桥下是空的：河谷那一段不铺路肩斜坡。
      if (bridges.length && inSpans(bridges, S[i], 0) && inSpans(bridges, S[W(i + 1)], 0)) continue;
      const c0 = cliff[i];
      const c1 = cliff[W(i + 1)];
      const rocky = c0 > 0.06 || c1 > 0.06;
      const h0 = top(i);
      const h1 = top(i + 1);
      const lean0 = sign * h0 * 0.28;
      const lean1 = sign * h1 * 0.28;
      const base0 = P(i, lat(i));
      const base1 = P(i + 1, lat(i + 1));
      const o0 = outer(i);
      const o1 = outer(i + 1);
      if (rocky) {
        const t0 = P(i, lat(i) + lean0, h0);
        const t1 = P(i + 1, lat(i + 1) + lean1, h1);
        const m0 = P(i, lat(i) + lean0 * 0.35, h0 * 0.5);
        const m1 = P(i + 1, lat(i + 1) + lean1 * 0.35, h1 * 0.5);
        const dark = noise2((i * ds) / 6, seed + 9) > 0;
        face(base0, base1, m1, m0, dark ? cRockDark : cRock);
        face(m0, m1, t1, t0, dark ? cRock : cRockDark);
        face(t0, t1, o1, o0, isSnow ? cGrass : cGrassDark);
      } else {
        const tag = tags[i];
        if (tag === 'trees') {
          const b0 = P(i, lat(i, 1.3), isSnow ? 0.85 : 0.55);
          const b1 = P(i + 1, lat(i + 1, 1.3), isSnow ? 0.85 : 0.55);
          face(base0, base1, b1, b0, cEarth);
          face(b0, b1, o1, o0, cGrassDark);
        } else {
          face(base0, base1, o1, o0, noise2((i * ds) / 11, seed) > 0 ? cGrassDark : cGrass);
        }
      }
      const s0 = o0.clone();
      const s1 = o1.clone();
      s0.y -= 3;
      s1.y -= 3;
      face(o0, o1, s1, s0, cGrassDark);
      face(o1, o0, s0, s1, cGrassDark);

      // Guard rail on paved tracks or exposed cliff drops（[景] 路边物品归物品包：PROPS_V2 打开后不再画）
      if (PROPS_V2) continue;
      if (!isRally && c0 < 0.5 && tags[i] !== 'trees') {
        const inset = -sign * 0.25;
        const r0 = P(i, lat(i) + inset, 0.42);
        const r1 = P(i + 1, lat(i + 1) + inset, 0.42);
        const r2 = P(i + 1, lat(i + 1) + inset, 0.78);
        const r3 = P(i, lat(i) + inset, 0.78);
        face(r0, r1, r2, r3, cRail);
        face(r1, r0, r3, r2, cRailDark);
      } else if (isRally && !isSnow && tags[i] === 'rail' && c0 < 0.4 && Math.abs(K[i]) < 1 / 120) {
        // Low rustic wooden/steel bridge rail on exposed straight drops only (corners get rally tape!)
        const inset = -sign * 0.25;
        const r0 = P(i, lat(i) + inset, 0.45);
        const r1 = P(i + 1, lat(i + 1) + inset, 0.45);
        const r2 = P(i + 1, lat(i + 1) + inset, 0.68);
        const r3 = P(i, lat(i) + inset, 0.68);
        face(r0, r1, r2, r3, cRail);
        face(r1, r0, r3, r2, cRailDark);
      }
    }
  };
  buildSide(1, BL, sideL, cliffL, 3.7);
  buildSide(-1, BR, sideR, cliffR, 12.9);

  // Start gate: full red-white gantry only on flat circuits; subtle roadside rally timing markers on dirt/snow stages
  if (PROPS_V2) {
    // [景] 起点门架 / 计时桩归物品包
  } else if (flat) {
    const hw = HW[0] + 1.2;
    const yaw = Math.atan2(LX[0], LZ[0]);
    soup.box(P(0, hw, 2.6), 0.16, 2.6, 0.16, yaw, cInk);
    soup.box(P(0, -hw, 2.6), 0.16, 2.6, 0.16, yaw, cInk);
    for (let c = 0; c < 12; c++) {
      const a = hw - (c * 2 * hw) / 12 - hw / 12;
      soup.box(P(0, a, 5.3), 0.12, 0.42, hw / 12, yaw, c % 2 ? cPaint : cRed);
    }
  } else {
    // Sleek narrow start timing stakes set well clear of the verge
    const hw = HW[0] + 1.35;
    const yaw = Math.atan2(LX[0], LZ[0]);
    for (const sgn of [1, -1]) {
      soup.box(P(0, sgn * hw, 0.55), 0.05, 0.55, 0.05, yaw, cInk);
    }
  }

  const roadGeo = soup.build();
  const roadMat = isRally
    ? new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.94, metalness: 0.02 })
    : toonMat({ vertexColors: true });
  const road = new THREE.Mesh(roadGeo, roadMat);
  if (isRally) road.receiveShadow = true;
  road.matrixAutoUpdate = false;
  group.add(road);
  disposables.push(roadGeo, roadMat);
  triangles += soup.triangles;

  /* ── terrain ── [景] 平滑法线的索引网格，顶点色分草地 / 干草 / 林下 / 裸土 / 岩石 / 远景，乘一张细节贴图 ── */
  let terrainY = heightAt;
  {
    const b = track.bounds;
    const pad = 420;
    const q = visQuality();
    const cell = flat ? 12 : q === 'high' ? 8 : q === 'mid' ? 10 : 12;
    const x0 = b.min.x - pad;
    const z0 = b.min.z - pad;
    const nx = Math.ceil((b.max.x - b.min.x + 2 * pad) / cell);
    const nz = Math.ceil((b.max.z - b.min.z + 2 * pad) / cell);
    const H = new Float32Array((nx + 1) * (nz + 1));
    const D = new Float32Array((nx + 1) * (nz + 1));
    for (let iz = 0; iz <= nz; iz++) {
      for (let ix = 0; ix <= nx; ix++) {
        const x = x0 + ix * cell;
        const z = z0 + iz * cell;
        const r = roughDist(x, z);
        const near = r > FAR + G ? { i: 0, d: r } : nearestCentre(x, z);
        const reach = r > FAR + G ? 7 : Math.max(BL[near.i], BR[near.i]);
        const h = heightFrom(x, z, near.d, reach, r > FAR + G ? -1 : near.i);
        H[iz * (nx + 1) + ix] = flat ? h : h - 4 * (1 - smooth(reach + shelf - 5, reach + shelf + 1, near.d));
        D[iz * (nx + 1) + ix] = near.d;
      }
    }
    const hAt = (ix: number, iz: number): number => H[Math.min(nz, Math.max(0, iz)) * (nx + 1) + Math.min(nx, Math.max(0, ix))];
    const nv = (nx + 1) * (nz + 1);
    const pos = new Float32Array(nv * 3);
    const col = new Float32Array(nv * 3);
    const uvs = new Float32Array(nv * 2);
    // 调色（集群说明里的秋林 / 雪林配色）
    const P3 = (hex: number): RGB => lin(hex);
    const cOlive = P3(0x8a8540);
    const cOliveL = P3(0xa5904a);
    const cGold = P3(0xc9994a);
    const cFloor = P3(0x6c5a34);
    const cDirt = P3(0x8b6a4a);
    const cRockT = P3(0x8a8278);
    const cWet = P3(0x5a5247);
    const cVerge = P3(0x8a7448);
    const cHaze = P3(isSnow ? 0xb9c8da : 0x7b876c);
    const cSnow = P3(0xe9eef5);
    const cSnowShade = P3(0xc9d7ea);
    const cSnowRock = P3(0x7b8594);
    const mixc = (o: RGB, a: RGB, t: number): void => {
      o[0] += (a[0] - o[0]) * t;
      o[1] += (a[1] - o[1]) * t;
      o[2] += (a[2] - o[2]) * t;
    };
    const cRGB: RGB = [0, 0, 0];
    for (let iz = 0; iz <= nz; iz++) {
      for (let ix = 0; ix <= nx; ix++) {
        const k = iz * (nx + 1) + ix;
        const x = x0 + ix * cell;
        const z = z0 + iz * cell;
        const y = H[k];
        pos[k * 3] = x;
        pos[k * 3 + 1] = y;
        pos[k * 3 + 2] = z;
        uvs[k * 2] = x / 5;
        uvs[k * 2 + 1] = z / 5;
        const dist = D[k];
        const slope = Math.max(Math.abs(hAt(ix + 1, iz) - hAt(ix - 1, iz)), Math.abs(hAt(ix, iz + 1) - hAt(ix, iz - 1))) / (2 * cell);
        if (!isRally) {
          const base: RGB = slope > 0.72 ? cRock : noise2(x / 31, z / 31) > 0 ? cGrass : cGrassDark;
          cRGB[0] = base[0];
          cRGB[1] = base[1];
          cRGB[2] = base[2];
          mixc(cRGB, lin(PAL.mountainNear), 0.85 * smooth(140, 520, dist));
        } else if (isSnow) {
          const n1 = fbm(x / 35, z / 35, 2) * 0.5 + 0.5;
          cRGB[0] = cSnow[0];
          cRGB[1] = cSnow[1];
          cRGB[2] = cSnow[2];
          mixc(cRGB, cSnowShade, 0.55 * n1);
          mixc(cRGB, cSnowShade, 0.5 * sstep(-0.1, 0.4, noise2(x / 60, z / 60)) * sstep(25, 60, dist));
          // 陡坡上露出岩石（斑驳的）
          const rockT = sstep(0.62, 0.95, slope + 0.2 * fbm(x / 14, z / 14, 7));
          mixc(cRGB, cSnowRock, rockT);
          mixc(cRGB, cHaze, 0.55 * smooth(180, 700, dist));
        } else {
          const n1 = fbm(x / 42, z / 42, 2) * 0.5 + 0.5;
          const n2 = fbm(x / 21, z / 21, 9);
          cRGB[0] = cOlive[0];
          cRGB[1] = cOlive[1];
          cRGB[2] = cOlive[2];
          mixc(cRGB, cOliveL, n1);
          mixc(cRGB, cGold, 0.75 * sstep(0.12, 0.5, n2));
          // 林下：落叶和阴影，偏褐
          mixc(cRGB, cFloor, 0.55 * sstep(-0.3, 0.2, noise2(x / 60, z / 60)) * sstep(20, 45, dist));
          // 坡上裸土、陡处岩石
          mixc(cRGB, cDirt, sstep(0.38, 0.7, slope + 0.15 * n2));
          mixc(cRGB, cRockT, sstep(0.75, 1.05, slope));
          // 路边一圈：土和草混着
          mixc(cRGB, cVerge, 0.6 * (1 - sstep(8, 22, dist)));
          if (river) {
            const rv = riverAt(x, z);
            if (rv.d < rv.hw + RIVER_BANK + 4) {
              const e = rv.d - rv.hw;
              mixc(cRGB, cDirt, 0.6 * (1 - sstep(4, RIVER_BANK + 4, e)));
              mixc(cRGB, cWet, 1 - sstep(-1, 3, e));
            }
          }
          mixc(cRGB, cHaze, 0.5 * smooth(200, 750, dist));
        }
        col[k * 3] = cRGB[0];
        col[k * 3 + 1] = cRGB[1];
        col[k * 3 + 2] = cRGB[2];
      }
    }
    const index = new Uint32Array(nx * nz * 6);
    let o = 0;
    for (let iz = 0; iz < nz; iz++) {
      for (let ix = 0; ix < nx; ix++) {
        const a = iz * (nx + 1) + ix;
        const bq = a + 1;
        const d = a + nx + 1;
        const c = d + 1;
        index[o++] = a;
        index[o++] = d;
        index[o++] = c;
        index[o++] = a;
        index[o++] = c;
        index[o++] = bq;
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(new THREE.BufferAttribute(index, 1));
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const mat = isRally
      ? new THREE.MeshStandardMaterial({ vertexColors: true, roughness: isSnow ? 0.82 : 0.96, metalness: 0, map: isSnow ? null : getGroundDetailTex() })
      : toonMat({ vertexColors: true });
    const mesh = new THREE.Mesh(geo, mat);
    if (isRally) mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    group.add(mesh);
    disposables.push(geo, mat);
    triangles += nx * nz * 2;
    terrainY = (x: number, z: number): number => {
      const fx = Math.min(nx - 1e-6, Math.max(0, (x - x0) / cell));
      const fz = Math.min(nz - 1e-6, Math.max(0, (z - z0) / cell));
      const ix = Math.floor(fx);
      const iz = Math.floor(fz);
      const u = fx - ix;
      const w = fz - iz;
      const a = hAt(ix, iz);
      const c = hAt(ix + 1, iz + 1);
      return u >= w ? a + u * (hAt(ix + 1, iz) - a) + w * (c - hAt(ix + 1, iz)) : a + w * (hAt(ix, iz + 1) - a) + u * (c - hAt(ix, iz + 1));
    };
  }

  const shelfY = (j: number, sign: 1 | -1, out: number, x: number, z: number): number => {
    const B = sign > 0 ? BL[j] : BR[j];
    if (flat || out >= B + shelf) return terrainY(x, z);
    const outer = heightAt(X[j] + LX[j] * sign * (B + shelf), Z[j] + LZ[j] * sign * (B + shelf));
    const tag = sign > 0 ? sideL[j] : sideR[j];
    const c = (sign > 0 ? cliffL : cliffR)[j];
    if (c > 0.06) {
      const h = rockH(j, sign > 0 ? 3.7 : 12.9) * c;
      const from = B + h * 0.28;
      return lerpY(Y[j] + across(j, sign * from) + h, outer, (out - from) / Math.max(0.1, B + shelf - from));
    }
    const from = tag === 'trees' ? B + 1.3 : B;
    const base = Y[j] + across(j, sign * from) + (tag === 'trees' ? (isSnow ? 0.85 : 0.55) : 0);
    return lerpY(base, outer, (out - from) / (B + shelf - from));
  };
  const lerpY = (a: number, b: number, f: number): number => a + (b - a) * Math.min(1, Math.max(0, f));

  /* ── Reserve Alpine Chalet yards in Snow stage so trees never poke through chalets ── */
  const chaletSpots: { i: number; sign: 1 | -1; x: number; z: number; y: number; yaw: number }[] = [];
  if (isRally && isSnow && !PROPS_V2) {
    for (let i = 28; i < N - 20; i += Math.round(68 / ds)) {
      const sign = (chaletSpots.length % 2 === 0 ? -1 : 1) as 1 | -1;
      const out = (sign > 0 ? BL[i] : BR[i]) + 6.8;
      const cp = P(i, sign * out, 0);
      const nb = nearestCentre(cp.x, cp.z);
      if (nb.d < Math.max(BL[nb.i], BR[nb.i]) + 4.8) continue;
      chaletSpots.push({
        i,
        sign,
        x: cp.x,
        z: cp.z,
        y: shelfY(i, sign, out, cp.x, cp.z),
        yaw: Math.atan2(LX[i], LZ[i]),
      });
    }
  }

  /* ── [景] 看得见的地面高度（路面、路肩、林边斜坡、地形网格），植被和物品包都用它 ── */
  const vergeLift = isSnow ? 0.24 : 0.04;
  const groundAt = (x: number, z: number): number => {
    if (flat) return terrainY(x, z);
    const r = roughDist(x, z);
    if (r > FAR + G) return terrainY(x, z);
    const near = nearestCentre(x, z);
    const j = near.i;
    const lat = (x - X[j]) * LX[j] + (z - Z[j]) * LZ[j];
    const sign = (lat >= 0 ? 1 : -1) as 1 | -1;
    const out = Math.abs(lat);
    const B = sign > 0 ? BL[j] : BR[j];
    if (out <= HW[j]) return Y[j] + across(j, lat);
    if (bridges.length && inSpans(bridges, S[j], 0)) return out <= B ? Y[j] : terrainY(x, z);
    if (out <= B) return Y[j] + across(j, sign * out) + vergeLift;
    if (out < B + shelf) return shelfY(j, sign, out, x, z);
    return terrainY(x, z);
  };

  /* ── [景] 树林、草丛、灌木、落叶、石头、雪堆：全部实例化，按格子分级（近处细、远处简、草和石头远了不画） ── */
  const kit = isRally ? buildKit(isSnow ? 'snow' : 'autumn') : null;
  const scatter = kit ? new Scatter(kit.kinds, 160) : null;
  const riverRocks: { x: number; z: number; r: number }[] = [];
  if (kit && scatter) {
    disposables.push(kit);
    const Dn = visDensity();
    const R = rng(4321);
    const C = kit.colors;
    const TAU = Math.PI * 2;
    const reachAt = (i: number): number => Math.max(BL[i], BR[i]);
    /** 离所有路段都至少 margin 米（从护栏线算）。 */
    const clearOfRoad = (x: number, z: number, margin: number): boolean => {
      const nb = nearestCentre(x, z);
      return nb.d > reachAt(nb.i) + margin;
    };
    /** 水里、冰湖上、旧木屋院子里不长树。 */
    const wet = (x: number, z: number, pad: number): boolean => {
      if (river) {
        const rv = riverAt(x, z);
        if (rv.d < rv.hw + pad) return true;
      }
      for (const lk of lakes) if (lakeAt(lk, x, z) < 1.03 + pad * 0.01) return true;
      if (!PROPS_V2) for (const ch of chaletSpots) if ((x - ch.x) ** 2 + (z - ch.z) ** 2 < 70) return true;
      return false;
    };
    /** 雪图木屋村那一段：两边留出空地给物品包。 */
    const villageAt = (i: number): boolean => villages.length > 0 && inSpans(villages, S[i], 6);
    // 秋林里的“秋色团”：大片噪声决定这一片秋树多不多。
    const autumnPatch = (x: number, z: number): number => sstep(0.05, 0.5, vnoise(x / 85, z / 85, 21));
    const addTree = (x: number, z: number, y: number, big: number): void => {
      const r = R();
      const yaw = R() * TAU;
      const sc = (0.78 + R() * 0.5) * big;
      const sy = sc * (0.88 + R() * 0.35);
      const lean = (R() - 0.5) * 0.06;
      if (isSnow) {
        if (r < 0.5) scatter.add(VK.pineA, x, y, z, yaw, sc, sy, sc, pick(C.pine, R(), 0.1, R()), lean, lean);
        else if (r < 0.85) scatter.add(VK.pineB, x, y, z, yaw, sc, sy, sc, pick(C.pine, R(), 0.1, R()), lean, lean);
        else scatter.add(VK.larch, x, y, z, yaw, sc, sy, sc, pick(C.larch, R(), 0.1, R()), lean, lean);
        return;
      }
      const aut = 0.12 + 0.38 * autumnPatch(x, z);
      if (r < 1 - aut) {
        if (R() < 0.55) scatter.add(VK.pineA, x, y, z, yaw, sc, sy, sc, pick(C.pine, R(), 0.1, R()), lean, lean);
        else scatter.add(VK.pineB, x, y, z, yaw, sc, sy, sc, pick(C.pine, R(), 0.1, R()), lean, lean);
      } else if (R() < 0.75) {
        scatter.add(VK.larch, x, y, z, yaw, sc, sy, sc, pick(C.larch, R(), 0.12, R()), lean, lean);
      } else {
        scatter.add(VK.broad, x, y, z, yaw, sc * 1.05, sy, sc * 1.05, pick(C.broad, R(), 0.12, R()), lean, lean);
      }
    };
    const sidePoint = (i: number, sign: 1 | -1, out: number, f: number): [number, number] => {
      const j = W(i + 1);
      const x = X[i] + (X[j] - X[i]) * f + (LX[i] + (LX[j] - LX[i]) * f) * sign * out;
      const z = Z[i] + (Z[j] - Z[i]) * f + (LZ[i] + (LZ[j] - LZ[i]) * f) * sign * out;
      return [x, z];
    };
    const poisson = (mean: number): number => {
      let n = Math.floor(mean);
      if (R() < mean - n) n++;
      return n;
    };

    // 1. 沿路两侧：草压着路边、落叶、灌木、碎石、岩石露头、两排树
    for (let i = 0; i < N; i++) {
      const onBridge = bridges.length > 0 && inSpans(bridges, S[i], 2);
      const village = villageAt(i);
      for (const sign of [1, -1] as const) {
        const tag = sign > 0 ? sideL[i] : sideR[i];
        const B = sign > 0 ? BL[i] : BR[i];
        const hw = HW[i];
        const cl = (sign > 0 ? cliffL : cliffR)[i];
        if (onBridge) continue;
        // 草：贴着路边最密，往外渐稀；一片片干草金
        const nGrass = poisson((isSnow ? 1.4 : 6.5) * Dn);
        for (let k = 0; k < nGrass; k++) {
          const out = hw - 0.35 + Math.pow(R(), 2.2) * (B + 9 - hw);
          const [x, z] = sidePoint(i, sign, out, R());
          if (out > B + 1 && !clearOfRoad(x, z, 0.2)) continue;
          if (wet(x, z, 0.5)) continue;
          const y = groundAt(x, z) - 0.03;
          const dry = isSnow || fbm(x / 24, z / 24, 3) > 0.12;
          const tall = out > B - 0.6 && R() < (isSnow ? 0.6 : 0.4);
          const sc = (tall ? 0.8 : 0.85) + R() * 0.6;
          scatter.add(tall ? VK.tallGrass : VK.grass, x, y, z, R() * TAU, sc, sc * (0.8 + R() * 0.5), sc, pick(dry ? C.dryGrass : C.grass, R(), 0.12, R()));
        }
        // 落叶（秋林）
        if (!isSnow) {
          const nLit = poisson(0.7 * Dn);
          for (let k = 0; k < nLit; k++) {
            const out = hw + 0.2 + R() * (B + 7 - hw);
            const [x, z] = sidePoint(i, sign, out, R());
            if (wet(x, z, 0.5)) continue;
            const sc = 0.8 + R() * 0.8;
            scatter.add(VK.litter, x, groundAt(x, z), z, R() * TAU, sc, 1, sc, pick(C.litter, R(), 0.15, R()));
          }
        }
        // 灌木
        if (tag !== 'cliff' && !village && R() < (isSnow ? 0.12 : 0.34) * Dn) {
          const out = B + 0.8 + R() * 11;
          const [x, z] = sidePoint(i, sign, out, R());
          if (clearOfRoad(x, z, 0.5) && !wet(x, z, 1)) {
            const sc = 0.7 + R() * 0.9;
            scatter.add(VK.bush, x, groundAt(x, z) - 0.1, z, R() * TAU, sc, sc * (0.8 + R() * 0.4), sc, pick(C.bush, R(), 0.1, R()));
          }
        }
        // 雪堆（雪林）：路边被推起来的雪
        if (isSnow && R() < 0.42 * Dn) {
          const out = B + 0.4 + R() * 5;
          const [x, z] = sidePoint(i, sign, out, R());
          if (clearOfRoad(x, z, 0.2) && !wet(x, z, 0.5)) {
            const sc = 1.4 + R() * 2.2;
            scatter.add(VK.mound, x, groundAt(x, z) - 0.15, z, R() * TAU, sc, 0.5 + R() * 0.9, sc * (0.7 + R() * 0.6), pick(C.rock, 0.5, 0).set(0xffffff));
          }
        }
        // 碎石和路边的石头
        if (R() < (cl > 0.3 ? 0.6 : 0.2) * Dn) {
          const out = hw + 0.5 + R() * (B + 9 - hw);
          const [x, z] = sidePoint(i, sign, out, R());
          if (out < B || clearOfRoad(x, z, 0)) {
            const big = out > B + 1.5 ? 0.6 + R() * 1.1 : 0.18 + R() * 0.3;
            scatter.add(VK.rock, x, groundAt(x, z) - big * 0.12, z, R() * TAU, big, big * (0.7 + R() * 0.5), big * (0.8 + R() * 0.5), pick(C.rock, R(), 0.1, R()));
          }
        }
        // 岩石露头：崖边连成一面切面石墙；林边偶尔一簇
        const outcrop = cl > 0.25 ? 0.7 : tag === 'trees' && vnoise(S[i] / 32, sign * 3.1, 9) > 0.35 ? 0.35 : 0;
        if (outcrop > 0 && R() < outcrop) {
          const cliffy = cl > 0.25;
          const out = B + (cliffy ? 0.4 + R() * 3 : 2 + R() * 7);
          const [x, z] = sidePoint(i, sign, out, R());
          if (clearOfRoad(x, z, cliffy ? 0.1 : 1)) {
            const w = cliffy ? 1.6 + R() * 1.8 : 0.9 + R() * 1.3;
            const h = cliffy ? 2.4 + R() * 3.4 : 0.8 + R() * 1.6;
            scatter.add(VK.slab, x, groundAt(x, z) - h * 0.25, z, Math.atan2(LX[i], LZ[i]) + (R() - 0.5) * 0.9, w, h, w * (0.7 + R() * 0.5), pick(C.rock, R(), 0.12, R()), (R() - 0.5) * 0.25, (R() - 0.5) * 0.25);
          }
        }
        // 树：贴路一排 + 后面一片
        if (i % 2 === 0) {
          const dens = (tag === 'trees' ? 1 : tag === 'cliff' ? 0.4 : tag === 'rail' ? 0.45 : tag === 'field' ? 0.3 : 0.2) * (village ? 0.15 : 1);
          const tries = Math.max(1, Math.round(3 * Math.max(0.55, Dn)));
          for (let k = 0; k < tries; k++) {
            if (R() > dens) continue;
            const out = k === 0 ? B + 1.4 + R() * 5 : B + 5 + R() * (k === 1 ? 10 : 26);
            const [x, z] = sidePoint(i, sign, out, R() * 2);
            if (!clearOfRoad(x, z, 1.1)) continue;
            if (wet(x, z, 2)) continue;
            addTree(x, z, groundAt(x, z) - 0.3, 0.9 + R() * 0.35);
          }
        }
      }
    }

    // 2. 远处的林子和林下：山坡上成片的树（远了自动换简化模型），林间的灌木、石头、干草
    {
      const b = track.bounds;
      const padF = 400;
      const fillN = Math.round((isSnow ? 7000 : 8000) * Math.max(0.5, Dn));
      let placed = 0;
      for (let n = 0; n < fillN * 3 && n < 40000; n++) {
        const x = b.min.x - padF + R() * (b.max.x - b.min.x + 2 * padF);
        const z = b.min.z - padF + R() * (b.max.z - b.min.z + 2 * padF);
        const rd = roughDist(x, z);
        if (rd < 70) {
          const near = nearestCentre(x, z);
          if (near.d < reachAt(near.i) + shelf + 3) continue;
          if (villageAt(near.i) && near.d < reachAt(near.i) + 30) continue;
        }
        const gate = noise2(x / 60, z / 60) + 0.25 * vnoise(x / 17, z / 17, 4);
        if (gate < (rd < 150 ? -0.5 : -0.25)) continue;
        if (wet(x, z, 2.5)) continue;
        addTree(x, z, terrainY(x, z) - 0.35, 0.95 + R() * 0.45);
        if (++placed >= fillN) break;
      }
      // 林间小东西（只在离路 160 米以内，再远看不见）
      const smallN = Math.round(4500 * Dn);
      for (let n = 0; n < smallN; n++) {
        const i = Math.floor(R() * N);
        const sign = R() < 0.5 ? 1 : -1;
        const out = (sign > 0 ? BL[i] : BR[i]) + shelf + 2 + Math.pow(R(), 1.5) * 150;
        const [x, z] = sidePoint(i, sign, out, R());
        if (!clearOfRoad(x, z, shelf)) continue;
        if (wet(x, z, 1)) continue;
        const y = terrainY(x, z);
        const kind = R();
        if (isSnow) {
          if (kind < 0.45) {
            const sc = 1.6 + R() * 3;
            scatter.add(VK.mound, x, y - 0.2, z, R() * TAU, sc, 0.5 + R() * 1.1, sc * (0.7 + R() * 0.5), null);
          } else if (kind < 0.7) {
            const sc = 0.4 + R() * 1.3;
            scatter.add(VK.rock, x, y - sc * 0.15, z, R() * TAU, sc, sc * 0.8, sc, pick(C.rock, R(), 0.1, R()));
          } else {
            const sc = 0.8 + R() * 0.6;
            scatter.add(VK.tallGrass, x, y - 0.03, z, R() * TAU, sc, sc, sc, pick(C.dryGrass, R(), 0.12, R()));
          }
        } else if (kind < 0.3) {
          const sc = 0.7 + R() * 1.0;
          scatter.add(VK.bush, x, y - 0.1, z, R() * TAU, sc, sc * (0.8 + R() * 0.4), sc, pick(C.bush, R(), 0.1, R()));
        } else if (kind < 0.42) {
          const sc = 0.4 + R() * 1.4;
          scatter.add(VK.rock, x, y - sc * 0.15, z, R() * TAU, sc, sc * 0.8, sc, pick(C.rock, R(), 0.1, R()));
        } else if (kind < 0.47) {
          const w = 1.2 + R() * 2;
          scatter.add(VK.slab, x, y - 0.5, z, R() * TAU, w, 1 + R() * 2.5, w * 0.8, pick(C.rock, R(), 0.1, R()), (R() - 0.5) * 0.3, (R() - 0.5) * 0.3);
        } else {
          const dry = fbm(x / 24, z / 24, 3) > 0.05;
          const sc = 0.8 + R() * 0.7;
          scatter.add(R() < 0.5 ? VK.tallGrass : VK.grass, x, y - 0.03, z, R() * TAU, sc, sc, sc, pick(dry ? C.dryGrass : C.grass, R(), 0.12, R()));
        }
      }
    }

    // 3. 河谷：岸边的大石头（湿的、深色），河心几块石头（周围起白水花）
    if (river) {
      const wetRock = [new THREE.Color(0x5f584f), new THREE.Color(0x6b6359), new THREE.Color(0x545049)];
      for (let k = 0; k < rivX.length; k++) {
        const kx = rivX[Math.min(rivX.length - 1, k + 1)] - rivX[Math.max(0, k - 1)];
        const kz = rivZ[Math.min(rivZ.length - 1, k + 1)] - rivZ[Math.max(0, k - 1)];
        const l = Math.hypot(kx, kz) || 1;
        const nx = -kz / l;
        const nz = kx / l;
        for (const side of [1, -1]) {
          if (R() < 0.75) {
            const off = rivW[k] + (R() - 0.35) * 5;
            const x = rivX[k] + nx * side * off;
            const z = rivZ[k] + nz * side * off;
            if (!clearOfRoad(x, z, 1)) continue;
            const sc = 1 + R() * 2.4;
            scatter.add(VK.rock, x, Math.min(groundAt(x, z), river.level + 0.2) - sc * 0.15, z, R() * TAU, sc, sc * (0.6 + R() * 0.5), sc * (0.8 + R() * 0.5), pick(wetRock, R(), 0.1, R()));
            if (off < rivW[k] + 1) riverRocks.push({ x, z, r: sc * 0.8 });
          }
          if (R() < 0.35) {
            const off = rivW[k] + 3 + R() * 8;
            const x = rivX[k] + nx * side * off;
            const z = rivZ[k] + nz * side * off;
            if (!clearOfRoad(x, z, 2)) continue;
            const w = 1.5 + R() * 2.2;
            scatter.add(VK.slab, x, groundAt(x, z) - 0.6, z, R() * TAU, w, 1.5 + R() * 2.5, w * 0.8, pick(C.rock, R(), 0.1, R()), (R() - 0.5) * 0.4, (R() - 0.5) * 0.4);
          }
        }
        if (R() < 0.16 && rivW[k] < 16) {
          const off = (R() - 0.5) * rivW[k] * 1.3;
          const x = rivX[k] + nx * off;
          const z = rivZ[k] + nz * off;
          const sc = 0.6 + R() * 1.1;
          scatter.add(VK.rock, x, river.level - 0.25 - sc * 0.2, z, R() * TAU, sc, sc * 0.7, sc, pick(wetRock, R(), 0.1, R()));
          riverRocks.push({ x, z, r: sc });
        }
      }
    }

    // 4. 冰湖岸边一圈雪堆
    for (const lk of lakes) {
      for (let k = 0; k < 46; k++) {
        const a = (k / 46) * TAU + R() * 0.1;
        const wob = 1 + 0.1 * Math.sin(a * 3 + lk.cx) + 0.06 * Math.sin(a * 7 + lk.cx * 2.3);
        const e = 1.0 + R() * 0.12;
        const lx = Math.cos(a) * lk.hl * wob * e;
        const lz = Math.sin(a) * lk.hw * wob * e;
        const x = lk.cx + lk.dx * lx - lk.dz * lz;
        const z = lk.cz + lk.dz * lx + lk.dx * lz;
        if (!clearOfRoad(x, z, 1.5)) continue;
        const sc = 2 + R() * 3.5;
        scatter.add(VK.mound, x, groundAt(x, z) - 0.2, z, a, sc, 0.5 + R() * 0.9, sc * 0.7, null);
      }
    }

    group.add(scatter.build());
    triangles += scatter.trianglesNear;
    scatter.update(new THREE.Vector3(X[0], Y[0], Z[0]), true);
  }

  /* ── [景] 河面和冰湖 ── */
  if (river) {
    const foamAt = (x: number, z: number, edge: number): number => {
      let f = 0.62 * (1 - sstep(0.2, 2.4, edge));
      for (const rk of riverRocks) {
        const d = Math.hypot(x - rk.x, z - rk.z);
        if (d < rk.r + 3) f = Math.max(f, 1 - sstep(rk.r * 0.6, rk.r + 2.6, d));
      }
      return f;
    };
    const rg = riverGeometry(river, foamAt);
    const rm = riverMaterial();
    rm.side = THREE.DoubleSide;
    const water = new THREE.Mesh(rg, rm);
    water.receiveShadow = true;
    water.matrixAutoUpdate = false;
    group.add(water);
    disposables.push(rg, rm);
    triangles += (rg.index ? rg.index.count : 0) / 3;
  }
  if (lakes.length) {
    const im = iceMaterial();
    for (const lk of lakes) {
      const g = iceLakeGeometry(lk.cx, lk.cz, lk.y, lk.dx, lk.dz, lk.hl * 0.985, lk.hw * 0.985, lk.cx);
      const m = new THREE.Mesh(g, im);
      m.receiveShadow = true;
      m.matrixAutoUpdate = false;
      group.add(m);
      disposables.push(g);
    }
    disposables.push(im);
  }

  /* ── Stylized PBR Forest（[景] 只留给平地赛道；拉力图用上面的新树林） ── */
  if (!isRally) {
    const rand = rng(1234);
    const addCone = (target: Soup, y0: number, y1: number, r: number, col: RGB, seg = 6, twist = 0): void => {
      const apex = new THREE.Vector3(0, y1, 0);
      for (let k = 0; k < seg; k++) {
        const a0 = twist + (k / seg) * Math.PI * 2;
        const a1 = twist + ((k + 1) / seg) * Math.PI * 2;
        const p0 = new THREE.Vector3(Math.cos(a0) * r, y0, Math.sin(a0) * r);
        const p1 = new THREE.Vector3(Math.cos(a1) * r, y0, Math.sin(a1) * r);
        target.tri(p0, apex, p1, col);
      }
    };

    const cPineDark = lin(0x1a301d);
    const cPine = lin(0x243e26);
    const cPineTip = lin(isSnow ? 0xe0eaf7 : 0x30502d);
    const cTrunk = lin(0x422e20);
    const cAutumn1 = lin(0x9b451c);
    const cAutumn2 = lin(0xb96822);
    const cAutumn3 = lin(0xcd882c);

    // 1. Tall dense 5-tier evergreen spruce (twisted organic snow caps break up horizontal bands)
    const spruceSoup = new Soup();
    spruceSoup.box(new THREE.Vector3(0, 1.1, 0), 0.22, 1.2, 0.22, 0, cTrunk);
    addCone(spruceSoup, 1.4, 4.6, 2.08, cPineDark, 6, 0);
    addCone(spruceSoup, 2.8, 6.2, 1.74, cPine, 6, 0.35);
    addCone(spruceSoup, 4.3, 7.8, 1.38, cPineDark, 6, 0.7);
    addCone(spruceSoup, 5.8, 9.4, 1.02, cPine, 6, 1.05);
    addCone(spruceSoup, 7.3, 11.4, 0.66, cPineTip, 6, 0.2);
    if (isSnow) {
      addCone(spruceSoup, 1.95, 4.75, 1.96, cPineTip, 6, 0.45);
      addCone(spruceSoup, 3.4, 6.35, 1.62, cPineTip, 6, 0.85);
      addCone(spruceSoup, 4.9, 7.95, 1.26, cPineTip, 6, 1.2);
      addCone(spruceSoup, 6.4, 9.55, 0.9, cPineTip, 6, 0.3);
    }
    const spruceGeo = spruceSoup.build();

    // 2. Medium dense spruce pine
    const medSoup = new Soup();
    medSoup.box(new THREE.Vector3(0, 0.9, 0), 0.18, 1.0, 0.18, 0, cTrunk);
    addCone(medSoup, 1.2, 4.0, 1.9, cPineDark, 6, 0);
    addCone(medSoup, 2.5, 5.4, 1.5, cPine, 6, 0.4);
    addCone(medSoup, 3.8, 6.8, 1.1, cPineDark, 6, 0.8);
    addCone(medSoup, 5.1, 8.2, 0.72, cPineTip, 6, 0.2);
    if (isSnow) {
      addCone(medSoup, 1.75, 4.15, 1.78, cPineTip, 6, 0.52);
      addCone(medSoup, 3.1, 5.55, 1.38, cPineTip, 6, 0.95);
    }
    const medGeo = medSoup.build();

    // 3. Sculpted autumn broadleaf clusters or heavily snow-draped pine
    const autSoup = new Soup();
    autSoup.box(new THREE.Vector3(0, 1.3, 0), 0.19, 1.4, 0.19, 0, cTrunk);
    if (isSnow) {
      addCone(autSoup, 1.5, 4.8, 1.98, cPineDark, 6, 0);
      addCone(autSoup, 2.0, 5.0, 1.84, cPineTip, 6, 0.5);
      addCone(autSoup, 3.6, 6.9, 1.26, cPineTip, 6, 0.9);
    } else {
      const ico = new THREE.IcosahedronGeometry(1.65, 0);
      const posA = ico.getAttribute('position');
      for (const [ox, oy, oz, sx, sy, col] of [
        [0, 3.6, 0, 1.15, 0.75, cAutumn1],
        [0.75, 4.3, 0.55, 0.85, 0.65, cAutumn2],
        [-0.7, 4.5, -0.45, 0.9, 0.65, cAutumn3],
        [0.1, 5.3, 0.1, 0.75, 0.6, cAutumn2],
      ] as const) {
        for (let k = 0; k < posA.count; k += 3) {
          const v0 = new THREE.Vector3().fromBufferAttribute(posA, k);
          const v1 = new THREE.Vector3().fromBufferAttribute(posA, k + 1);
          const v2 = new THREE.Vector3().fromBufferAttribute(posA, k + 2);
          for (const v of [v0, v1, v2]) {
            v.x = v.x * sx + ox;
            v.y = v.y * sy + oy;
            v.z = v.z * sx + oz;
          }
          autSoup.tri(v0, v1, v2, col);
        }
      }
      ico.dispose();
    }
    const autGeo = autSoup.build();

    const spruces: THREE.Matrix4[] = [];
    const meds: THREE.Matrix4[] = [];
    const auts: THREE.Matrix4[] = [];
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const place = (x: number, z: number, kind: number, scale: number, y0?: number): void => {
      for (const ch of chaletSpots) {
        if ((x - ch.x) ** 2 + (z - ch.z) ** 2 < 64) return;
      }
      const y = (y0 ?? terrainY(x, z)) - 0.25;
      q.setFromAxisAngle(up, rand() * Math.PI * 2);
      const m = new THREE.Matrix4().compose(
        new THREE.Vector3(x, y, z),
        q,
        new THREE.Vector3(scale, scale * (0.85 + rand() * 0.45), scale),
      );
      if (kind < 0.6) spruces.push(m);
      else if (kind < 0.85) meds.push(m);
      else auts.push(m);
    };

    // Dense roadside forest lining verges closely so sharp diagonal pine shadows sweep across dirt road
    for (let i = 0; i < N; i += 2) {
      for (const sign of [1, -1] as const) {
        const tag = sign > 0 ? sideL[i] : sideR[i];
        const B = sign > 0 ? BL[i] : BR[i];
        const density = tag === 'trees' ? 0.96 : tag === 'cliff' ? 0.48 : tag === 'rail' ? 0.45 : tag === 'field' ? 0.25 : 0.14;
        if (rand() > density) continue;
        const out = flat ? B + 1.8 + rand() * 9 : B + 0.9 + rand() * (tag === 'trees' ? 8.5 : 14);
        const j = W(i + Math.floor(rand() * 2));
        const tx = X[j] + LX[j] * sign * out;
        const tz = Z[j] + LZ[j] * sign * out;
        const nb = nearestCentre(tx, tz);
        if (nb.d < Math.max(BL[nb.i], BR[nb.i]) + 0.7) continue;
        place(tx, tz, rand(), 0.85 + rand() * 0.65, shelfY(j, sign, out, tx, tz));
      }
    }
    const b = track.bounds;
    for (let n = 0; n < 2200 && spruces.length + meds.length + auts.length < 1800; n++) {
      const x = b.min.x - 180 + rand() * (b.max.x - b.min.x + 360);
      const z = b.min.z - 180 + rand() * (b.max.z - b.min.z + 360);
      const rd = roughDist(x, z);
      if (rd < 90) {
        const near = nearestCentre(x, z);
        if (near.d < Math.max(BL[near.i], BR[near.i]) + shelf + 3) continue;
      }
      // Bias forest density toward hillsides within 140m of the stage while thinning very distant slopes
      const densityGate = rd < 140 ? -0.45 : -0.15;
      if (noise2(x / 60, z / 60) < densityGate) continue;
      place(x, z, rand(), 0.9 + rand() * 1.15);
    }

    const treeMat = isRally
      ? new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0.02 })
      : toonMat({ vertexColors: true });
    const ink = isRally ? null : outlineMat(0.0036);
    disposables.push(spruceGeo, medGeo, autGeo, treeMat);
    for (const [geo, list] of [
      [spruceGeo, spruces],
      [medGeo, meds],
      [autGeo, auts],
    ] as const) {
      if (!list.length) continue;
      const mesh = new THREE.InstancedMesh(geo, treeMat, list.length);
      mesh.castShadow = isRally;
      mesh.receiveShadow = isRally;
      list.forEach((m, k) => mesh.setMatrixAt(k, m));
      mesh.instanceMatrix.needsUpdate = true;
      mesh.frustumCulled = false;
      group.add(mesh);
      if (ink) {
        const og = outlineGeometry(geo);
        const hull = new THREE.InstancedMesh(og, ink, list.length);
        list.forEach((m, k) => hull.setMatrixAt(k, m));
        hull.instanceMatrix.needsUpdate = true;
        hull.frustumCulled = false;
        group.add(hull);
        disposables.push(og);
      }
      triangles += (geo.getAttribute('position').count / 3) * list.length;
    }
  }

  /* ── Rally Stage Roadside Props (Tape Barriers, Bollards, Timber Log Piles, Snow Village)：[景] 归物品包，PROPS_V2 打开后不再画 ── */
  if (isRally && !PROPS_V2) {
    const randP = rng(5678);
    const propQ = new THREE.Quaternion();
    const propUp = new THREE.Vector3(0, 1, 0);

    // 1. Red-white Rally Safety Tape ribbons & stakes (Dirt) OR Wooden Snow Fences & Red-White Snow Poles (Snow)
    if (!isSnow) {
      const tapePos: number[] = [];
      const tapeUv: number[] = [];
      const postMats: THREE.Matrix4[] = [];
      const postGeo = new THREE.CylinderGeometry(0.032, 0.038, 0.9, 6);
      postGeo.translate(0, 0.45, 0);
      const postMat = new THREE.MeshStandardMaterial({ color: 0x4f3a29, roughness: 0.9 });

      for (const sign of [1, -1] as const) {
        let uAccum = 0;
        let running = false;
        for (let i = 0; i < N; i++) {
          const j = W(i + 1);
          const tag = sign > 0 ? sideL[i] : sideR[i];
          const outside = K[i] > 0 ? sign < 0 : sign > 0;
          const active = (tag === 'trees' && i % 80 < 54) || (Math.abs(K[i]) > 1 / 120 && outside);
          if (active) {
            const l0 = sign * (HW[i] + 0.85);
            const l1 = sign * (HW[j] + 0.85);
            const a = P(i, l0, 0.72);
            const b = P(j, l1, 0.72);
            const h = 0.085;
            tapePos.push(a.x, a.y, a.z, b.x, b.y, b.z, b.x, b.y + h, b.z, a.x, a.y, a.z, b.x, b.y + h, b.z, a.x, a.y + h, a.z);
            const len = a.distanceTo(b);
            const u0 = uAccum * 0.45;
            const u1 = (uAccum + len) * 0.45;
            tapeUv.push(u0, 0, u1, 0, u1, 1, u0, 0, u1, 1, u0, 1);
            uAccum += len;
            if (!running || i % 3 === 0) {
              const gp = P(i, l0, 0);
              postMats.push(new THREE.Matrix4().makeTranslation(gp.x, gp.y - 0.05, gp.z));
            }
            running = true;
          } else {
            running = false;
          }
        }
      }
      if (tapePos.length) {
        const tapeGeo = new THREE.BufferGeometry();
        tapeGeo.setAttribute('position', new THREE.Float32BufferAttribute(tapePos, 3));
        tapeGeo.setAttribute('uv', new THREE.Float32BufferAttribute(tapeUv, 2));
        tapeGeo.computeVertexNormals();
        const tapeMat = new THREE.MeshStandardMaterial({
          map: getRallyTapeTex(),
          side: THREE.DoubleSide,
          roughness: 0.45,
          metalness: 0.05,
        });
        const tapeMesh = new THREE.Mesh(tapeGeo, tapeMat);
        tapeMesh.castShadow = true;
        tapeMesh.matrixAutoUpdate = false;
        group.add(tapeMesh);
        disposables.push(tapeGeo, tapeMat);
      }
      if (postMats.length) {
        const posts = new THREE.InstancedMesh(postGeo, postMat, postMats.length);
        posts.castShadow = true;
        postMats.forEach((m, idx) => posts.setMatrixAt(idx, m));
        posts.instanceMatrix.needsUpdate = true;
        group.add(posts);
      }
      disposables.push(postGeo, postMat);
    }

    // 2. White/Black/Red-Top Roadside Bollards (Dirt) or Tall Red-White Snow Poles (Snow)
    {
      const bolSoup = new Soup();
      const cWhite = lin(0xf1f3f5);
      const cBlack = lin(0x1b1e24);
      const cCap = lin(0xe23828);
      if (isSnow) {
        for (let k = 0; k < 5; k++) {
          bolSoup.box(new THREE.Vector3(0, 0.25 + k * 0.42, 0), 0.045, 0.21, 0.045, 0, k % 2 === 0 ? cWhite : cCap);
        }
      } else {
        bolSoup.box(new THREE.Vector3(0, 0.3, 0), 0.075, 0.3, 0.075, 0, cWhite);
        bolSoup.box(new THREE.Vector3(0, 0.68, 0), 0.076, 0.1, 0.076, 0, cBlack);
        bolSoup.box(new THREE.Vector3(0, 0.84, 0), 0.078, 0.07, 0.078, 0, cCap);
      }
      const bolGeo = bolSoup.build();
      const bolMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55 });
      const bolMats: THREE.Matrix4[] = [];
      const stride = Math.max(4, Math.round(18 / ds));
      for (let i = 4; i < N; i += stride) {
        for (const sign of [1, -1] as const) {
          const p = P(i, sign * (HW[i] + 0.58), 0);
          bolMats.push(new THREE.Matrix4().makeTranslation(p.x, p.y - 0.04, p.z));
        }
      }
      if (bolMats.length) {
        const bm = new THREE.InstancedMesh(bolGeo, bolMat, bolMats.length);
        bm.castShadow = true;
        bolMats.forEach((m, idx) => bm.setMatrixAt(idx, m));
        bm.instanceMatrix.needsUpdate = true;
        group.add(bm);
        triangles += (bolGeo.getAttribute('position').count / 3) * bolMats.length;
      }
      disposables.push(bolGeo, bolMat);
    }

    // 3. Stacked Timber Log Piles beside clearings (Dirt stage frame_01)
    if (!isSnow) {
      const logSoup = new Soup();
      const cBark = lin(0x4b3523);
      const cCut = lin(0xc8a472);
      const logOffsets: [number, number][] = [
        [-0.7, 0.24],
        [0, 0.24],
        [0.7, 0.24],
        [-0.35, 0.72],
        [0.35, 0.72],
        [0, 1.2],
      ];
      for (const [lx, ly] of logOffsets) {
        logSoup.box(new THREE.Vector3(lx, ly, 0), 0.25, 0.24, 2.4, 0, cBark);
        logSoup.box(new THREE.Vector3(lx, ly, 2.41), 0.2, 0.19, 0.03, 0, cCut);
        logSoup.box(new THREE.Vector3(lx, ly, -2.41), 0.2, 0.19, 0.03, 0, cCut);
      }
      const logGeo = logSoup.build();
      const logMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88 });
      const logMats: THREE.Matrix4[] = [];
      // Guarantee visible roadside log pile right near start/rear34 and along clearings (frame_01)
      for (let i = 4; i < N; i += Math.round(70 / ds)) {
        const sign = (i % 2 === 0 ? 1 : -1) as 1 | -1;
        const p = P(i, sign * (BL[i] + 1.8), 0);
        const yaw = Math.atan2(LX[i], LZ[i]) + (sign > 0 ? 0.08 : -0.08);
        propQ.setFromAxisAngle(propUp, yaw);
        logMats.push(new THREE.Matrix4().compose(new THREE.Vector3(p.x, p.y - 0.02, p.z), propQ, new THREE.Vector3(1.15, 1.15, 1.15)));
      }
      if (logMats.length) {
        const lm = new THREE.InstancedMesh(logGeo, logMat, logMats.length);
        lm.castShadow = true;
        lm.receiveShadow = true;
        logMats.forEach((m, idx) => lm.setMatrixAt(idx, m));
        lm.instanceMatrix.needsUpdate = true;
        group.add(lm);
        triangles += (logGeo.getAttribute('position').count / 3) * logMats.length;
      }
      disposables.push(logGeo, logMat);
    }

    // 5. Alpine Snow Village: Wooden Snow Fences (parallel to road!), Warm Amber Streetlamps w/ halos & Glowing Gable Alpine Chalets (frame_07..09)
    if (isSnow) {
      const { map: chMap, emissiveMap: chEm } = getChaletWindowTex();
      const chMat = new THREE.MeshStandardMaterial({
        map: chMap,
        emissiveMap: chEm,
        emissive: new THREE.Color(0xffcc6e),
        emissiveIntensity: 1.55,
        roughness: 0.78,
      });
      const roofMat = new THREE.MeshStandardMaterial({ color: 0xecf2fb, roughness: 0.84 });
      const wallGeo = new THREE.BoxGeometry(9.2, 5.2, 6.8);
      // Gable pitched roof geometry spanning length along X (parallel to road) with crisp snow slope facing road
      const roofSoup = new Soup();
      const cSnowRoof = lin(0xebf1fa);
      const cEaves = lin(0x4b382a);
      const rx = 5.1;
      const rz = 4.0;
      const ry0 = 0;
      const ry1 = 3.1;
      // Front & rear snow roof slopes facing road / hillside
      roofSoup.quad(new THREE.Vector3(-rx, ry0, rz), new THREE.Vector3(rx, ry0, rz), new THREE.Vector3(rx, ry1, 0), new THREE.Vector3(-rx, ry1, 0), cSnowRoof);
      roofSoup.quad(new THREE.Vector3(rx, ry0, -rz), new THREE.Vector3(-rx, ry0, -rz), new THREE.Vector3(-rx, ry1, 0), new THREE.Vector3(rx, ry1, 0), cSnowRoof);
      // End timber gable triangles
      roofSoup.tri(new THREE.Vector3(rx, ry0, rz), new THREE.Vector3(rx, ry0, -rz), new THREE.Vector3(rx, ry1, 0), cEaves);
      roofSoup.tri(new THREE.Vector3(-rx, ry0, -rz), new THREE.Vector3(-rx, ry0, rz), new THREE.Vector3(-rx, ry1, 0), cEaves);
      const roofGeo = roofSoup.build();
      const roofPitchedMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, side: THREE.DoubleSide });

      const lampPostGeo = new THREE.CylinderGeometry(0.06, 0.085, 4.5, 8);
      lampPostGeo.translate(0, 2.25, 0);
      const lampBulbGeo = new THREE.SphereGeometry(0.2, 12, 10);
      const lampCapGeo = new THREE.CylinderGeometry(0.08, 0.3, 0.18, 6);
      const lampPostMat = new THREE.MeshStandardMaterial({ color: 0x222730, roughness: 0.65 });
      const lampBulbMat = new THREE.MeshStandardMaterial({
        color: 0xffeaa8,
        emissive: new THREE.Color(0xffbd4a),
        emissiveIntensity: 3.0,
      });

      // Build continuous parallel wooden snow fences directly along road edge P(i, lat) -> P(j, lat), pausing cleanly at chalet yards!
      const fenceSoup = new Soup();
      const cFence = lin(0x5e4532);
      const cFenceDark = lin(0x463223);
      const nearChalet = (idx: number, sign: 1 | -1): boolean => {
        for (const ch of chaletSpots) {
          if (ch.sign !== sign) continue;
          const di = Math.min(Math.abs(idx - ch.i), N - Math.abs(idx - ch.i));
          if (di * ds < 10) return true;
        }
        return false;
      };
      for (const sign of [1, -1] as const) {
        for (let i = 0; i < N; i++) {
          const j = W(i + 1);
          const tag = sign > 0 ? sideL[i] : sideR[i];
          const outside = K[i] > 0 ? sign < 0 : sign > 0;
          const active = !nearChalet(i, sign) && ((tag === 'trees' && i % 64 < 38) || (Math.abs(K[i]) > 1 / 120 && outside));
          if (!active) continue;
          const l0 = sign * (HW[i] + 1.25);
          const l1 = sign * (HW[j] + 1.25);
          for (const railY of [0.42, 0.84]) {
            const p0 = P(i, l0, railY - 0.04);
            const p1 = P(j, l1, railY - 0.04);
            const p2 = P(j, l1, railY + 0.04);
            const p3 = P(i, l0, railY + 0.04);
            fenceSoup.quad(p0, p1, p2, p3, cFence);
            fenceSoup.quad(p1, p0, p3, p2, cFenceDark);
          }
          if (i % 2 === 0) {
            const pp = P(i, l0, 0.52);
            fenceSoup.box(pp, 0.06, 0.52, 0.06, Math.atan2(LX[i], LZ[i]), cFenceDark);
          }
        }
      }
      const fenceGeo = fenceSoup.build();
      const fenceMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 });
      const fenceMesh = new THREE.Mesh(fenceGeo, fenceMat);
      fenceMesh.castShadow = true;
      fenceMesh.receiveShadow = true;
      group.add(fenceMesh);

      const chWallMats: THREE.Matrix4[] = [];
      const chRoofMats: THREE.Matrix4[] = [];
      const lampPostMats: THREE.Matrix4[] = [];
      const lampBulbMats: THREE.Matrix4[] = [];
      const lampCapMats: THREE.Matrix4[] = [];

      // Streetlamps lining snow road & chalet yards
      for (let i = 10; i < N; i += Math.round(28 / ds)) {
        const sign = (i % 2 === 0 ? 1 : -1) as 1 | -1;
        const p = P(i, sign * (HW[i] + 1.55), 0);
        lampPostMats.push(new THREE.Matrix4().makeTranslation(p.x, p.y, p.z));
        lampBulbMats.push(new THREE.Matrix4().makeTranslation(p.x - sign * 0.25, p.y + 4.38, p.z));
        lampCapMats.push(new THREE.Matrix4().makeTranslation(p.x - sign * 0.25, p.y + 4.58, p.z));
      }
      for (const ch of chaletSpots) {
        propQ.setFromAxisAngle(propUp, ch.yaw);
        chWallMats.push(new THREE.Matrix4().compose(new THREE.Vector3(ch.x, ch.y + 2.4, ch.z), propQ, new THREE.Vector3(1, 1, 1)));
        chRoofMats.push(new THREE.Matrix4().compose(new THREE.Vector3(ch.x, ch.y + 4.95, ch.z), propQ, new THREE.Vector3(1, 1, 1)));
      }
      const addInst = (g: THREE.BufferGeometry, m: THREE.Material, list: THREE.Matrix4[], shadow = true): void => {
        if (!list.length) return;
        const im = new THREE.InstancedMesh(g, m, list.length);
        im.castShadow = shadow;
        im.receiveShadow = shadow;
        list.forEach((mat4, idx) => im.setMatrixAt(idx, mat4));
        im.instanceMatrix.needsUpdate = true;
        group.add(im);
      };
      addInst(lampPostGeo, lampPostMat, lampPostMats, true);
      addInst(lampCapGeo, lampPostMat, lampCapMats, true);
      addInst(lampBulbGeo, lampBulbMat, lampBulbMats, false);
      addInst(wallGeo, chMat, chWallMats, true);
      addInst(roofGeo, roofPitchedMat, chRoofMats, true);
      disposables.push(chMat, roofMat, roofPitchedMat, wallGeo, roofGeo, lampPostGeo, lampBulbGeo, lampCapGeo, lampPostMat, lampBulbMat, fenceGeo, fenceMat);
    }
  }

  /* ── chevron boards on tight corners (flat circuits & hairpin warning markers)：[景] 标志牌归物品包 ── */
  if (flat && !PROPS_V2) {
    const cv = document.createElement('canvas');
    cv.width = 128;
    cv.height = 64;
    const g = cv.getContext('2d') as CanvasRenderingContext2D;
    g.fillStyle = '#f2c24b';
    g.fillRect(0, 0, 128, 64);
    g.fillStyle = '#1a1420';
    for (let k = 0; k < 3; k++) {
      const x = 14 + k * 40;
      g.beginPath();
      g.moveTo(x, 6);
      g.lineTo(x + 22, 32);
      g.lineTo(x, 58);
      g.lineTo(x + 14, 58);
      g.lineTo(x + 36, 32);
      g.lineTo(x + 14, 6);
      g.closePath();
      g.fill();
    }
    g.lineWidth = 6;
    g.strokeStyle = '#1a1420';
    g.strokeRect(3, 3, 122, 58);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    const mat = new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide });
    const pos: number[] = [];
    const uv: number[] = [];
    for (let i = 0; i < N; i += 4) {
      if (Math.abs(K[i]) < 1 / 48) continue;
      const sign = K[i] > 0 ? -1 : 1;
      const B = sign > 0 ? BL[i] : BR[i];
      const cl = sign > 0 ? cliffL[i] : cliffR[i];
      const inset = cl > 0.5 ? 0.25 : 0.45;
      const a = P(i - 1, sign * (B - inset), 0.95);
      const bq = P(i + 1, sign * (B - inset), 0.95);
      const h = 0.95;
      pos.push(a.x, a.y, a.z, bq.x, bq.y, bq.z, bq.x, bq.y + h, bq.z, a.x, a.y, a.z, bq.x, bq.y + h, bq.z, a.x, a.y + h, a.z);
      uv.push(0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1);
    }
    if (pos.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      const mesh = new THREE.Mesh(geo, mat);
      mesh.matrixAutoUpdate = false;
      group.add(mesh);
      disposables.push(geo);
    }
    disposables.push(mat, tex);
  }

  /* ── Sunlit Sky Dome (Afternoon Blue->Golden Clouds for Dirt, Icy Blue-Gold for Snow) & Mountain Ridges ── */
  {
    const centre = track.bounds.getCenter(new THREE.Vector3());
    // Radius well inside camera.far (4000m) so sky dome and ridges are never clipped by far plane
    const skyGeo = new THREE.SphereGeometry(1450, 32, 16);
    const skyMat = isRally
      ? new THREE.ShaderMaterial({
          side: THREE.BackSide,
          depthWrite: false,
          fog: false,
          uniforms: {
            top: { value: new THREE.Color(isSnow ? 0x4b74a2 : 0x527da8) },
            mid: { value: new THREE.Color(isSnow ? 0x8db2d6 : 0x8fb3ce) },
            horizon: { value: new THREE.Color(isSnow ? 0xd8e2ed : 0xe5d3b3) },
            sunCol: { value: new THREE.Color(0xfff8e4) },
            halo: { value: new THREE.Color(isSnow ? 0xffdfb0 : 0xffd592) },
            sunDir: { value: sunDir },
          },
          vertexShader: /* glsl */ `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
          fragmentShader: /* glsl */ `
            uniform vec3 top; uniform vec3 mid; uniform vec3 low; uniform vec3 horizon; uniform vec3 sunCol; uniform vec3 halo; uniform vec3 sunDir;
            varying vec3 vDir;
            float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
            float vnoise(vec2 p){
              vec2 i = floor(p); vec2 f = fract(p); f = f*f*(3.0-2.0*f);
              return mix(mix(hash(i), hash(i+vec2(1,0)), f.x), mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), f.x), f.y);
            }
            void main(){
              vec3 d = normalize(vDir);
              float h = max(0.0, d.y);
              vec3 c = mix(horizon, mid, smoothstep(0.0, 0.24, h));
              c = mix(c, top, smoothstep(0.2, 0.65, h));
              vec2 cuv = d.xz / (h + 0.14) * 1.4;
              float cl = vnoise(cuv) * 0.65 + vnoise(cuv * 2.3 + 4.1) * 0.35;
              float cloudMask = smoothstep(0.52, 0.78, cl) * smoothstep(0.02, 0.18, h) * (1.0 - smoothstep(0.55, 0.9, h));
              c = mix(c, vec3(0.96, 0.95, 0.93), cloudMask * 0.62);
              float a = max(0.0, dot(d, sunDir));
              c += halo * pow(a, 14.0) * 0.45;
              c += sunCol * pow(a, 160.0) * 0.75;
              c = mix(c, sunCol, smoothstep(0.9975, 0.9994, a));
              c = mix(c, horizon * 0.88, smoothstep(0.0, -0.06, d.y));
              gl_FragColor = vec4(c, 1.0);
              #include <colorspace_fragment>
            }`,
        })
      : new THREE.ShaderMaterial({
          side: THREE.BackSide,
          depthWrite: false,
          fog: false,
          uniforms: {
            top: { value: new THREE.Color(PAL.skyTop) },
            mid: { value: new THREE.Color(PAL.skyMid) },
            low: { value: new THREE.Color(PAL.skyLow) },
            horizon: { value: new THREE.Color(PAL.skyHorizon) },
            sunCol: { value: new THREE.Color(PAL.sun) },
            halo: { value: new THREE.Color(PAL.sunHalo) },
            sunDir: { value: sunDir },
          },
          vertexShader: /* glsl */ `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
          fragmentShader: /* glsl */ `
            uniform vec3 top; uniform vec3 mid; uniform vec3 low; uniform vec3 horizon; uniform vec3 sunCol; uniform vec3 halo; uniform vec3 sunDir;
            varying vec3 vDir;
            void main(){
              vec3 d = normalize(vDir);
              float h = d.y;
              vec3 c = horizon;
              c = mix(c, low, smoothstep(0.035, 0.06, h));
              c = mix(c, mid, smoothstep(0.15, 0.19, h));
              c = mix(c, top, smoothstep(0.36, 0.42, h));
              float a = dot(d, sunDir);
              c = mix(c, halo, 0.38 * smoothstep(0.972, 0.974, a));
              c = mix(c, halo, 0.45 * smoothstep(0.9875, 0.9885, a));
              c = mix(c, sunCol, smoothstep(0.9962, 0.9967, a));
              c = mix(c, horizon * 0.82, smoothstep(0.0, -0.05, h));
              gl_FragColor = vec4(c, 1.0);
              #include <colorspace_fragment>
            }`,
        });
    const sky = new THREE.Mesh(skyGeo, skyMat);
    sky.position.copy(centre);
    sky.renderOrder = -10;
    sky.frustumCulled = false;
    group.add(sky);
    disposables.push(skyGeo, skyMat);

    const ridge = (radius: number, base: number, amp: number, colour: number, seed: number): void => {
      const seg = 96;
      const pos: number[] = [];
      for (let k = 0; k < seg; k++) {
        const a0 = (k / seg) * Math.PI * 2;
        const a1 = ((k + 1) / seg) * Math.PI * 2;
        const h0 = base + amp * (0.5 + 0.5 * noise2(k * 0.37, seed)) + amp * 0.5 * Math.abs(noise2(k * 1.3, seed + 5));
        const h1 = base + amp * (0.5 + 0.5 * noise2((k + 1) * 0.37, seed)) + amp * 0.5 * Math.abs(noise2((k + 1) * 1.3, seed + 5));
        const x0 = centre.x + Math.cos(a0) * radius;
        const z0 = centre.z + Math.sin(a0) * radius;
        const x1 = centre.x + Math.cos(a1) * radius;
        const z1 = centre.z + Math.sin(a1) * radius;
        pos.push(x0, -60, z0, x1, -60, z1, x1, h1, z1, x0, -60, z0, x1, h1, z1, x0, h0, z0);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      const mat = new THREE.MeshBasicMaterial({ color: colour, side: THREE.DoubleSide, fog: isRally });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.frustumCulled = false;
      mesh.renderOrder = -9;
      group.add(mesh);
      disposables.push(geo, mat);
    };
    if (isRally) {
      // [景] 三层远山：有坡面的低多边形山脊，越远越淡越蓝，雪图和最远一层有雪顶。
      const mm = mountainMaterial();
      for (const L of mountainLayers(isSnow ? 'snow' : 'autumn')) {
        const g = mountainRingGeometry(L, sunDir, centre.x, centre.z);
        const m = new THREE.Mesh(g, mm);
        m.frustumCulled = false;
        m.renderOrder = -9;
        m.matrixAutoUpdate = false;
        group.add(m);
        disposables.push(g);
        triangles += g.getAttribute('position').count / 3;
      }
    } else {
      ridge(1320, 95, 220, PAL.mountainFar, 2.2);
      ridge(1080, 55, 145, PAL.mountainNear, 9.4);
    }
  }

  const outline: { x: number; z: number }[] = [];
  for (let i = 0; i < N; i += 3) outline.push({ x: X[i], z: Z[i] });

  // [视] Boost strips, jump ramps, crest boards: from the track data, rebuilt when that data changes.
  let feats = buildStageFeatures(track, { snow: isSnow });
  let featSig = stageFeatureSignature(track);
  group.add(feats.group);
  let lastT = performance.now();

  return {
    group,
    heightAt: groundAt,
    outline,
    sunDir,
    triangles: triangles + feats.triangles,
    update(carPos?: THREE.Vector3, _carS?: number, scene?: THREE.Scene): void {
      // [景] 风吹草动的时钟、植被远近分级、远山的雾色跟着场景的雾走
      tickSceneTime();
      if (scatter && carPos) scatter.update(carPos);
      if (scene && scene.fog && 'color' in scene.fog) hazeUniform.value.copy((scene.fog as THREE.Fog).color);
      const now = performance.now();
      tickStageFeatures(Math.min(0.1, (now - lastT) / 1000));
      lastT = now;
      const sig = stageFeatureSignature(track);
      if (sig !== featSig) {
        featSig = sig;
        group.remove(feats.group);
        feats.dispose();
        feats = buildStageFeatures(track, { snow: isSnow });
        group.add(feats.group);
      }
    },
    dispose(): void {
      for (const d of disposables) d.dispose();
      scatter?.dispose();
      feats.dispose();
    },
  };
};

/* ───────────────────────── [视] 加速带、跳台、坡顶：按赛道数据画 ───────────────────────── */

/**
 * What is drawn for the stage features in a stretch of road: glowing boost strips (track.boostZones) with a gate
 * and edge reflectors, jump ramps (kicker reliefs: a plank deck, timber side beams, a hazard-striped lip, tall
 * striped poles with flags, a warning board ahead), blind crests and washboard (warning boards ahead, striped
 * markers at the top of a crest). Everything comes from the track data, so when the data changes the picture follows.
 *
 * Two draws for any number of features: one lit mesh with the sign atlas (boards, posts, deck, cones) and one
 * glowing strip mesh (the boost chevrons, scrolling forward).
 */
export interface StageFeatures {
  group: THREE.Group;
  triangles: number;
  /** How many boost strips / ramps / crest boards were built (tests). */
  counts: { boost: number; kicker: number; crest: number; wash: number };
  dispose(): void;
}

const featMats: { deck?: THREE.MeshStandardMaterial; strip?: THREE.MeshBasicMaterial } = {};
const featureMaterials = (): { deck: THREE.MeshStandardMaterial; strip: THREE.MeshBasicMaterial } => {
  if (!featMats.deck) {
    const { map, emissiveMap } = getStageSignAtlas();
    featMats.deck = new THREE.MeshStandardMaterial({
      map,
      emissiveMap,
      emissive: 0xffffff,
      emissiveIntensity: 0.9,
      vertexColors: true,
      roughness: 0.7,
      metalness: 0.05,
      alphaTest: 0.5,
      side: THREE.DoubleSide,
    });
  }
  if (!featMats.strip) {
    featMats.strip = new THREE.MeshBasicMaterial({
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
  return { deck: featMats.deck, strip: featMats.strip! };
};

/** Scroll the boost chevrons forward (shared texture: call once a frame from the scene's update). */
export function tickStageFeatures(dt: number): void {
  const t = featMats.strip?.map;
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

class FeatBuf {
  readonly pos: number[] = [];
  readonly nor: number[] = [];
  readonly uv: number[] = [];
  readonly col: number[] = [];
  private readonly n = new THREE.Vector3();
  private readonly e1 = new THREE.Vector3();
  private readonly e2 = new THREE.Vector3();
  constructor(private readonly alpha: boolean) {}
  get triangles(): number {
    return this.pos.length / 9;
  }
  private vert(p: THREE.Vector3, u: number, v: number, c: readonly number[]): void {
    this.pos.push(p.x, p.y, p.z);
    this.nor.push(this.n.x, this.n.y, this.n.z);
    this.uv.push(u, v);
    if (this.alpha) this.col.push(c[0], c[1], c[2], c[3] ?? 1);
    else this.col.push(c[0], c[1], c[2]);
  }
  /** Quad a-b-c-d with uv rectangle r = [u0,v0,u1,v1] (a = u0v0, b = u1v0, c = u1v1, d = u0v1). */
  quad(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, r: readonly number[], ca: readonly number[], cb = ca, cc = cb, cd = ca): void {
    this.n.crossVectors(this.e1.subVectors(b, a), this.e2.subVectors(d, a)).normalize();
    this.vert(a, r[0], r[1], ca);
    this.vert(b, r[2], r[1], cb);
    this.vert(c, r[2], r[3], cc);
    this.vert(a, r[0], r[1], ca);
    this.vert(c, r[2], r[3], cc);
    this.vert(d, r[0], r[3], cd);
  }
  /** Box from a base centre `o` along an upright frame (f forward, l left, up y), half sizes hf, hl, height h. */
  box(o: THREE.Vector3, f: THREE.Vector3, l: THREE.Vector3, hf: number, hl: number, h: number, r: readonly number[], c: readonly number[], up = _fUp): void {
    const P = (sf: number, sl: number, sh: number): THREE.Vector3 =>
      new THREE.Vector3().copy(o).addScaledVector(f, sf * hf).addScaledVector(l, sl * hl).addScaledVector(up, sh * h);
    const a0 = P(-1, -1, 0), a1 = P(1, -1, 0), a2 = P(1, 1, 0), a3 = P(-1, 1, 0);
    const b0 = P(-1, -1, 1), b1 = P(1, -1, 1), b2 = P(1, 1, 1), b3 = P(-1, 1, 1);
    this.quad(a0, a1, b1, b0, r, c);
    this.quad(a1, a2, b2, b1, r, c);
    this.quad(a2, a3, b3, b2, r, c);
    this.quad(a3, a0, b0, b3, r, c);
    this.quad(b0, b1, b2, b3, r, c);
  }
  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, this.alpha ? 4 : 3));
    g.computeBoundingSphere();
    return g;
  }
}
const _fUp = new THREE.Vector3(0, 1, 0);

/**
 * Build the stage features whose start lies in [from, to) (the whole road when not given). `snow`: the stage is
 * snowy (white-on-white needs darker posts).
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
  const deck = new FeatBuf(false);
  const strip = new FeatBuf(true);
  const sm = scratch();
  const P = (s: number, lat: number, h: number, out = new THREE.Vector3()): THREE.Vector3 => {
    const w = track.wrapS(s);
    track.trackToWorld(w, lat, out);
    out.y = track.heightAt(w, lat) + h;
    return out;
  };
  const frame = (s: number): { f: THREE.Vector3; l: THREE.Vector3; hw: number } => {
    track.sample(track.wrapS(s), sm);
    const f = new THREE.Vector3(sm.tangent.x, 0, sm.tangent.z).normalize();
    return { f, l: sm.left.clone(), hw: sm.width / 2 };
  };
  const UV_WHITE = signCellUv(SIGN_CELL.white);
  const UV_HAZ = signCellUv(SIGN_CELL.hazard);
  const UV_PLANK = signCellUv(SIGN_CELL.planks);
  const POST = opts.snow ? [0.18, 0.19, 0.21] : [0.42, 0.44, 0.47];
  const WOOD = [0.42, 0.27, 0.15];
  const WHITE = [1, 1, 1];
  const BACK = [0.32, 0.34, 0.37];

  /** A board on one or two posts at the side of the road, facing the cars coming. side: +1 left, −1 right. */
  const board = (s: number, side: number, cell: number, size: number, hBottom: number, offset = 1.35): void => {
    const { f, l, hw } = frame(s);
    const lat = side * (hw + offset);
    const base = P(s, lat, -0.05);
    // posts
    deck.box(base, f, l, 0.04, 0.04, hBottom + size * 0.9, UV_WHITE, POST);
    // the face: a square quad facing back down the road (−f), its back a grey copy.
    const c = new THREE.Vector3().copy(base).addScaledVector(_fUp, hBottom + size / 2).addScaledVector(f, -0.06);
    const r = signCellUv(cell);
    const hs = size / 2;
    // Seen from a car coming up the road, the board's left edge is towards the car's left (+l).
    const q = (k: number, sh: number): THREE.Vector3 => new THREE.Vector3().copy(c).addScaledVector(l, k * hs).addScaledVector(_fUp, sh * hs);
    deck.quad(q(1, -1), q(-1, -1), q(-1, 1), q(1, 1), r, WHITE);
    const cb = new THREE.Vector3().copy(c).addScaledVector(f, 0.03);
    const qb = (k: number, sh: number): THREE.Vector3 => new THREE.Vector3().copy(cb).addScaledVector(l, k * hs).addScaledVector(_fUp, sh * hs);
    // (Back: same cut-out shape, darkened by the vertex colour; mirrored so the alpha outline matches.)
    deck.quad(qb(-1, -1), qb(1, -1), qb(1, 1), qb(-1, 1), [r[2], r[1], r[0], r[3]], BACK);
  };
  /** A striped pole (yellow/black), optionally with a small flag. */
  const pole = (s: number, lat: number, h: number, flag: number[] | null): void => {
    const { f, l } = frame(s);
    const base = P(s, lat, -0.05);
    // Stripes: stack of short boxes on the hazard cell (its diagonal stripes read as bands on a thin pole).
    deck.box(base, f, l, 0.06, 0.06, h, [UV_HAZ[0], UV_HAZ[1], UV_HAZ[0] + (UV_HAZ[2] - UV_HAZ[0]) * 0.25, UV_HAZ[3]], WHITE);
    if (flag) {
      const top = new THREE.Vector3().copy(base).addScaledVector(_fUp, h - 0.05);
      const side = Math.sign(lat) || 1;
      const a = top.clone();
      const b = top.clone().addScaledVector(l, -side * 1.2).addScaledVector(f, -0.2).addScaledVector(_fUp, -0.12);
      const c = b.clone().addScaledVector(_fUp, -0.65);
      const d = top.clone().addScaledVector(_fUp, -0.8);
      deck.quad(d, c, b, a, UV_WHITE, flag);
    }
  };

  /* ── boost strips ── */
  for (const z of BOOST_VISIBLE ? track.boostZones : []) {
    if (!inRange(z.s0) || z.len < 4) continue;
    counts.boost++;
    const tile = 2.6;
    const n = Math.max(2, Math.ceil(z.len / 1.0));
    const fadeLen = Math.min(3, z.len / 4);
    const glow = [1, 1, 1];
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
      // Three columns (follows the crown and any crossfall of the road).
      const lats0 = [-hw0, 0, hw0];
      const lats1 = [-hw1, 0, hw1];
      for (let c = 0; c < 2; c++) {
        const pa = P(s0, lats0[c], 0.035);
        const pb = P(s0, lats0[c + 1], 0.035);
        const pc = P(s1, lats1[c + 1], 0.035);
        const pd = P(s1, lats1[c], 0.035);
        // u runs right → left across the road (lateral −hw … +hw) mirrored so the chevron is symmetric anyway.
        const u0 = c * 0.5;
        const u1 = u0 + 0.5;
        strip.quad(pa, pb, pc, pd, [1 - u0, v0, 1 - u1, v1], [...glow, a0], [...glow, a0], [...glow, a1], [...glow, a1]);
      }
    }
    // Reflector posts along both edges, cyan caps.
    for (let x = 2; x < z.len - 1; x += 6) {
      const s = z.s0 + x;
      const { f, l, hw } = frame(s);
      for (const side of [1, -1]) {
        const base = P(s, side * (hw + 0.45), -0.03);
        deck.box(base, f, l, 0.05, 0.05, 0.55, UV_WHITE, [0.95, 0.96, 0.97]);
        deck.box(base.clone().addScaledVector(_fUp, 0.55), f, l, 0.055, 0.055, 0.14, UV_WHITE, [0.1, 0.85, 1.0]);
      }
    }
    // A gate over the start: two posts and a banner, plus a board on each side a little before.
    {
      const s = z.s0;
      const { f, l, hw } = frame(s);
      const span = hw + 0.9;
      const hBan = 4.6;
      for (const side of [1, -1]) {
        const base = P(s, side * span, -0.05);
        deck.box(base, f, l, 0.09, 0.09, hBan + 0.55, UV_WHITE, POST);
      }
      const yTop = Math.max(P(s, span, 0).y, P(s, -span, 0).y) + hBan;
      const cL = P(s, span, 0);
      const cR = P(s, -span, 0);
      cL.y = cR.y = yTop;
      const r = signCellUv(SIGN_CELL.banner);
      const bh = 1.0;
      const fo = (p: THREE.Vector3, dy: number, df: number): THREE.Vector3 => p.clone().addScaledVector(_fUp, dy).addScaledVector(f, df);
      // Front (towards the car coming): its left on the car's left (+l side = cL).
      deck.quad(fo(cL, 0, -0.05), fo(cR, 0, -0.05), fo(cR, bh, -0.05), fo(cL, bh, -0.05), r, WHITE);
      deck.quad(fo(cR, 0, 0.05), fo(cL, 0, 0.05), fo(cL, bh, 0.05), fo(cR, bh, 0.05), r, BACK);
      board(s - 45, -1, SIGN_CELL.boost, 1.35, 1.0);
      board(s - 45, 1, SIGN_CELL.boost, 1.35, 1.0);
    }
  }

  /* ── jumps, crests, washboard ── */
  for (const rf of track.reliefs) {
    if (!inRange(rf.s0)) continue;
    if (rf.kind === 'kicker') {
      counts.kicker++;
      const lipX = rf.len * 0.4;
      const startX = 0;
      const seg = 1.2;
      const n = Math.max(2, Math.ceil((lipX + 0.6 - startX) / seg));
      // Plank deck over the ramp, a little narrower than the road.
      for (let k = 0; k < n; k++) {
        const x0 = startX + ((lipX + 0.6 - startX) * k) / n;
        const x1 = startX + ((lipX + 0.6 - startX) * (k + 1)) / n;
        const s0 = rf.s0 + x0;
        const s1 = rf.s0 + x1;
        const w0 = frame(s0).hw * 0.82;
        const w1 = frame(s1).hw * 0.82;
        const last = k === n - 1;
        const r = last || k === 0 ? UV_HAZ : UV_PLANK;
        deck.quad(P(s0, w0, 0.045), P(s0, -w0, 0.045), P(s1, -w1, 0.045), P(s1, w1, 0.045), r, last || k === 0 ? WHITE : [1.15, 1.08, 1.0]);
        // Side walls: timber wedges along the deck's edges, rising to the lip (it reads as a built ramp).
        const wall = (x: number): number => 0.08 + 0.6 * Math.min(1, x / lipX);
        const h0 = wall(x0);
        const h1 = wall(x1);
        for (const side of [1, -1]) {
          const iA = P(s0, side * (w0 + 0.03), 0);
          const iB = P(s1, side * (w1 + 0.03), 0);
          const oA = P(s0, side * (w0 + 0.22), -0.05);
          const oB = P(s1, side * (w1 + 0.22), -0.05);
          const up = (p: THREE.Vector3, h: number): THREE.Vector3 => p.clone().addScaledVector(_fUp, h);
          const tone = last ? [0.55, 0.36, 0.2] : WOOD;
          // inner face, outer face, top (planks cell, along)
          deck.quad(iA, iB, up(iB, h1), up(iA, h0), UV_PLANK, tone);
          deck.quad(oB, oA, up(oA, h0 + 0.05), up(oB, h1 + 0.05), UV_PLANK, tone);
          deck.quad(up(iA, h0), up(iB, h1), up(oB, h1 + 0.05), up(oA, h0 + 0.05), UV_HAZ, [1, 1, 1]);
          if (last) deck.quad(iB, oB, up(oB, h1 + 0.05), up(iB, h1), UV_HAZ, [1, 1, 1]);
        }
      }
      // Tall striped poles with flags at the lip, both sides; warning boards ahead.
      const sLip = rf.s0 + lipX;
      const { hw } = frame(sLip);
      pole(sLip, hw + 0.9, 3.8, [1, 0.25, 0.15]);
      pole(sLip, -(hw + 0.9), 3.8, [1, 0.25, 0.15]);
      pole(rf.s0, hw + 0.9, 1.6, null);
      pole(rf.s0, -(hw + 0.9), 1.6, null);
      board(rf.s0 - 70, -1, SIGN_CELL.jump, 1.7, 1.15);
      board(rf.s0 - 70, 1, SIGN_CELL.jump, 1.7, 1.15);
    } else if (rf.kind === 'hump') {
      if (rf.amp < 0.12) continue;
      counts.crest++;
      board(rf.s0 - 55, -1, SIGN_CELL.crest, 1.5, 1.1);
      // Striped markers at the top (both sides): where the road drops away.
      const sTop = rf.s0 + rf.len / 2;
      const { hw } = frame(sTop);
      pole(sTop, hw + 0.8, 1.5, null);
      pole(sTop, -(hw + 0.8), 1.5, null);
    } else if (rf.kind === 'washboard') {
      counts.wash++;
      board(rf.s0 - 40, -1, SIGN_CELL.wash, 1.3, 1.0);
    }
  }

  const mats = featureMaterials();
  const geos: THREE.BufferGeometry[] = [];
  if (deck.triangles) {
    const g = deck.build();
    geos.push(g);
    const m = new THREE.Mesh(g, mats.deck);
    m.castShadow = true;
    m.receiveShadow = true;
    m.matrixAutoUpdate = false;
    group.add(m);
  }
  if (strip.triangles) {
    const g = strip.build();
    geos.push(g);
    const m = new THREE.Mesh(g, mats.strip);
    m.renderOrder = 2;
    m.matrixAutoUpdate = false;
    group.add(m);
  }
  return {
    group,
    triangles: deck.triangles + strip.triangles,
    counts,
    dispose(): void {
      for (const g of geos) g.dispose();
    },
  };
}
