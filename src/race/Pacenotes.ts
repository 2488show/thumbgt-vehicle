/**
 * 领航员路书：从赛道线形自动生成。
 *
 * - 弯：曲率连续超过 1/250 m 的一段算一个弯，按最小半径分级（拉力赛的 6 级制：6 最快、1 最慢），
 *   转过 140° 以上且半径小于 40 米的叫“发卡”，转过 100° 以上的加“长”。只有发卡和 1 级弯标“小心”。
 * - 起伏（来自赛道的 relief 数据）：kicker =「▲ 跳台」；hump 按坡顶的竖直曲率算腾空临界速度 v = √(g/κ)，
 *   不到 FLY_KMH 的报「▲ 坡顶可飞」（vFly 带上临界速度），否则报「坡顶」；首尾相距不到 15 米的几个 hump 并成一条
 *  「连续起伏 ×N」；washboard = 搓板。
 * - 加速带：「▶▶ 加速带」，每条一条，位置是加速带起点。
 * - 路面：沿中线（以及左右半边）路面类型变化的地方报“砂石 / 雪地 / 冰 / 泥 / 柏油”。
 *
 * 只依赖 TrackSpline，不碰画面；HUD 按车速提前若干米把下一条（和紧跟着的一条）显示出来。
 */
import { BOOST_VISIBLE } from '../core/constants';
import type { TrackSpline } from '../core/track/TrackSpline';
import type { LooseSurface } from '../core/types';

export type PacenoteKind = 'corner' | 'crest' | 'jump' | 'rough' | 'surface' | 'boost';

export interface Pacenote {
  /** 赛道上的位置（米，起点线为 0）：弯的入口、坡顶的起点、路面变化处。 */
  s: number;
  kind: PacenoteKind;
  /** 弯：+1 左 / −1 右；其余 0。 */
  dir: number;
  /** 弯的级别 1–6（6 最快），发卡为 0；其余为 0。 */
  grade: number;
  /** 显示用：图标和文字分开，HUD 自己排版。 */
  icon: string;
  text: string;
  /** 需要特别小心（发卡、1 级弯、飞跳（跳台和能飞的坡顶）、冰）。 */
  warn: boolean;
  /** 坡顶/连续起伏：多快会飞起来（km/h）。 */
  vFly?: number;
}

const STEP = 2;
const K_ON = 1 / 250;
const SURF_NAME: Record<LooseSurface | 'asphalt', string> = { dirt: '砂石', mud: '泥', snow: '雪地', ice: '冰', asphalt: '柏油' };

/** 坡顶腾空临界速度低于这个（km/h）才报「坡顶可飞」：比这快的坡顶在这些赛段上开不到。 */
const FLY_KMH = 170;
const G = 9.81;

const gradeOf = (r: number): number => (r >= 150 ? 6 : r >= 100 ? 5 : r >= 70 ? 4 : r >= 45 ? 3 : r >= 28 ? 2 : 1);

export const buildPacenotes = (track: TrackSpline): Pacenote[] => {
  const L = track.length;
  const n = Math.floor(L / STEP);
  const notes: Pacenote[] = [];

  // 1. 弯。曲率先做 10 米滑动平均，免得控制点的小折角报成弯。
  const raw = new Float64Array(n);
  for (let i = 0; i < n; i++) raw[i] = track.sampleAt(i * STEP).curvature;
  const k = new Float64Array(n);
  const W = 3;
  for (let i = 0; i < n; i++) {
    let a = 0;
    for (let j = -W; j <= W; j++) a += raw[(i + j + n) % n];
    k[i] = a / (2 * W + 1);
  }
  // 从一个直的地方开始扫，避免一个弯被起点线切成两半。
  let start = 0;
  for (let i = 0; i < n; i++) {
    if (Math.abs(k[i]) < K_ON * 0.5) {
      start = i;
      break;
    }
  }
  interface Run {
    i0: number;
    len: number;
    sign: number;
    kMax: number;
    turn: number;
  }
  const runs: Run[] = [];
  let cur: Run | null = null;
  for (let m = 0; m < n; m++) {
    const i = (start + m) % n;
    const kk = k[i];
    const sign = Math.sign(kk);
    if (Math.abs(kk) >= K_ON && (!cur || sign === cur.sign)) {
      if (!cur) cur = { i0: i, len: 0, sign, kMax: 0, turn: 0 };
      cur.len++;
      cur.kMax = Math.max(cur.kMax, Math.abs(kk));
      cur.turn += kk * STEP;
    } else {
      if (cur) runs.push(cur);
      cur = Math.abs(kk) >= K_ON ? { i0: i, len: 1, sign, kMax: Math.abs(kk), turn: kk * STEP } : null;
    }
  }
  if (cur) runs.push(cur);
  // 同向、中间直线不到 10 米的两段并成一个弯。
  const merged: Run[] = [];
  for (const r of runs) {
    const p = merged[merged.length - 1];
    const gap = p ? (r.i0 - (p.i0 + p.len) + n) % n : Infinity;
    if (p && p.sign === r.sign && gap * STEP < 10) {
      p.len += gap + r.len;
      p.kMax = Math.max(p.kMax, r.kMax);
      p.turn += r.turn;
    } else merged.push({ ...r });
  }
  for (const r of merged) {
    const deg = Math.abs(r.turn) * (180 / Math.PI);
    if (deg < 15) continue;
    // 半径：峰值曲率和平均曲率各取一半（只看峰值，短弯两头的过渡会把级别报得太低）。
    const R = 1 / (0.5 * r.kMax + (0.5 * Math.abs(r.turn)) / (r.len * STEP));
    const left = r.sign > 0;
    const hairpin = deg >= 140 && R < 40;
    const grade = hairpin ? 0 : gradeOf(R);
    const side = left ? '左' : '右';
    const text = hairpin ? `${side}发卡` : `${side} ${grade}${deg >= 100 ? ' 长' : ''}`;
    const icon = hairpin ? (left ? '↰' : '↱') : left ? '◀' : '▶';
    // 「小心」只留给真正要提前减速的：发卡和 1 级弯。2 级弯在山路上太常见，全标出来就没有提醒的意义了。
    notes.push({ s: r.i0 * STEP, kind: 'corner', dir: left ? 1 : -1, grade, icon, text, warn: hairpin || grade <= 1 });
  }

  // 2. 起伏。坡顶的临界速度用实际路面高度（底下的坡道也算上）求：一段里最凸处的 κ = −y''。
  const vFlyOver = (s0: number, len: number): number => {
    const H = 2;
    let k = 0;
    for (let x = 0; x <= len; x += 0.5) {
      const s = s0 + x;
      k = Math.max(k, -(track.heightAt(s + H) - 2 * track.heightAt(s) + track.heightAt(s - H)) / (H * H));
    }
    return k > 1e-6 ? Math.sqrt(G / k) * 3.6 : Infinity;
  };
  const humps = track.reliefs.filter((f) => f.kind === 'hump' && f.amp >= 0.15).sort((a, b) => a.s0 - b.s0);
  for (let i = 0; i < humps.length; ) {
    let j = i;
    while (j + 1 < humps.length && humps[j + 1].s0 - (humps[j].s0 + humps[j].len) < 15) j++;
    const s0 = humps[i].s0;
    const len = humps[j].s0 + humps[j].len - s0;
    const v = vFlyOver(s0, len);
    const fly = v <= FLY_KMH;
    const vFly = Math.round(v / 5) * 5;
    if (j > i) notes.push({ s: s0, kind: 'crest', dir: 0, grade: 0, icon: '▲', text: `连续起伏 ×${j - i + 1}`, warn: false, ...(fly ? { vFly } : {}) });
    else notes.push({ s: s0, kind: 'crest', dir: 0, grade: 0, icon: '▲', text: fly ? '坡顶可飞' : '坡顶', warn: fly, ...(fly ? { vFly } : {}) });
    i = j + 1;
  }
  for (const f of track.reliefs) {
    if (f.kind === 'kicker') notes.push({ s: f.s0, kind: 'jump', dir: 0, grade: 0, icon: '▲', text: '跳台', warn: true });
    else if (f.kind === 'washboard') notes.push({ s: f.s0, kind: 'rough', dir: 0, grade: 0, icon: '≋', text: '搓板', warn: false });
  }

  // 3. 加速带（长直道入口、飞跃落地处）。
  if (BOOST_VISIBLE) for (const z of track.boostZones) notes.push({ s: z.s0, kind: 'boost', dir: 0, grade: 0, icon: '▶▶', text: '加速带', warn: false });

  // 4. 路面变化：中线，以及只铺了半边的。
  const at = (s: number, lat: number): LooseSurface | 'asphalt' => track.looseSurfaceAt(s, lat) ?? 'asphalt';
  let prevC = at(0, 0);
  let prevL = at(0, 2);
  let prevR = at(0, -2);
  // 起点就不是柏油：开头报一次。
  if (prevC !== 'asphalt') notes.push({ s: 0, kind: 'surface', dir: 0, grade: 0, icon: '◆', text: SURF_NAME[prevC], warn: prevC === 'ice' });
  for (let i = 1; i < n; i++) {
    const s = i * STEP;
    const c = at(s, 0);
    const l = at(s, 2);
    const r = at(s, -2);
    if (l === r && c !== prevC) {
      notes.push({ s, kind: 'surface', dir: 0, grade: 0, icon: '◆', text: c === 'asphalt' ? '回柏油' : SURF_NAME[c], warn: c === 'ice' });
    } else if (l !== r && (l !== prevL || r !== prevR)) {
      const half = l !== 'asphalt' ? '左' : '右';
      const what = l !== 'asphalt' ? l : r;
      if (what !== 'asphalt') notes.push({ s, kind: 'surface', dir: 0, grade: 0, icon: '◆', text: `${half}半边${SURF_NAME[what]}`, warn: what === 'ice' });
    }
    prevC = c;
    prevL = l;
    prevR = r;
  }

  notes.sort((a, b) => a.s - b.s);
  return notes;
};

/**
 * 现在该念哪几条：车在 s、速度 v（m/s）时，提前 max(70, 3.2·v) 米报下一条；下一条之后 45 米内还有一条就连着报（“接”）。
 * 返回最多 2 条，已经开过的不再报。
 */
export const upcoming = (notes: Pacenote[], track: TrackSpline, s: number, v: number, out: Pacenote[]): Pacenote[] => {
  out.length = 0;
  if (!notes.length) return out;
  const reach = Math.max(70, 3.2 * v);
  let first = -1;
  let best = Infinity;
  for (let i = 0; i < notes.length; i++) {
    const d = track.distanceForward(s, notes[i].s);
    // distanceForward 在刚开过时接近一整圈：只看前方 reach 以内。
    if (d >= 0 && d <= reach && d < best) {
      best = d;
      first = i;
    }
  }
  if (first < 0) return out;
  const a = notes[first];
  out.push(a);
  const b = notes[(first + 1) % notes.length];
  if (b !== a && track.distanceForward(a.s, b.s) <= 45) out.push(b);
  return out;
};
