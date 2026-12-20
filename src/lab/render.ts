/**
 * 实验台的画面：全部画在一块 1920×1080 的 2D 画布上（没有 WebGL，画面是状态的纯函数，逐帧可复现）。
 * 三维用自己的小针孔相机投影：地面网格、车（几个盒子）、轨迹、受力箭头都是投影后画的。
 */
import type { Experiment, Chart, Ruler, Mark } from './experiments';
import { fm } from './experiments';
import type { Log, Result } from './sim';
import type { CarSnap } from './types';

export const W = 1920;
export const H = 1080;
export const COL_A = '#2f6fdb';
export const COL_B = '#e8730c';
const COL_FX = '#1f9d55';
const COL_FY = '#d6336c';
const INK = '#1d2127';
const GRAY = '#6b7280';
const PAPER = '#f5f4ef';
export const SANS = '"Noto Sans CJK SC","Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif';
export const MONO = '"DejaVu Sans Mono","JetBrains Mono",Consolas,monospace';

type Ctx = CanvasRenderingContext2D;
type V3 = [number, number, number];

/* ───────────── 预处理（每个实验一次） ───────────── */
export interface Prepared {
  exp: Experiment;
  res: Result;
  /** chartData[c][g] 是图 c、组 g 每一步的取值。 */
  chartData: Float32Array[][];
  /** 每轮到当前步为止的最大 |F|/Fz（摩擦圆的“已用半径”）。 */
  ring: Float32Array[][];
  rulers: Ruler[];
  marks: Mark[][];
  runFrames: number;
  stepsPerFrame: number;
}

export const FPS = 30;

export const prepare = (res: Result): Prepared => {
  const { exp, a, b } = res;
  const logs = [a, b];
  const chartData = exp.charts.map((c) =>
    logs.map((l) => {
      const arr = new Float32Array(l.steps + 1);
      for (let i = 0; i <= l.steps; i++) arr[i] = c.f(l, i);
      return arr;
    }),
  );
  // E7 的最后一张图是两次运行的位置差
  if (exp.showHash) {
    const last = exp.charts.length - 1;
    for (let i = 0; i <= a.steps; i++) {
      const d = Math.hypot(a.snaps[i].pos[0] - b.snaps[i].pos[0], a.snaps[i].pos[1] - b.snaps[i].pos[1], a.snaps[i].pos[2] - b.snaps[i].pos[2]);
      chartData[last][0][i] = d;
      chartData[last][1][i] = d;
    }
  }
  const ring = logs.map((l) =>
    [0, 1, 2, 3].map((w) => {
      const arr = new Float32Array(l.steps + 1);
      let m = 0;
      for (let i = 0; i <= l.steps; i++) {
        const ws = l.snaps[i].wheels[w];
        if (ws.load > 500) m = Math.max(m, Math.hypot(ws.fx, ws.fy) / ws.load);
        arr[i] = m;
      }
      return arr;
    }),
  );
  const rate = exp.rate ?? 1;
  const stepsPerFrame = (4 * rate);
  return {
    exp,
    res,
    chartData,
    ring: ring as unknown as Float32Array[][],
    rulers: exp.rulers ? exp.rulers(a, b) : [],
    marks: [exp.marks ? exp.marks(a, res.ma) : [], exp.marks ? exp.marks(b, res.mb) : []],
    runFrames: Math.ceil(a.steps / stepsPerFrame) + 1,
    stepsPerFrame,
  };
};

/* ───────────── 向量与相机 ───────────── */
const qrot = (q: [number, number, number, number], v: V3): V3 => {
  const [x, y, z, w] = q;
  const [vx, vy, vz] = v;
  const tx = 2 * (y * vz - z * vy);
  const ty = 2 * (z * vx - x * vz);
  const tz = 2 * (x * vy - y * vx);
  return [vx + w * tx + (y * tz - z * ty), vy + w * ty + (z * tx - x * tz), vz + w * tz + (x * ty - y * tx)];
};
const add = (a: V3, b: V3, k = 1): V3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const norm = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

interface Box { x: number; y: number; w: number; h: number }
interface Cam { pos: V3; f: V3; r: V3; u: V3; focal: number; box: Box }
const NEAR = 0.6;

const makeCam = (target: V3, height: number, back: number, box: Box): Cam => {
  const pos: V3 = [target[0], target[1] + height, target[2] - back];
  const f = norm(sub(target, pos));
  const r = norm(cross(f, [0, 1, 0]));
  const u = cross(r, f);
  const fov = (46 * Math.PI) / 180;
  return { pos, f, r, u, focal: box.h / 2 / Math.tan(fov / 2), box };
};
const proj = (c: Cam, p: V3): [number, number, number] | null => {
  const d = sub(p, c.pos);
  const z = dot(d, c.f);
  if (z < NEAR) return null;
  return [c.box.x + c.box.w / 2 + (c.focal * dot(d, c.r)) / z, c.box.y + c.box.h / 2 - (c.focal * dot(d, c.u)) / z, z];
};
/** 线段对近平面裁剪后投影。 */
const projSeg = (c: Cam, p: V3, q: V3): [number, number, number, number] | null => {
  const dp = dot(sub(p, c.pos), c.f);
  const dq = dot(sub(q, c.pos), c.f);
  if (dp < NEAR && dq < NEAR) return null;
  let a = p;
  let b = q;
  if (dp < NEAR) a = add(p, sub(q, p), (NEAR - dp) / (dq - dp));
  else if (dq < NEAR) b = add(q, sub(p, q), (NEAR - dq) / (dp - dq));
  const pa = proj(c, a);
  const pb = proj(c, b);
  return pa && pb ? [pa[0], pa[1], pb[0], pb[1]] : null;
};

/* ───────────── 文字工具 ───────────── */
const font = (px: number, bold = false, mono = false): string => `${bold ? '600 ' : ''}${px}px ${mono ? MONO : SANS}`;
const text = (ctx: Ctx, s: string, x: number, y: number, o: { px?: number; bold?: boolean; mono?: boolean; color?: string; align?: CanvasTextAlign; base?: CanvasTextBaseline } = {}): void => {
  ctx.font = font(o.px ?? 24, o.bold, o.mono);
  ctx.fillStyle = o.color ?? INK;
  ctx.textAlign = o.align ?? 'left';
  ctx.textBaseline = o.base ?? 'alphabetic';
  ctx.fillText(s, x, y);
};
/** 按宽度折行（中文逐字、英文按空格也行），返回折完后的下一行基线 y。 */
const wrap = (ctx: Ctx, s: string, x: number, y: number, maxW: number, lineH: number, o: { px?: number; bold?: boolean; color?: string; mono?: boolean } = {}): number => {
  ctx.font = font(o.px ?? 28, o.bold, o.mono);
  let line = '';
  // 数字、字母、小数点、单位连在一起不拆开（避免 “4.” / “0 s” 断行）
  for (const ch of s.match(/(?:[A-Za-z0-9.,°%+−\-/_]+|[\s\S])[，。；：、）)”！？]*/gu) ?? []) {
    const t = line + ch;
    if (ctx.measureText(t).width > maxW && line) {
      text(ctx, line, x, y, o);
      y += lineH;
      line = ch;
    } else line = t;
  }
  if (line) {
    text(ctx, line, x, y, o);
    y += lineH;
  }
  return y;
};
const rrect = (ctx: Ctx, x: number, y: number, w: number, h: number, r: number): void => {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
};
const sgn = (v: number, d: number): string => (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(d);

/* ───────────── 双框画面 ───────────── */
const BOX_Y = 76;
const BOX_H = 580;
const BOXES: Box[] = [
  { x: 20, y: BOX_Y, w: 930, h: BOX_H },
  { x: 970, y: BOX_Y, w: 930, h: BOX_H },
];
const CH_Y = 670;
const CH_H = 392;

const yawOf = (s: CarSnap): number => {
  const f = qrot(s.quat, [0, 0, 1]);
  return Math.atan2(f[0], f[2]);
};

const drawGround = (ctx: Ctx, cam: Cam, tgt: V3, origin: V3): void => {
  const b = cam.box;
  ctx.fillStyle = '#e6e8ea';
  ctx.fillRect(b.x, b.y, b.w, b.h);
  // 1 m 细网格（只画靠近相机目标的一块，越远越淡）
  const R = 15;
  const cx = Math.round(tgt[0]);
  const cz = Math.round(tgt[2]);
  ctx.lineWidth = 1;
  for (let k = -R; k <= R; k++) {
    for (const axis of [0, 1]) {
      const major = axis === 0 ? (cx + k) % 10 === 0 : (cz + k) % 10 === 0;
      if (major) continue;
      const p = axis === 0 ? ([cx + k, 0, cz - R] as V3) : ([cx - R, 0, cz + k] as V3);
      const q = axis === 0 ? ([cx + k, 0, cz + R] as V3) : ([cx + R, 0, cz + k] as V3);
      const s = projSeg(cam, p, q);
      if (!s) continue;
      ctx.strokeStyle = 'rgba(40,50,60,0.10)';
      ctx.beginPath();
      ctx.moveTo(s[0], s[1]);
      ctx.lineTo(s[2], s[3]);
      ctx.stroke();
    }
  }
  // 10 m 粗网格 + 刻度（相对出发点）
  const RM = 140;
  const x0 = Math.round((tgt[0] - RM) / 10) * 10;
  const z0 = Math.round((tgt[2] - RM) / 10) * 10;
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = 'rgba(40,50,60,0.34)';
  for (let x = x0; x <= tgt[0] + RM; x += 10) {
    const s = projSeg(cam, [x, 0, tgt[2] - RM], [x, 0, tgt[2] + RM]);
    if (s) {
      ctx.beginPath();
      ctx.moveTo(s[0], s[1]);
      ctx.lineTo(s[2], s[3]);
      ctx.stroke();
    }
  }
  for (let z = z0; z <= tgt[2] + RM; z += 10) {
    const s = projSeg(cam, [tgt[0] - RM, 0, z], [tgt[0] + RM, 0, z]);
    if (s) {
      ctx.beginPath();
      ctx.moveTo(s[0], s[1]);
      ctx.lineTo(s[2], s[3]);
      ctx.stroke();
    }
  }
  // 刻度数字：z 线的数字放在目标右侧 9 m 处，x 线的数字放在目标前方 21 m 处
  ctx.save();
  ctx.beginPath();
  ctx.rect(b.x, b.y, b.w, b.h);
  ctx.clip();
  for (let z = z0; z <= tgt[2] + 40; z += 10) {
    const p = proj(cam, [tgt[0] - 9.5, 0, z]);
    if (p && p[1] > b.y + 60 && p[1] < b.y + b.h - 20) text(ctx, `${z - origin[2]}`, p[0], p[1] - 3, { px: 15, mono: true, color: 'rgba(40,50,60,0.75)', align: 'center' });
  }
  for (let x = x0; x <= tgt[0] + RM; x += 10) {
    const p = proj(cam, [x, 0, tgt[2] + 17]);
    if (p && p[0] > b.x + 20 && p[0] < b.x + b.w - 20) text(ctx, `${x - origin[0]}`, p[0], p[1] - 3, { px: 15, mono: true, color: 'rgba(40,50,60,0.75)', align: 'center' });
  }
  ctx.restore();
};

const drawRuler = (ctx: Ctx, cam: Cam, r: Ruler): void => {
  ctx.lineWidth = 2;
  ctx.strokeStyle = INK;
  const s = projSeg(cam, [r.x, 0.02, r.z0], [r.x, 0.02, r.z0 + r.len]);
  if (s) {
    ctx.beginPath();
    ctx.moveTo(s[0], s[1]);
    ctx.lineTo(s[2], s[3]);
    ctx.stroke();
  }
  for (let d = 0; d <= r.len + 1e-6; d += r.step) {
    const big = Math.abs(d % r.label) < 1e-6;
    const t = projSeg(cam, [r.x - (big ? 0.9 : 0.45), 0.02, r.z0 + d], [r.x + (big ? 0.9 : 0.45), 0.02, r.z0 + d]);
    if (t) {
      ctx.lineWidth = big ? 2.4 : 1.6;
      ctx.beginPath();
      ctx.moveTo(t[0], t[1]);
      ctx.lineTo(t[2], t[3]);
      ctx.stroke();
    }
    if (big) {
      const p = proj(cam, [r.x - 1.2, 0.02, r.z0 + d]);
      if (p) text(ctx, `${d} m`, p[0], p[1] + 5, { px: 18, bold: true, mono: true, align: 'right', color: INK });
    }
  }
  const p = proj(cam, [r.x, 0.02, r.z0 + r.len]);
  if (p) text(ctx, r.title, p[0], p[1] - 10, { px: 17, bold: true, align: 'center', color: INK });
};

interface BoxModel { c: V3; ax: V3[]; hs: V3; color: string; top?: string; glass?: boolean }
const FACES: { n: number; s: number; verts: [number, number, number][] }[] = [];
// 六个面：(轴, 方向) → 四个角
for (let ax = 0; ax < 3; ax++) {
  for (const sg of [-1, 1]) {
    const u = (ax + 1) % 3;
    const v = (ax + 2) % 3;
    const verts: [number, number, number][] = [];
    for (const [su, sv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const p: [number, number, number] = [0, 0, 0];
      p[ax] = sg;
      p[u] = su;
      p[v] = sv;
      verts.push(p);
    }
    FACES.push({ n: ax, s: sg, verts });
  }
}
const shade = (hex: string, k: number): string => {
  const n = parseInt(hex.slice(1), 16);
  const r = Math.min(255, Math.round(((n >> 16) & 255) * k));
  const g = Math.min(255, Math.round(((n >> 8) & 255) * k));
  const b = Math.min(255, Math.round((n & 255) * k));
  return `rgb(${r},${g},${b})`;
};
const LIGHT = norm([0.35, 1, -0.45]);

const drawBox = (ctx: Ctx, cam: Cam, m: BoxModel): void => {
  const faces: { depth: number; pts: [number, number][]; fill: string }[] = [];
  for (const f of FACES) {
    const nrm = m.ax[f.n].map((x) => x * f.s) as V3;
    const fc = add(m.c, nrm, [m.hs[f.n]][0]);
    if (dot(nrm, sub(cam.pos, fc)) <= 0) continue;
    const pts: [number, number][] = [];
    let ok = true;
    for (const vt of f.verts) {
      let p = m.c;
      for (let a = 0; a < 3; a++) p = add(p, m.ax[a], vt[a] * m.hs[a]);
      const q = proj(cam, p);
      if (!q) {
        ok = false;
        break;
      }
      pts.push([q[0], q[1]]);
    }
    if (!ok) continue;
    const up = nrm[1] > 0.7;
    const light = 0.62 + 0.38 * Math.max(0, dot(nrm, LIGHT));
    let base = m.color;
    if (up && m.top) base = m.top;
    // 驾驶舱的前挡风玻璃（朝前的面）涂深色，方便分清车头
    const fwd = m.ax[2];
    if (m.glass && f.n === 2 && f.s === 1 && dot(nrm, fwd) > 0.9) base = '#46576b';
    faces.push({ depth: dot(sub(fc, cam.pos), cam.f), pts, fill: shade(base, light) });
  }
  faces.sort((a, b) => b.depth - a.depth);
  for (const f of faces) {
    ctx.beginPath();
    ctx.moveTo(f.pts[0][0], f.pts[0][1]);
    for (let i = 1; i < 4; i++) ctx.lineTo(f.pts[i][0], f.pts[i][1]);
    ctx.closePath();
    ctx.fillStyle = f.fill;
    ctx.fill();
    ctx.strokeStyle = 'rgba(20,25,30,0.55)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }
};

const drawCar = (ctx: Ctx, cam: Cam, s: CarSnap, steer: number[] | undefined, tint: string): void => {
  const q = s.quat;
  const fx = qrot(q, [0, 0, 1]);
  const lf = qrot(q, [1, 0, 0]);
  const up = qrot(q, [0, 1, 0]);
  const at = (l: number, h: number, f: number): V3 => add(add(add(s.pos as V3, lf, l), up, h), fx, f);
  // 影子
  const yaw = yawOf(s);
  const sy = Math.sin(yaw);
  const cy = Math.cos(yaw);
  const corner = (l: number, f: number): V3 => [s.pos[0] + cy * l + sy * f, 0.01, s.pos[2] - sy * l + cy * f];
  const sh = [corner(-1, -2.2), corner(1, -2.2), corner(1, 2.2), corner(-1, 2.2)].map((p) => proj(cam, p));
  if (sh.every((p) => p)) {
    ctx.beginPath();
    sh.forEach((p, i) => (i ? ctx.lineTo(p![0], p![1]) : ctx.moveTo(p![0], p![1])));
    ctx.closePath();
    ctx.fillStyle = 'rgba(0,0,0,0.18)';
    ctx.fill();
  }
  const boxes: { d: number; m: BoxModel }[] = [];
  const body: BoxModel = { c: at(0, 0.55, 0), ax: [lf, up, fx], hs: [0.875, 0.27, 2.15], color: '#d5dae0', top: tint };
  const cab: BoxModel = { c: at(0, 1.06, -0.25), ax: [lf, up, fx], hs: [0.74, 0.24, 1.0], color: '#eef0f3', top: '#f7f8fa', glass: true };
  const nose: BoxModel = { c: at(0, 0.45, 2.2), ax: [lf, up, fx], hs: [0.86, 0.14, 0.07], color: '#2b3038' };
  const tail: BoxModel = { c: at(0, 0.62, -2.18), ax: [lf, up, fx], hs: [0.8, 0.09, 0.05], color: '#c0392b' };
  boxes.push({ d: 0, m: body }, { d: 0, m: cab }, { d: 0, m: nose }, { d: 0, m: tail });
  for (let i = 0; i < 4; i++) {
    const w = s.wheels[i];
    const st = steer ? steer[i] : 0;
    const cs = Math.cos(st);
    const sn = Math.sin(st);
    // 前轮绕车身竖轴转 st（+ 向左）
    const wf: V3 = norm([fx[0] * cs + lf[0] * sn, fx[1] * cs + lf[1] * sn, fx[2] * cs + lf[2] * sn]);
    const wl: V3 = norm([lf[0] * cs - fx[0] * sn, lf[1] * cs - fx[1] * sn, lf[2] * cs - fx[2] * sn]);
    boxes.push({ d: 0, m: { c: w.pos as V3, ax: [wl, up, wf], hs: [0.12, 0.31, 0.31], color: '#30353d' } });
  }
  for (const b of boxes) b.d = dot(sub(b.m.c, cam.pos), cam.f);
  boxes.sort((a, b) => b.d - a.d);
  for (const b of boxes) drawBox(ctx, cam, b.m);
};

const arrow = (ctx: Ctx, x0: number, y0: number, x1: number, y1: number, color: string): void => {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy);
  if (len < 4) return;
  const ux = dx / len;
  const uy = dy / len;
  const head = Math.min(14, len * 0.5);
  const draw = (w: number, c: string): void => {
    ctx.strokeStyle = c;
    ctx.fillStyle = c;
    ctx.lineWidth = w;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1 - ux * head * 0.6, y1 - uy * head * 0.6);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x1 - ux * head - uy * head * 0.55, y1 - uy * head + ux * head * 0.55);
    ctx.lineTo(x1 - ux * head + uy * head * 0.55, y1 - uy * head - ux * head * 0.55);
    ctx.closePath();
    ctx.fill();
  };
  draw(6.5, 'rgba(255,255,255,0.9)');
  draw(3.4, color);
};

const N_PER_M = 2500; // 箭头：1 m 对应 2.5 kN

const drawForces = (ctx: Ctx, cam: Cam, s: CarSnap, steer: number[] | undefined): void => {
  const yaw = yawOf(s);
  for (let i = 0; i < 4; i++) {
    const w = s.wheels[i];
    if (!w.contact) continue;
    const h = yaw + (steer ? steer[i] : 0);
    const fw: V3 = [Math.sin(h), 0, Math.cos(h)];
    const lf: V3 = [Math.cos(h), 0, -Math.sin(h)];
    const base: V3 = [w.pos[0], 0.45, w.pos[2]];
    const p0 = proj(cam, base);
    if (!p0) continue;
    for (const [force, dir, col] of [[w.fx, fw, COL_FX], [w.fy, lf, COL_FY]] as [number, V3, string][]) {
      const m = Math.max(-4, Math.min(4, force / N_PER_M));
      if (Math.abs(m) < 0.12) continue;
      const p1 = proj(cam, add(base, dir, m));
      if (p1) arrow(ctx, p0[0], p0[1], p1[0], p1[1], col);
    }
    ctx.beginPath();
    ctx.arc(p0[0], p0[1], 3.2, 0, 7);
    ctx.fillStyle = INK;
    ctx.fill();
  }
};

const drawTrail = (ctx: Ctx, cam: Cam, log: Log, step: number, color: string): void => {
  ctx.beginPath();
  let started = false;
  const stride = 3;
  for (let i = 0; i <= step; i += stride) {
    const p = proj(cam, [log.snaps[i].pos[0], 0.03, log.snaps[i].pos[2]]);
    if (!p) {
      started = false;
      continue;
    }
    if (!started) {
      ctx.moveTo(p[0], p[1]);
      started = true;
    } else ctx.lineTo(p[0], p[1]);
  }
  const p = proj(cam, [log.snaps[step].pos[0], 0.03, log.snaps[step].pos[2]]);
  if (p && started) ctx.lineTo(p[0], p[1]);
  ctx.strokeStyle = 'rgba(255,255,255,0.8)';
  ctx.lineWidth = 6;
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = 3;
  ctx.stroke();
};

const chip = (ctx: Ctx, s: string, x: number, y: number, bg: string, fg: string, px = 22): number => {
  ctx.font = font(px, true);
  const w = ctx.measureText(s).width + 24;
  rrect(ctx, x, y, w, px + 16, 8);
  ctx.fillStyle = bg;
  ctx.fill();
  text(ctx, s, x + 12, y + px + 3, { px, bold: true, color: fg });
  return w;
};

/** 摩擦圆（g-g）：车体朝上，点的位置 = 当前合加速度的方向（向左加速度 → 点在左边）。 */
const drawGG = (ctx: Ctx, x: number, y: number, size: number, log: Log, step: number, range: number, color: string): void => {
  const cx = x + size / 2;
  const cy = y + size / 2;
  const k = size / 2 / range;
  rrect(ctx, x, y, size, size, 8);
  ctx.fillStyle = 'rgba(255,255,255,0.86)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(40,50,60,0.4)';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x + 6, cy);
  ctx.lineTo(x + size - 6, cy);
  ctx.moveTo(cx, y + 6);
  ctx.lineTo(cx, y + size - 6);
  ctx.stroke();
  for (let g = 0.5; g <= range + 1e-6; g += 0.5) {
    ctx.beginPath();
    ctx.arc(cx, cy, g * k, 0, 7);
    ctx.strokeStyle = g % 1 === 0 ? 'rgba(40,50,60,0.55)' : 'rgba(40,50,60,0.22)';
    ctx.stroke();
  }
  for (let j = 40; j >= 0; j -= 4) {
    const i = Math.max(0, step - j);
    const sn = log.snaps[i];
    ctx.beginPath();
    ctx.arc(cx - sn.latG * k, cy - sn.lonG * k, j === 0 ? 5.5 : 2.4, 0, 7);
    ctx.fillStyle = j === 0 ? color : color + '66';
    ctx.fill();
  }
  text(ctx, '整车 g-g（1 g 圈）', x + 6, y - 5, { px: 14, color: INK, bold: true });
};

/** 四轮摩擦圆：点 = (−fy, −fx)/Fz（力的方向，车头朝上），虚线圈 = 到目前为止用过的最大 |F|/Fz。 */
const drawWheelCircles = (ctx: Ctx, x: number, y: number, size: number, log: Log, ring: Float32Array[], step: number, color: string): void => {
  const names = ['左前', '右前', '左后', '右后'];
  const R = size * 0.42;
  const scale = R / 1.8; // 1.8 的 |F|/Fz 画满
  for (let i = 0; i < 4; i++) {
    const cx = x + (i % 2) * size + size / 2;
    const cy = y + Math.floor(i / 2) * size + size / 2;
    rrect(ctx, cx - size / 2 + 2, cy - size / 2 + 2, size - 4, size - 4, 6);
    ctx.fillStyle = 'rgba(255,255,255,0.86)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(40,50,60,0.3)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - R, cy);
    ctx.lineTo(cx + R, cy);
    ctx.moveTo(cx, cy - R);
    ctx.lineTo(cx, cy + R);
    ctx.strokeStyle = 'rgba(40,50,60,0.2)';
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, ring[i][step] * scale, 0, 7);
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.setLineDash([]);
    const w = log.snaps[step].wheels[i];
    if (w.load > 300) {
      const mx = Math.max(-1.9, Math.min(1.9, w.fy / w.load));
      const my = Math.max(-1.9, Math.min(1.9, w.fx / w.load));
      ctx.beginPath();
      ctx.arc(cx - mx * scale, cy - my * scale, 4.5, 0, 7);
      ctx.fillStyle = w.locked ? '#c92a2a' : INK;
      ctx.fill();
    }
    text(ctx, names[i], cx - size / 2 + 6, cy - size / 2 + 17, { px: 13, color: GRAY });
  }
  text(ctx, '四轮摩擦圆（虚线 = 已用最大值）', x + 2, y - 5, { px: 14, bold: true });
};

const drawLoads = (ctx: Ctx, x: number, y: number, log: Log, step: number, color: string): void => {
  const names = ['左前', '右前', '左后', '右后'];
  const bw = 34;
  const bh = 100;
  const gap = 14;
  rrect(ctx, x - 8, y - 22, 4 * (bw + gap) + 2, bh + 62, 8);
  ctx.fillStyle = 'rgba(255,255,255,0.86)';
  ctx.fill();
  text(ctx, '四轮载荷', x, y - 5, { px: 14, bold: true });
  for (let i = 0; i < 4; i++) {
    const bx = x + i * (bw + gap);
    const l = log.snaps[step].wheels[i].load;
    const hh = Math.min(1, l / 6000) * bh;
    ctx.fillStyle = 'rgba(40,50,60,0.12)';
    ctx.fillRect(bx, y + 4, bw, bh);
    ctx.fillStyle = color;
    ctx.fillRect(bx, y + 4 + bh - hh, bw, hh);
    text(ctx, (l / 1000).toFixed(1), bx + bw / 2, y + bh + 20, { px: 15, mono: true, align: 'center' });
    text(ctx, names[i], bx + bw / 2, y + bh + 36, { px: 12, color: GRAY, align: 'center' });
  }
};

export const drawView = (ctx: Ctx, p: Prepared, g: 0 | 1, step: number): void => {
  const { exp, res } = p;
  const log = g === 0 ? res.a : res.b;
  const box = BOXES[g];
  const col = g === 0 ? COL_A : COL_B;
  const s = log.snaps[step];
  const ex = log.extras[step];
  const origin: V3 = [exp.start.pos[0], 0, exp.start.pos[2]];
  // 相机目标：车身稍后一点（车在画面偏上，下方留给仪表），再加一点速度前瞻
  const tgt: V3 = [s.pos[0] + s.vel[0] * exp.camera.look, 0, s.pos[2] - 4.5 + s.vel[2] * exp.camera.look];
  const cam = makeCam(tgt, exp.camera.height, exp.camera.back, box);

  ctx.save();
  ctx.beginPath();
  ctx.rect(box.x, box.y, box.w, box.h);
  ctx.clip();
  drawGround(ctx, cam, tgt, origin);
  for (const r of p.rulers) drawRuler(ctx, cam, r);
  for (const m of p.marks[g]) {
    if (step < m.step) continue;
    const sg = projSeg(cam, [-14, 0.03, m.z], [14, 0.03, m.z]);
    if (sg) {
      ctx.strokeStyle = col;
      ctx.lineWidth = 3;
      ctx.setLineDash([10, 6]);
      ctx.beginPath();
      ctx.moveTo(sg[0], sg[1]);
      ctx.lineTo(sg[2], sg[3]);
      ctx.stroke();
      ctx.setLineDash([]);
      text(ctx, m.text, Math.max(sg[0], sg[2]) + 8, (sg[1] + sg[3]) / 2 + 5, { px: 19, bold: true, color: col });
    }
  }
  drawTrail(ctx, cam, log, step, col);
  const steer = ex?.wheelSteer;
  drawCar(ctx, cam, s, steer, col === COL_A ? '#a9c4f5' : '#f6c697');
  drawForces(ctx, cam, s, steer);

  // 左上：组别标签
  const tag = g === 0 ? '对照组' : '实验组';
  const gdef = g === 0 ? exp.control : exp.test;
  const w1 = chip(ctx, tag, box.x + 12, box.y + 12, col, '#ffffff', 24);
  chip(ctx, gdef.label, box.x + 12 + w1 + 8, box.y + 12, 'rgba(255,255,255,0.92)', col, 24);
  // 介入指示
  let px = box.x + 12;
  const py = box.y + 62;
  const pill = (label: string, on: boolean, onColor: string): void => {
    ctx.font = font(17, true);
    const w = ctx.measureText(label).width + 20;
    rrect(ctx, px, py, w, 28, 14);
    ctx.fillStyle = on ? onColor : 'rgba(255,255,255,0.7)';
    ctx.fill();
    ctx.strokeStyle = on ? onColor : 'rgba(40,50,60,0.35)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    text(ctx, label, px + 10, py + 20, { px: 17, bold: true, color: on ? '#fff' : GRAY });
    px += w + 8;
  };
  for (const k of exp.pills ?? []) {
    if (k === 'abs') pill('ABS 介入', !!ex && Math.min(...ex.absFactor) < 0.9 && log.inputs[step].brake > 0.05 && s.speed > 2, '#7048e8');
    if (k === 'tc') pill('TC 介入', !!ex && ex.tcFactor < 0.97, '#7048e8');
    if (k === 'lock') pill('车轮抱死', s.wheels.some((w) => w.locked) && s.speed > 3, '#c92a2a');
    if (k === 'spin') pill('驱动轮空转', s.wheels.some((w) => w.slip > 2 && w.fx > 0), '#c92a2a');
  }
  if (gdef.pending) {
    ctx.font = font(18, true);
    const w = ctx.measureText('待接入').width + 24;
    rrect(ctx, box.x + box.w - w - 12, box.y + box.h - 44, w, 32, 8);
    ctx.fillStyle = '#f59f00';
    ctx.fill();
    text(ctx, '待接入', box.x + box.w - w, box.y + box.h - 21, { px: 18, bold: true, color: '#fff' });
  }
  // 右上：数字（等宽）
  const rx = box.x + box.w - 12;
  rrect(ctx, rx - 292, box.y + 10, 292, 126, 8);
  ctx.fillStyle = 'rgba(255,255,255,0.88)';
  ctx.fill();
  const lines: [string, string][] = [
    ['车速', `${(s.speed * 3.6).toFixed(1).padStart(6)} km/h`],
    ['侧向', `${sgn(s.latG, 2).padStart(6)} g`],
    ['纵向', `${sgn(s.lonG, 2).padStart(6)} g`],
    ['侧偏角', `${sgn(s.sideslip * 57.2958, 1).padStart(6)} °`],
  ];
  lines.forEach(([k, v], i) => {
    text(ctx, k, rx - 280, box.y + 40 + i * 28, { px: 17, color: GRAY });
    text(ctx, v, rx - 8, box.y + 40 + i * 28, { px: 22, mono: true, bold: true, align: 'right' });
  });
  if (exp.showHash) {
    rrect(ctx, box.x + 12, box.y + 100, 520, 70, 8);
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    ctx.fill();
    text(ctx, `步 ${String(step).padStart(4)} / ${log.steps}`, box.x + 24, box.y + 128, { px: 20, mono: true, color: GRAY });
    text(ctx, log.hashes[step], box.x + 24, box.y + 158, { px: 26, mono: true, bold: true, color: col });
  }
  // 底部：g-g、四轮摩擦圆、载荷
  const bottom = box.y + box.h;
  drawGG(ctx, box.x + 14, bottom - 14 - 150, 150, log, step, exp.ggRange, col);
  drawWheelCircles(ctx, box.x + 14 + 150 + 22, bottom - 14 - 150 + 0, 75, log, p.ring[g], step, col);
  drawLoads(ctx, box.x + box.w - 4 * 48 - 6, bottom - 14 - 130, log, step, col);
  // 图例
  const lx = box.x + 14 + 150 + 22 + 150 + 22;
  const ly = bottom - 14 - 62;
  rrect(ctx, lx - 8, ly - 22, 232, 80, 8);
  ctx.fillStyle = 'rgba(255,255,255,0.86)';
  ctx.fill();
  arrow(ctx, lx, ly, lx + 44, ly, COL_FX);
  text(ctx, '纵向力（+ 驱动）', lx + 54, ly + 5, { px: 15 });
  arrow(ctx, lx, ly + 28, lx + 44, ly + 28, COL_FY);
  text(ctx, '侧向力（+ 向左）', lx + 54, ly + 33, { px: 15 });
  text(ctx, '箭头 1 m = 2.5 kN', lx, ly + 52, { px: 13, color: GRAY });
  ctx.restore();
  ctx.strokeStyle = col;
  ctx.lineWidth = 4;
  ctx.strokeRect(box.x, box.y, box.w, box.h);
};

/* ───────────── 遥测曲线 ───────────── */
const drawChart = (ctx: Ctx, p: Prepared, ci: number, x: number, y: number, w: number, h: number, step: number): void => {
  const c: Chart = p.exp.charts[ci];
  const { a } = p.res;
  rrect(ctx, x, y, w, h, 8);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = 'rgba(40,50,60,0.25)';
  ctx.lineWidth = 1;
  ctx.stroke();
  text(ctx, c.label, x + 14, y + 28, { px: 20, bold: true });
  text(ctx, c.unit, x + 14, y + 50, { px: 14, color: GRAY });
  const L = 56;
  const Rr = 14;
  const T = 66;
  const B = 34;
  const px0 = x + L;
  const pw = w - L - Rr;
  const py0 = y + T;
  const ph = h - T - B;
  const dur = a.steps * a.dt;
  const mapX = (i: number): number => px0 + (i / a.steps) * pw;
  const mapY = (v: number): number => py0 + ph - ((Math.max(c.min, Math.min(c.max, v)) - c.min) / (c.max - c.min)) * ph;
  ctx.font = font(13, false, true);
  ctx.textBaseline = 'middle';
  const span = c.max - c.min;
  const raw = span / 4;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const stepV = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((v) => v >= raw) ?? raw;
  for (let v = Math.ceil(c.min / stepV - 1e-9) * stepV; v <= c.max + 1e-9; v += stepV) {
    const yy = mapY(v);
    ctx.strokeStyle = 'rgba(40,50,60,0.12)';
    ctx.beginPath();
    ctx.moveTo(px0, yy);
    ctx.lineTo(px0 + pw, yy);
    ctx.stroke();
    text(ctx, Math.abs(v) >= 10 || Number.isInteger(v) ? v.toFixed(0) : v.toFixed(stepV < 0.5 ? 2 : 1), px0 - 6, yy, { px: 13, mono: true, color: GRAY, align: 'right', base: 'middle' });
  }
  if (c.min < 0 && c.max > 0) {
    ctx.strokeStyle = 'rgba(40,50,60,0.45)';
    ctx.beginPath();
    ctx.moveTo(px0, mapY(0));
    ctx.lineTo(px0 + pw, mapY(0));
    ctx.stroke();
  }
  const tick = dur > 30 ? 10 : dur > 12 ? 2 : 1;
  for (let s = 0; s <= dur + 1e-6; s += tick) {
    const xx = px0 + (s / dur) * pw;
    ctx.strokeStyle = 'rgba(40,50,60,0.08)';
    ctx.beginPath();
    ctx.moveTo(xx, py0);
    ctx.lineTo(xx, py0 + ph);
    ctx.stroke();
    text(ctx, `${s}`, xx, py0 + ph + 16, { px: 13, mono: true, color: GRAY, align: 'center', base: 'alphabetic' });
  }
  text(ctx, 't / s', px0 + pw, py0 + ph + 30, { px: 12, color: GRAY, align: 'right' });
  ctx.save();
  ctx.beginPath();
  ctx.rect(px0, py0 - 2, pw, ph + 4);
  ctx.clip();
  const stride = Math.max(1, Math.round(a.steps / 500));
  for (let g = 0; g < 2; g++) {
    const arr = p.chartData[ci][g];
    ctx.beginPath();
    for (let i = 0; i <= step; i += stride) (i ? ctx.lineTo(mapX(i), mapY(arr[i])) : ctx.moveTo(mapX(i), mapY(arr[i])));
    ctx.lineTo(mapX(step), mapY(arr[step]));
    ctx.strokeStyle = g === 0 ? COL_A : COL_B;
    ctx.lineWidth = g === 0 ? 5 : 2.4;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.restore();
  ctx.strokeStyle = 'rgba(29,33,39,0.7)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(mapX(step), py0);
  ctx.lineTo(mapX(step), py0 + ph);
  ctx.stroke();
  for (let g = 0; g < 2; g++) {
    ctx.beginPath();
    ctx.arc(mapX(step), mapY(p.chartData[ci][g][step]), 5, 0, 7);
    ctx.fillStyle = g === 0 ? COL_A : COL_B;
    ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  const va = p.chartData[ci][0][step];
  const vb = p.chartData[ci][1][step];
  text(ctx, fm(va, Math.abs(c.max) >= 20 ? 1 : 2), x + w - 14, y + 28, { px: 18, mono: true, bold: true, color: COL_A, align: 'right' });
  text(ctx, fm(vb, Math.abs(c.max) >= 20 ? 1 : 2), x + w - 14, y + 50, { px: 18, mono: true, bold: true, color: COL_B, align: 'right' });
};

export const drawRun = (ctx: Ctx, p: Prepared, idx: number, total: number, step: number): void => {
  const { exp, res } = p;
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, W, H);
  // 顶栏
  text(ctx, exp.id, 24, 52, { px: 40, bold: true, mono: true });
  text(ctx, exp.title, 108, 52, { px: 36, bold: true });
  text(ctx, `变量：${exp.variable}`, 420, 50, { px: 22, color: GRAY });
  const t = step * res.a.dt;
  text(ctx, `t = ${t.toFixed(2)} s   步 ${String(step).padStart(4)}   ×${exp.rate ?? 1}`, W - 24, 50, { px: 26, mono: true, bold: true, align: 'right' });
  ctx.fillStyle = 'rgba(40,50,60,0.18)';
  ctx.fillRect(0, 66, W, 4);
  ctx.fillStyle = INK;
  ctx.fillRect(0, 66, (step / res.a.steps) * W, 4);
  drawView(ctx, p, 0, step);
  drawView(ctx, p, 1, step);
  const cw = (W - 40 - 3 * 14) / 4;
  for (let k = 0; k < exp.charts.length; k++) drawChart(ctx, p, k, 20 + k * (cw + 14), CH_Y, cw, CH_H, step);
  void idx;
  void total;
};

/* ───────────── 卡片 ───────────── */
const cardFrame = (ctx: Ctx, left: string, right: string): void => {
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = INK;
  ctx.fillRect(110, 92, W - 220, 3);
  text(ctx, left, 110, 76, { px: 26, color: GRAY });
  text(ctx, right, W - 110, 76, { px: 26, color: GRAY, align: 'right', mono: true });
  ctx.fillStyle = 'rgba(40,50,60,0.3)';
  ctx.fillRect(110, H - 80, W - 220, 1);
  text(ctx, '所有数据来自同一份引擎代码逐帧计算（固定步长 1/120 s），画面不含脚本动画。', 110, H - 42, { px: 22, color: GRAY });
  ctx.fillStyle = COL_A;
  ctx.fillRect(W - 450, H - 56, 26, 14);
  text(ctx, '对照组', W - 416, H - 42, { px: 22, color: GRAY });
  ctx.fillStyle = COL_B;
  ctx.fillRect(W - 300, H - 56, 26, 14);
  text(ctx, '实验组', W - 266, H - 42, { px: 22, color: GRAY });
};

export const drawCover = (ctx: Ctx, exps: Experiment[]): void => {
  cardFrame(ctx, '拇指 GT 车辆引擎', '实验报告');
  text(ctx, '拇指 GT 车辆引擎', 110, 270, { px: 112, bold: true });
  text(ctx, '实验报告', 110, 380, { px: 84, bold: true, color: GRAY });
  text(ctx, '轮胎物理 · 辅助驾驶 · 确定性：每一项都做成“只改一个变量”的对照实验', 110, 460, { px: 34 });
  let y = 530;
  for (const e of exps) {
    text(ctx, e.id, 110, y, { px: 34, bold: true, mono: true });
    text(ctx, e.title, 200, y, { px: 34, bold: true });
    text(ctx, e.headline, 560, y, { px: 30, color: GRAY });
    y += 52;
  }
  text(ctx, '左框对照组（蓝），右框实验组（橙）：同一台车、同一段输入、同一块场地，只差表头写的那一个参数。', 110, 950, { px: 28 });
};

export const drawTitleCard = (ctx: Ctx, p: Prepared, idx: number, total: number): void => {
  const e = p.exp;
  cardFrame(ctx, '拇指 GT 车辆引擎 · 实验报告', `第 ${idx + 1} / ${total} 项`);
  text(ctx, e.id, 110, 230, { px: 128, bold: true, mono: true });
  text(ctx, e.title, 110 + 128 * 0.62 * 2 + 40, 230, { px: 84, bold: true });
  let y = 320;
  const lab = (s: string, yy: number): void => text(ctx, s, 110, yy, { px: 28, color: GRAY, bold: true });
  const X = 330;
  const MW = 1440;
  const sep = (yy: number): void => {
    ctx.fillStyle = 'rgba(40,50,60,0.18)';
    ctx.fillRect(110, yy, W - 220, 1);
  };
  lab('假设', y + 6);
  y = wrap(ctx, e.hypothesis, X, y + 6, MW, 42, { px: 30 });
  y += 12;
  sep(y);
  y += 44;
  lab('自变量', y);
  y = wrap(ctx, e.variable, X, y, MW, 42, { px: 30, bold: true });
  y += 6;
  for (let g = 0; g < 2; g++) {
    const gd = g === 0 ? e.control : e.test;
    const col = g === 0 ? COL_A : COL_B;
    ctx.fillStyle = col;
    rrect(ctx, 110, y - 26, 150, 38, 8);
    ctx.fill();
    text(ctx, g === 0 ? '对照组' : '实验组', 185, y + 2, { px: 24, bold: true, color: '#fff', align: 'center' });
    text(ctx, gd.label + (gd.pending ? '   【占位：' + gd.pending + '】' : ''), X, y, { px: 30, bold: true, color: col });
    y += 48;
  }
  y += 4;
  sep(y);
  y += 44;
  lab('控制条件', y);
  for (const c of e.controls) y = wrap(ctx, '· ' + c, X, y, MW, 40, { px: 28 });
  y += 6;
  sep(y);
  y += 44;
  lab('读数', y);
  wrap(ctx, e.readouts, X, y, MW, 40, { px: 28 });
};

const diffStr = (a: number, b: number, d: number): string => (Number.isFinite(a) && Number.isFinite(b) ? `${b - a >= 0 ? '+' : '−'}${Math.abs(b - a).toFixed(d)}` : '—');
const relStr = (a: number, b: number): string => (Number.isFinite(a) && Number.isFinite(b) && Math.abs(a) > 1e-9 ? `${b - a >= 0 ? '+' : '−'}${Math.abs(((b - a) / a) * 100).toFixed(0)}%` : '—');

/** 两条轨迹的小平面图（等比例）。 */
const drawMiniPath = (ctx: Ctx, p: Prepared, x: number, y: number, w: number, h: number): void => {
  const logs = [p.res.a, p.res.b];
  let x0 = Infinity;
  let x1 = -Infinity;
  let z0 = Infinity;
  let z1 = -Infinity;
  for (const l of logs) {
    for (let i = 0; i <= l.steps; i += 4) {
      x0 = Math.min(x0, l.snaps[i].pos[0]);
      x1 = Math.max(x1, l.snaps[i].pos[0]);
      z0 = Math.min(z0, l.snaps[i].pos[2]);
      z1 = Math.max(z1, l.snaps[i].pos[2]);
    }
  }
  const span = Math.max(8, x1 - x0, z1 - z0);
  const k = Math.min(w, h) / span;
  const cx = x + w / 2 - ((x0 + x1) / 2) * -k;
  void cx;
  rrect(ctx, x, y, w, h, 8);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = 'rgba(40,50,60,0.25)';
  ctx.stroke();
  const ox = x + w / 2 + ((x0 + x1) / 2) * k; // x 向左为正，画面向右 = −x
  const oy = y + h / 2 + ((z0 + z1) / 2) * k;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  logs.forEach((l, g) => {
    ctx.beginPath();
    for (let i = 0; i <= l.steps; i += 3) {
      const px = ox - l.snaps[i].pos[0] * k;
      const py = oy - l.snaps[i].pos[2] * k;
      if (i) ctx.lineTo(px, py);
      else ctx.moveTo(px, py);
    }
    ctx.strokeStyle = g === 0 ? COL_A : COL_B;
    ctx.lineWidth = 3.5;
    ctx.setLineDash(g === 0 ? [] : [10, 6]);
    ctx.stroke();
    ctx.setLineDash([]);
  });
  ctx.restore();
  text(ctx, `两组轨迹（俯视，北向朝上，等比例）`, x + 10, y + h - 10, { px: 14, color: GRAY });
};

export const drawResultCard = (ctx: Ctx, p: Prepared, idx: number, total: number): void => {
  const e = p.exp;
  const { ma, mb, pair } = p.res;
  cardFrame(ctx, '拇指 GT 车辆引擎 · 实验报告', `第 ${idx + 1} / ${total} 项`);
  text(ctx, e.id, 110, 190, { px: 72, bold: true, mono: true });
  text(ctx, `${e.title} · 测量结果`, 280, 190, { px: 52, bold: true });
  const cols = { label: 110, a: 1090, b: 1330, d: 1560, r: 1790 };
  const nRows = e.rows.length + (e.pairRows?.length ?? 0);
  const pitch = nRows > 5 ? 56 : 68;
  let y = 270;
  text(ctx, '读数', cols.label, y, { px: 24, color: GRAY, bold: true });
  text(ctx, '对照组', cols.a, y, { px: 24, color: COL_A, bold: true, align: 'right' });
  text(ctx, '实验组', cols.b, y, { px: 24, color: COL_B, bold: true, align: 'right' });
  text(ctx, '差值', cols.d, y, { px: 24, color: GRAY, bold: true, align: 'right' });
  text(ctx, '相对', cols.r, y, { px: 24, color: GRAY, bold: true, align: 'right' });
  ctx.fillStyle = INK;
  ctx.fillRect(110, y + 14, W - 220, 2);
  y += 62;
  for (const r of e.rows) {
    const va = ma[r.key];
    const vb = mb[r.key];
    const na = typeof va === 'number' ? va : NaN;
    const nb = typeof vb === 'number' ? vb : NaN;
    text(ctx, r.label, cols.label, y, { px: 27 });
    if (r.unit) text(ctx, r.unit, cols.label + 0, y + 26, { px: 17, color: GRAY });
    const better = r.better && Number.isFinite(na) && Number.isFinite(nb) && na !== nb ? (r.better === 'lower' ? (nb < na ? 1 : 0) : nb > na ? 1 : 0) : -1;
    const isStr = typeof va === 'string';
    text(ctx, isStr ? String(va) : fm(na, r.digits), cols.a, y, { px: isStr ? 22 : 32, mono: true, bold: better === 0, align: 'right', color: COL_A });
    text(ctx, isStr ? String(vb) : fm(nb, r.digits), cols.b, y, { px: isStr ? 22 : 32, mono: true, bold: better === 1, align: 'right', color: COL_B });
    if (!isStr) {
      text(ctx, diffStr(na, nb, r.digits), cols.d, y, { px: 30, mono: true, align: 'right' });
      text(ctx, relStr(na, nb), cols.r, y, { px: 30, mono: true, align: 'right', color: GRAY });
    }
    ctx.fillStyle = 'rgba(40,50,60,0.14)';
    ctx.fillRect(110, y + pitch / 2 + 2, W - 220, 1);
    y += pitch;
  }
  for (const r of e.pairRows ?? []) {
    text(ctx, r.label, cols.label, y, { px: 27 });
    text(ctx, `${fm(pair[r.key], r.key === 'maxdiff' ? 0 : 0)} ${r.unit}`, cols.b, y, { px: 34, mono: true, bold: true, align: 'right' });
    y += pitch;
  }
  text(ctx, '粗体 = 该读数里相对更好的一组（按读数含义定义的方向）', 110, y - 8, { px: 18, color: GRAY });
  let top = Math.max(y + 24, 620);
  if (e.fairness) {
    top = Math.max(top, y + 150);
    wrap(ctx, e.fairness, 110, y + 18, W - 220, 30, { px: 21, color: GRAY });
  }
  const avail = H - 100 - top;
  ctx.fillStyle = INK;
  ctx.fillRect(110, top, 8, avail);
  text(ctx, '结论', 140, top + 34, { px: 26, color: GRAY, bold: true });
  wrap(ctx, e.conclude(ma, mb, pair), 140, top + 90, 1080, 52, { px: 38, bold: true });
  drawMiniPath(ctx, p, 1300, top, 510, avail);
};

export const drawSummary = (ctx: Ctx, ps: Prepared[]): void => {
  cardFrame(ctx, '拇指 GT 车辆引擎 · 实验报告', '总结');
  text(ctx, '总结', 110, 200, { px: 80, bold: true });
  let y = 300;
  for (const p of ps) {
    text(ctx, p.exp.id, 110, y, { px: 40, bold: true, mono: true });
    text(ctx, p.exp.title, 220, y, { px: 36, bold: true });
    y = wrap(ctx, p.exp.conclude(p.res.ma, p.res.mb, p.res.pair), 560, y, 1250, 40, { px: 26 });
    y += 28;
  }
};
