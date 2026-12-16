/**
 * Course builder: a road described the way a road engineer would — straights and arcs of a given radius — turned into
 * the control points TrackSpline wants. Exactly two straights are marked `free`; their lengths are solved so that the
 * loop closes. Corner radii are therefore exact, which matters: corner speed is sqrt(mu·g·R).
 *
 * Conventions (same as core/circuits.ts): top-down, +Z is the direction of travel at the start line, heading
 * θ = atan2(Tx, Tz), LEFT turns increase θ. Positive `deg` = left.
 */
import type { TrackControlPoint } from './types';

export type Roadside = 'cliff' | 'rail' | 'trees' | 'open' | 'wall';

export interface CourseSeg {
  /** Straight: length in metres. */
  len?: number;
  /** Arc: radius in metres and signed sweep in degrees (+ = left). */
  r?: number;
  deg?: number;
  /** Height gained over this segment (m). The total is forced to zero. */
  rise?: number;
  /** Road width over this segment (m). */
  width?: number;
  /** One of the two straights whose length is solved to close the loop. */
  free?: boolean;
  /** Painted apex strips on the inside of the corner. */
  kerb?: boolean;
  /** What stands beyond the verge on each side (visual only). */
  left?: Roadside;
  right?: Roadside;
  /** Corner name (arcs only). */
  name?: string;
}

export interface BuiltCourse {
  points: TrackControlPoint[];
  /** Control point index at the middle of each named corner. */
  corners: { cp: number; name: string }[];
  /** Control point index at the start of each segment. */
  segStart: number[];
  length: number;
}

const D2R = Math.PI / 180;

interface Pose {
  x: number;
  z: number;
  th: number;
}

const advance = (p: Pose, seg: CourseSeg, lenOverride?: number): Pose => {
  if (seg.r !== undefined && seg.deg !== undefined) {
    const a = seg.deg * D2R;
    const sgn = Math.sign(a) || 1;
    // Centre is to the left (for a left turn) of the direction of travel. Left of heading θ is (cosθ, −sinθ).
    const cx = p.x + sgn * seg.r * Math.cos(p.th);
    const cz = p.z - sgn * seg.r * Math.sin(p.th);
    const th = p.th + a;
    return { x: cx - sgn * seg.r * Math.cos(th), z: cz + sgn * seg.r * Math.sin(th), th };
  }
  const L = lenOverride ?? seg.len ?? 0;
  return { x: p.x + L * Math.sin(p.th), z: p.z + L * Math.cos(p.th), th: p.th };
};

export const buildCourse = (segs: CourseSeg[], defaultWidth: number): BuiltCourse => {
  // 1. Solve the two free straights so the loop closes.
  const freeIdx = segs.map((s, i) => (s.free ? i : -1)).filter((i) => i >= 0);
  if (freeIdx.length !== 2) throw new Error('course needs exactly two free straights');
  const total = segs.reduce((a, s) => a + (s.deg ?? 0), 0);
  if (Math.abs(Math.abs(total) - 360) > 1e-6) throw new Error(`course turns ${total}°, needs ±360°`);
  const run = (la: number, lb: number): Pose => {
    let p: Pose = { x: 0, z: 0, th: 0 };
    segs.forEach((s, i) => {
      p = advance(p, s, i === freeIdx[0] ? la : i === freeIdx[1] ? lb : undefined);
    });
    return p;
  };
  const e0 = run(0, 0);
  const ea = run(1, 0);
  const eb = run(0, 1);
  const ax = ea.x - e0.x;
  const az = ea.z - e0.z;
  const bx = eb.x - e0.x;
  const bz = eb.z - e0.z;
  const det = ax * bz - az * bx;
  if (Math.abs(det) < 1e-6) throw new Error('free straights are parallel');
  const la = (-e0.x * bz + e0.z * bx) / det;
  const lb = (-ax * e0.z + az * e0.x) / det;
  if (la < 20 || lb < 20) throw new Error(`course does not close with positive straights (${la.toFixed(0)}, ${lb.toFixed(0)})`);
  const lens = segs.map((s, i) => (i === freeIdx[0] ? la : i === freeIdx[1] ? lb : s.len ?? Math.abs((s.deg ?? 0) * D2R) * (s.r ?? 0)));
  const length = lens.reduce((a, b) => a + b, 0);

  // 2. Height: integrate the rises and remove the residual linearly so the loop meets itself.
  const riseTotal = segs.reduce((a, s) => a + (s.rise ?? 0), 0);

  // 3. Emit control points.
  const points: TrackControlPoint[] = [];
  const corners: { cp: number; name: string }[] = [];
  const segStart: number[] = [];
  let p: Pose = { x: 0, z: 0, th: 0 };
  let dist = 0;
  let h = 0;
  segs.forEach((seg, i) => {
    const L = lens[i];
    const isArc = seg.r !== undefined;
    const step = isArc ? Math.min(Math.max((seg.r as number) * 0.42, 9), 46) : 80;
    const n = Math.max(1, Math.round(L / step));
    const prev = segs[(i - 1 + segs.length) % segs.length];
    segStart.push(points.length);
    for (let k = 0; k < n; k++) {
      const f = k / n;
      const q = isArc ? advance(p, { r: seg.r, deg: (seg.deg as number) * f }) : advance(p, seg, L * f);
      const d = dist + L * f;
      const y = h + (seg.rise ?? 0) * (f * f * (3 - 2 * f)) - (riseTotal * d) / length;
      // The first point of a segment sits on the joint: blend its width with the previous segment's.
      const w = k === 0 ? ((seg.width ?? defaultWidth) + (prev.width ?? defaultWidth)) / 2 : seg.width ?? defaultWidth;
      const cp: TrackControlPoint = { x: q.x, y, z: q.z, width: w, sideL: seg.left ?? 'trees', sideR: seg.right ?? 'trees' };
      if (isArc && seg.kerb !== false && Math.abs(seg.deg as number) >= 40) {
        if ((seg.deg as number) > 0) cp.kerbL = true;
        else cp.kerbR = true;
      }
      points.push(cp);
    }
    if (isArc && seg.name) corners.push({ cp: segStart[i] + Math.floor(n / 2), name: seg.name });
    p = advance(p, seg, L);
    dist += L;
    h += seg.rise ?? 0;
  });
  return { points, corners, segStart, length };
};
