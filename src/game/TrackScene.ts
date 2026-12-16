/**
 * The mountain road as a drawing: everything is flat colour in a few triangles — road, paint, kerbs, verges, guard
 * rails, rock cuts, the hills around and a dusk sky. Built once per course from the TrackSpline the physics drives on,
 * so what the eye sees and what the tyres feel are the same road.
 */
import * as THREE from 'three';
import type { TrackSpline, TrackSample } from '../core/track/TrackSpline';
import type { TrackDefinition } from '../core/types';
import { TRACK } from '../core/constants';
import { INK, PAL, Soup, lin, noise2, outlineGeometry, outlineMat, rng, toonMat } from './toon';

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

export const buildTrackScene = (track: TrackSpline, def: TrackDefinition): TrackScene => {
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
  const kerbL: boolean[] = [];
  const kerbR: boolean[] = [];
  const sideL: Side[] = [];
  const sideR: Side[] = [];
  const corridor = { kind: 'track' as const, minLateral: 0, maxLateral: 0 };
  for (let i = 0; i < N; i++) {
    track.sample(i * ds, sm);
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
  const P = (i: number, lat: number, y = 0): THREE.Vector3 => {
    const j = W(i);
    return new THREE.Vector3(X[j] + LX[j] * lat, Y[j] + y, Z[j] + LZ[j] * lat);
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
  const ctrl: number[] = []; // x, z, y triples
  for (let i = 0; i < N; i += 5) {
    ctrl.push(X[i], Z[i], Y[i]);
    const oL = BL[i] + 26;
    const oR = BR[i] + 26;
    ctrl.push(X[i] + LX[i] * oL, Z[i] + LZ[i] * oL, Y[i] + sideBias(sideL[i]));
    ctrl.push(X[i] - LX[i] * oR, Z[i] - LZ[i] * oR, Y[i] + sideBias(sideR[i]));
  }
  const nearestCentre = (x: number, z: number): { i: number; d: number } => {
    let best = 1e12;
    let bi = 0;
    for (let i = 0; i < N; i += 2) {
      const dx = X[i] - x;
      const dz = Z[i] - z;
      const d2 = dx * dx + dz * dz;
      if (d2 < best) {
        best = d2;
        bi = i;
      }
    }
    return { i: bi, d: Math.sqrt(best) };
  };
  const smooth = (a: number, b: number, x: number): number => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  const heightAt = (x: number, z: number): number => {
    let sw = 0;
    let sh = 0;
    let dmin = 1e12;
    for (let k = 0; k < ctrl.length; k += 3) {
      const dx = ctrl[k] - x;
      const dz = ctrl[k + 1] - z;
      const d2 = dx * dx + dz * dz;
      if (d2 < dmin) dmin = d2;
      const w = 1 / ((d2 + 40) * Math.sqrt(d2 + 40));
      sw += w;
      sh += w * ctrl[k + 2];
    }
    const d = Math.sqrt(dmin);
    // Flat ground: a field just below the road, hills only well away from it.
    if (flat) return -0.3 + smooth(130, 420, d) * (8 + 24 * (noise2(x / 120, z / 120) * 0.5 + 0.5) + 60 * smooth(260, 620, d));
    const far = smooth(45, 260, d);
    return sh / sw + noise2(x / 23, z / 23) * 1.6 * smooth(8, 40, d) + far * (16 + 26 * (noise2(x / 120, z / 120) * 0.5 + 0.5) + 60 * smooth(200, 520, d));
  };

  /* ── road, paint, verges, barriers ── */
  const soup = new Soup();
  const cAsphalt = lin(PAL.asphalt);
  const cAsphaltDark = lin(PAL.asphaltDark);
  const cPaint = lin(PAL.paint);
  const cYellow = lin(PAL.paintYellow);
  const cRed = lin(PAL.kerbRed);
  const cGrass = lin(PAL.grass);
  const cGrassDark = lin(PAL.grassDark);
  const cEarth = lin(PAL.earth);
  const cRock = lin(PAL.rock);
  const cRockDark = lin(PAL.rockDark);
  const cRail = lin(PAL.rail);
  const cRailDark = lin(PAL.railDark);
  const cInk = lin(INK);
  type RGB = [number, number, number];

  /** A strip between two lateral offsets (a = further left), facing up. */
  const ribbon = (latA: (i: number) => number, latB: (i: number) => number, y: number, colour: (i: number) => RGB | null): void => {
    for (let i = 0; i < N; i++) {
      const c = colour(i);
      if (!c) continue;
      const j = W(i + 1);
      soup.quad(P(i, latA(i), y), P(i, latB(i), y), P(j, latB(j), y), P(j, latA(j), y), c);
    }
  };
  const kerbW = TRACK.kerbWidth;
  // Asphalt, with a slightly darker band where the cars run.
  ribbon((i) => HW[i], (i) => HW[i] * 0.42, 0, () => cAsphalt);
  ribbon((i) => HW[i] * 0.42, (i) => -HW[i] * 0.42, 0, () => cAsphaltDark);
  ribbon((i) => -HW[i] * 0.42, (i) => -HW[i], 0, () => cAsphalt);
  // Edge lines and the ink that outlines the road.
  ribbon((i) => HW[i] - 0.22, (i) => HW[i] - 0.38, 0.02, () => cPaint);
  ribbon((i) => -HW[i] + 0.38, (i) => -HW[i] + 0.22, 0.02, () => cPaint);
  ribbon((i) => HW[i] + 0.02, (i) => HW[i] - 0.1, 0.022, () => cInk);
  ribbon((i) => -HW[i] + 0.1, (i) => -HW[i] - 0.02, 0.022, () => cInk);
  // Centre line: dashes on the straights, solid double line through the corners.
  if (!flat) ribbon((i) => 0.09, () => -0.09, 0.02, (i) => (Math.abs(K[i]) > 1 / 120 ? null : i % 5 < 2 ? cYellow : null));
  if (!flat) ribbon(() => 0.2, () => 0.08, 0.02, (i) => (Math.abs(K[i]) > 1 / 120 ? cYellow : null));
  if (!flat) ribbon(() => -0.08, () => -0.2, 0.02, (i) => (Math.abs(K[i]) > 1 / 120 ? cYellow : null));
  // Apex strips.
  ribbon((i) => HW[i] + kerbW, (i) => HW[i], 0.012, (i) => (kerbL[i] ? ((i >> 1) % 2 ? cRed : cPaint) : null));
  ribbon((i) => -HW[i], (i) => -HW[i] - kerbW, 0.012, (i) => (kerbR[i] ? ((i >> 1) % 2 ? cRed : cPaint) : null));
  // Verges.
  ribbon((i) => BL[i], (i) => HW[i] + (kerbL[i] ? kerbW : 0), 0, (i) => (flat ? (i >> 3) % 2 === 0 : noise2((i * ds) / 14, 1.3) > 0.1) ? cGrassDark : cGrass);
  ribbon((i) => -HW[i] - (kerbR[i] ? kerbW : 0), (i) => -BR[i], 0, (i) => (flat ? (i >> 3) % 2 === 0 : noise2((i * ds) / 14, 8.6) > 0.1) ? cGrassDark : cGrass);

  // Start line (chequered) and grid marks.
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

  // Barriers and the ground beyond them, one side at a time.
  const buildSide = (sign: 1 | -1, B: Float32Array, tags: Side[], cliff: Float32Array, seed: number): void => {
    const lat = (i: number, extra = 0): number => sign * (B[W(i)] + extra);
    const top = (i: number): number => rockH(W(i), seed) * cliff[W(i)];
    const outer = (i: number): THREE.Vector3 => {
      const p = P(i, lat(i, shelf));
      p.y = heightAt(p.x, p.z);
      return p;
    };
    const face = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, col: RGB): void => {
      // (near i, near i+1, far i+1, far i) faces the road on the left side; on the right side it must be reversed.
      if (sign > 0) soup.quad(a, b, c, d, col);
      else soup.quad(a, d, c, b, col);
    };
    for (let i = 0; i < N; i++) {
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
        // Rock face in two bands, so that it reads as strata.
        const m0 = P(i, lat(i) + lean0 * 0.35, h0 * 0.5);
        const m1 = P(i + 1, lat(i + 1) + lean1 * 0.35, h1 * 0.5);
        const dark = noise2((i * ds) / 6, seed + 9) > 0;
        face(base0, base1, m1, m0, dark ? cRockDark : cRock);
        face(m0, m1, t1, t0, dark ? cRock : cRockDark);
        // Shelf from the top of the cut back to the hillside.
        face(t0, t1, o1, o0, cGrassDark);
      } else {
        const tag = tags[i];
        if (tag === 'trees') {
          const b0 = P(i, lat(i, 1.3), 0.55);
          const b1 = P(i + 1, lat(i + 1, 1.3), 0.55);
          face(base0, base1, b1, b0, cEarth);
          face(b0, b1, o1, o0, cGrassDark);
        } else {
          face(base0, base1, o1, o0, noise2((i * ds) / 11, seed) > 0 ? cGrassDark : cGrass);
        }
      }
      // Skirt below the outer edge, to cover the seam with the terrain mesh.
      const s0 = o0.clone();
      const s1 = o1.clone();
      s0.y -= 3;
      s1.y -= 3;
      face(o0, o1, s1, s0, cGrassDark);
      face(o1, o0, s0, s1, cGrassDark);

      // Guard rail wherever there is no rock: a pale band on dark posts.
      if (c0 < 0.5 && tags[i] !== 'trees') {
        const inset = -sign * 0.25;
        const r0 = P(i, lat(i) + inset, 0.42);
        const r1 = P(i + 1, lat(i + 1) + inset, 0.42);
        const r2 = P(i + 1, lat(i + 1) + inset, 0.78);
        const r3 = P(i, lat(i) + inset, 0.78);
        face(r0, r1, r2, r3, cRail);
        // Back of the rail, seen across the hairpins.
        face(r1, r0, r3, r2, cRailDark);
        if (i % 2 === 0) soup.box(P(i, lat(i) + inset + sign * 0.07, 0.36), 0.05, 0.36, 0.05, Math.atan2(LX[i], LZ[i]), cRailDark);
      } else if (tags[i] === 'trees' && i % 3 === 0 && c0 < 0.5) {
        // Marker posts along the tree line.
        soup.box(P(i, lat(i) - sign * 0.3, 0.4), 0.05, 0.4, 0.05, 0, i % 6 === 0 ? cRed : cRail);
      }
    }
  };
  buildSide(1, BL, sideL, cliffL, 3.7);
  buildSide(-1, BR, sideR, cliffR, 12.9);

  /* ── a circuit's furniture: boards on the straights, tyre walls round the corners, a stand at the line ── */
  if (flat) {
    const cBoards: RGB[] = [lin(0xf4ecd8), lin(0xff5a36), lin(0xffc65a), lin(0x2bb3a3), lin(0x3d3a6b)];
    const cTyreA = lin(0xd8452e);
    const cTyreB = lin(0xf4ecd8);
    const yawAt = (i: number): number => Math.atan2(LX[W(i)], LZ[W(i)]);
    for (let i = 0; i < N; i++) {
      const k = Math.abs(K[i]);
      for (const sign of [1, -1] as const) {
        const B = sign > 0 ? BL[i] : BR[i];
        const outside = K[i] > 0 ? sign < 0 : sign > 0;
        if (k > 1 / 70 && outside) {
          // Tyre wall: a low striped band just inside the rail, all the way round the outside.
          soup.box(P(i, sign * (B - 0.75), 0.36), ds * 0.52, 0.36, 0.32, yawAt(i), (i >> 1) % 2 ? cTyreA : cTyreB);
        } else if (k < 1 / 260 && i % 7 === 0) {
          // Sponsor boards behind the rail, in runs of three.
          const run = Math.floor(i / 21);
          if ((run + (sign > 0 ? 0 : 1)) % 2 === 0) {
            const col = cBoards[(run * 3 + Math.floor(i / 7)) % cBoards.length];
            soup.box(P(i, sign * (B + 0.7), 1.05), 5.6, 0.55, 0.07, yawAt(i), col);
            soup.box(P(i, sign * (B + 0.7), 0.25), 0.07, 0.25, 0.07, yawAt(i), cInk);
            soup.box(P(i - 2, sign * (B + 0.7), 0.25), 0.07, 0.25, 0.07, yawAt(i), cInk);
            soup.box(P(i + 2, sign * (B + 0.7), 0.25), 0.07, 0.25, 0.07, yawAt(i), cInk);
          }
        }
      }
    }
    // Marker posts along both edges, close together: things that flick past at the edge of the picture.
    const cPost = lin(0xf4ecd8);
    const cPostTop = lin(0xff5a36);
    const every = Math.max(1, Math.round(7 / ds));
    for (let i = 0; i < N; i += every) {
      for (const sign of [1, -1] as const) {
        const B = (sign > 0 ? BL[i] : BR[i]) - 0.35;
        soup.box(P(i, sign * B, 0.42), 0.06, 0.42, 0.06, yawAt(i), cPost);
        soup.box(P(i, sign * B, 0.9), 0.07, 0.09, 0.07, yawAt(i), cPostTop);
      }
    }
    // Grandstand beside the grid, on whichever side has the room.
    for (const sign of [1, -1] as const) {
      const at = W(Math.round(-34 / ds));
      const B = sign > 0 ? BL[at] : BR[at];
      const c = P(at, sign * (B + 13));
      const nb = nearestCentre(c.x, c.z);
      if (nb.d < B + 9) continue;
      const yaw = yawAt(at);
      const crowd: RGB[] = [lin(0xff5a36), lin(0xffc65a), lin(0xf4ecd8), lin(0x2bb3a3), lin(0x8a6fd1)];
      for (let tier = 0; tier < 5; tier++) {
        const lat = sign * (B + 5.5 + tier * 1.9);
        soup.box(P(at, lat, 0.55 + tier * 0.75), 21, 0.55 + tier * 0.75, 0.95, yaw, tier % 2 ? cRail : cRailDark);
        for (let j = -9; j <= 9; j++) {
          if (noise2(j * 1.7, tier * 3.1 + sign) < -0.35) continue;
          const pp = P(at + Math.round((j * 2.1) / ds), lat, 1.45 + tier * 1.5);
          soup.box(pp, 0.32, 0.36, 0.3, yaw, crowd[(j * 7 + tier * 3 + 100) % crowd.length]);
        }
      }
      // Roof on four posts.
      soup.box(P(at, sign * (B + 10.2), 9.6), 22, 0.14, 5.6, yaw, lin(0xff5a36));
      for (const j of [-10, 10]) for (const d of [5.2, 15]) soup.box(P(at + Math.round((j * 2) / ds), sign * (B + d), 4.8), 0.14, 4.8, 0.14, yaw, cInk);
      break;
    }
  }

  // Start gantry.
  {
    const hw = HW[0] + 1.2;
    const yaw = Math.atan2(LX[0], LZ[0]);
    soup.box(P(0, hw, 2.6), 0.16, 2.6, 0.16, yaw, cInk);
    soup.box(P(0, -hw, 2.6), 0.16, 2.6, 0.16, yaw, cInk);
    for (let c = 0; c < 12; c++) {
      const a = hw - (c * 2 * hw) / 12 - hw / 12;
      soup.box(P(0, a, 5.3), 0.12, 0.42, hw / 12, yaw, c % 2 ? cPaint : cRed);
    }
  }

  const roadGeo = soup.build();
  const roadMat = toonMat({ vertexColors: true });
  const road = new THREE.Mesh(roadGeo, roadMat);
  road.matrixAutoUpdate = false;
  group.add(road);
  disposables.push(roadGeo, roadMat);
  let triangles = soup.triangles;

  /* ── terrain ── */
  {
    const b = track.bounds;
    const pad = 420;
    const cell = 9;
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
        const near = nearestCentre(x, z);
        const reach = Math.max(BL[near.i], BR[near.i]);
        // Under the road corridor and its shelves the terrain is pushed down out of sight.
        H[iz * (nx + 1) + ix] = flat ? heightAt(x, z) : heightAt(x, z) - 4 * (1 - smooth(reach + SHELF - 5, reach + SHELF + 1, near.d));
        D[iz * (nx + 1) + ix] = near.d;
      }
    }
    const ts = new Soup();
    const cFar = lin(PAL.mountainNear);
    const v = (ix: number, iz: number): THREE.Vector3 => new THREE.Vector3(x0 + ix * cell, H[iz * (nx + 1) + ix], z0 + iz * cell);
    const mix = (a: RGB, c: RGB, t: number): RGB => [a[0] + (c[0] - a[0]) * t, a[1] + (c[1] - a[1]) * t, a[2] + (c[2] - a[2]) * t];
    for (let iz = 0; iz < nz; iz++) {
      for (let ix = 0; ix < nx; ix++) {
        const a = v(ix, iz);
        const bq = v(ix + 1, iz);
        const c = v(ix + 1, iz + 1);
        const d = v(ix, iz + 1);
        const dist = D[iz * (nx + 1) + ix];
        const slope = Math.max(Math.abs(a.y - c.y), Math.abs(bq.y - d.y)) / (cell * 1.41);
        let col: RGB = slope > 0.75 ? cRock : noise2(a.x / 31, a.z / 31) > 0 ? cGrass : cGrassDark;
        // Aerial perspective: the hills go purple with distance.
        col = mix(col, cFar, 0.85 * smooth(140, 520, dist));
        // +Z is "down the page": a-d-c-b is counter-clockwise from above.
        ts.quad(a, d, c, bq, col);
      }
    }
    const geo = ts.build();
    const mat = toonMat({ vertexColors: true });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.matrixAutoUpdate = false;
    group.add(mesh);
    disposables.push(geo, mat);
    triangles += ts.triangles;
  }

  /* ── trees ── */
  {
    const rand = rng(1234);
    const pine = new Soup();
    const cTree = lin(PAL.tree);
    const cTreeDark = lin(PAL.treeDark);
    const cTrunk = lin(PAL.trunk);
    const cone = (y0: number, y1: number, r: number, col: RGB, seg = 6): void => {
      const apex = new THREE.Vector3(0, y1, 0);
      for (let k = 0; k < seg; k++) {
        const a0 = (k / seg) * Math.PI * 2;
        const a1 = ((k + 1) / seg) * Math.PI * 2;
        const p0 = new THREE.Vector3(Math.cos(a0) * r, y0, Math.sin(a0) * r);
        const p1 = new THREE.Vector3(Math.cos(a1) * r, y0, Math.sin(a1) * r);
        pine.tri(p0, apex, p1, col);
      }
    };
    pine.box(new THREE.Vector3(0, 0.7, 0), 0.16, 0.9, 0.16, 0, cTrunk);
    cone(1.0, 4.2, 1.7, cTreeDark);
    cone(2.6, 5.9, 1.25, cTree);
    cone(4.3, 7.4, 0.8, cTree);
    const pineGeo = pine.build();

    const broad = new Soup();
    broad.box(new THREE.Vector3(0, 0.8, 0), 0.18, 1.0, 0.18, 0, cTrunk);
    {
      const ico = new THREE.IcosahedronGeometry(1.9, 0);
      const pos = ico.getAttribute('position');
      for (let k = 0; k < pos.count; k += 3) {
        const a = new THREE.Vector3().fromBufferAttribute(pos, k);
        const bq = new THREE.Vector3().fromBufferAttribute(pos, k + 1);
        const c = new THREE.Vector3().fromBufferAttribute(pos, k + 2);
        for (const p of [a, bq, c]) {
          p.y = p.y * 0.85 + 3.2;
        }
        broad.tri(a, bq, c, (a.y + bq.y + c.y) / 3 > 3.3 ? cTree : cTreeDark);
      }
      ico.dispose();
    }
    const broadGeo = broad.build();

    const pines: THREE.Matrix4[] = [];
    const broads: THREE.Matrix4[] = [];
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const place = (x: number, z: number, kind: number, scale: number): void => {
      const y = heightAt(x, z) - 0.25;
      q.setFromAxisAngle(up, rand() * Math.PI * 2);
      const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(scale, scale * (0.85 + rand() * 0.4), scale));
      (kind < 0.72 ? pines : broads).push(m);
    };
    // Along the road.
    for (let i = 0; i < N; i += 3) {
      for (const sign of [1, -1] as const) {
        const tag = sign > 0 ? sideL[i] : sideR[i];
        const B = sign > 0 ? BL[i] : BR[i];
        const density = tag === 'trees' ? 0.95 : tag === 'cliff' ? 0.45 : tag === 'rail' ? 0.3 : tag === 'field' ? 0.22 : 0.08;
        if (rand() > density) continue;
        const out = flat ? B + (tag === 'trees' ? 1.6 + rand() * 9 : 3 + rand() * 14) : B + shelf + (tag === 'trees' ? -7 + rand() * 9 : 2 + rand() * 14);
        const j = W(i + Math.floor(rand() * 3));
        const tx = X[j] + LX[j] * sign * out;
        const tz = Z[j] + LZ[j] * sign * out;
        // Never on another part of the road: what is "beyond the barrier" here may be the next straight over.
        const nb = nearestCentre(tx, tz);
        if (nb.d < Math.max(BL[nb.i], BR[nb.i]) + shelf + 2.5) continue;
        place(tx, tz, rand(), 0.8 + rand() * 0.7);
      }
    }
    // Over the hills.
    const b = track.bounds;
    for (let n = 0; n < 1500 && pines.length + broads.length < 1150; n++) {
      const x = b.min.x - 200 + rand() * (b.max.x - b.min.x + 400);
      const z = b.min.z - 200 + rand() * (b.max.z - b.min.z + 400);
      const near = nearestCentre(x, z);
      if (near.d < Math.max(BL[near.i], BR[near.i]) + shelf + 4) continue;
      if (noise2(x / 60, z / 60) < -0.25) continue;
      place(x, z, rand(), 0.9 + rand() * 1.1);
    }
    const treeMat = toonMat({ vertexColors: true });
    const ink = outlineMat(0.0036);
    disposables.push(pineGeo, broadGeo, treeMat);
    for (const [geo, list] of [
      [pineGeo, pines],
      [broadGeo, broads],
    ] as const) {
      if (!list.length) continue;
      const mesh = new THREE.InstancedMesh(geo, treeMat, list.length);
      const og = outlineGeometry(geo);
      const hull = new THREE.InstancedMesh(og, ink, list.length);
      list.forEach((m, k) => {
        mesh.setMatrixAt(k, m);
        hull.setMatrixAt(k, m);
      });
      mesh.instanceMatrix.needsUpdate = true;
      hull.instanceMatrix.needsUpdate = true;
      mesh.frustumCulled = false;
      hull.frustumCulled = false;
      group.add(mesh, hull);
      disposables.push(og);
      triangles += (geo.getAttribute('position').count / 3) * list.length * 2;
    }
  }

  /* ── chevron boards on the outside of the tight corners ── */
  {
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
      // Outside of the corner: right side for a left turn.
      const sign = K[i] > 0 ? -1 : 1;
      const B = sign > 0 ? BL[i] : BR[i];
      const cl = sign > 0 ? cliffL[i] : cliffR[i];
      const inset = cl > 0.5 ? 0.25 : 0.45;
      const a = P(i - 1, sign * (B - inset), 0.95);
      const bq = P(i + 1, sign * (B - inset), 0.95);
      const h = 0.95;
      pos.push(a.x, a.y, a.z, bq.x, bq.y, bq.z, bq.x, bq.y + h, bq.z, a.x, a.y, a.z, bq.x, bq.y + h, bq.z, a.x, a.y + h, a.z);
      // The arrows are drawn pointing towards +u: map u along the direction of travel and they point the way the
      // road goes, whichever side the board stands on.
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

  /* ── sky: gradient dome, sun, far ridges ── */
  const sunDir = new THREE.Vector3(-0.62, 0.2, -0.76).normalize();
  {
    const centre = track.bounds.getCenter(new THREE.Vector3());
    const skyGeo = new THREE.SphereGeometry(2600, 24, 12);
    const skyMat = new THREE.ShaderMaterial({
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
          // Banded, like a printed sky: four flat tones with thin soft joins.
          vec3 c = horizon;
          c = mix(c, low, smoothstep(0.035, 0.06, h));
          c = mix(c, mid, smoothstep(0.15, 0.19, h));
          c = mix(c, top, smoothstep(0.36, 0.42, h));
          float a = dot(d, sunDir);
          // The sun: a flat disc with two printed rings of glow.
          c = mix(c, halo, 0.38 * smoothstep(0.972, 0.974, a));
          c = mix(c, halo, 0.45 * smoothstep(0.9875, 0.9885, a));
          c = mix(c, sunCol, smoothstep(0.9962, 0.9967, a));
          // Below the horizon: the valley haze.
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

    // Two saw-tooth ridges as flat silhouettes.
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
      const mat = new THREE.MeshBasicMaterial({ color: colour, side: THREE.DoubleSide, fog: false });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.frustumCulled = false;
      mesh.renderOrder = -9;
      group.add(mesh);
      disposables.push(geo, mat);
    };
    ridge(2300, 120, 260, PAL.mountainFar, 2.2);
    ridge(1700, 70, 170, PAL.mountainNear, 9.4);
  }

  const outline: { x: number; z: number }[] = [];
  for (let i = 0; i < N; i += 3) outline.push({ x: X[i], z: Z[i] });

  return {
    group,
    heightAt,
    outline,
    sunDir,
    triangles,
    dispose(): void {
      for (const d of disposables) d.dispose();
    },
  };
};
