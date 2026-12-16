/**
 * 真机录制器（Recorder）。地址带 `#rec`（可与 `#demo` 同用，如 `#demo,rec`）时，每场比赛自动按帧记录，
 * 比赛结束（或中途退回车库）后在屏幕左上角放一个“导出录制”按钮：能用系统分享就分享文件，不能就下载。
 *
 * ── 文件格式（version 1）────────────────────────────────────────────────────────────
 * 文件名 `thumbgt-<赛道>-<车>-<年月日-时分>.rec.json.gz`（浏览器没有 CompressionStream 时是不压缩的 `.rec.json`）。
 * 解压后是一个 JSON 对象：
 *   format   "thumbgt-rec"
 *   version  1
 *   meta     元数据：game、build（打包文件名里的哈希）、recordedAt（ISO 时间）、reason（finish | quit）、
 *            car / carName / track / trackName / laps / rivals / level、
 *            tuning（所有滑杆当前值，id → 值）、timeScale、arc（ARC 全部参数）、pilot（PILOT 全部参数）、
 *            thumb（拇指方案 CONTROL_PRESETS.thumb）、fullAngle（这台车拉满的甩尾角，弧度）、sweetLo / sweetHi、
 *            surfaces（路面代码表，下标即代码）、device（ua、platform、dpr、screen、viewport、cores、memory、
 *            touchPoints、lang）、result（名次、最快圈、各圈时间，秒）、hz（目标采样率 30）
 *   track    { length 米, step 米, curv: 每 step 米一个中心线曲率，整数，单位 1e-4 / 米，正 = 左弯 }
 *   cols     列名数组；scale 每列的倍数（存的是 round(值 × scale)）
 *   data     按列存放的整数数组，**差分编码**：每列第一个数是原值，之后每个数是与前一个的差。
 *            还原：对每列做累加，再除以 scale。
 * 列（约 30 帧每秒降采样，一行一个采样）：
 *   t     真实时间（秒，从比赛开始）          sim   模拟时间（秒，world.time）
 *   fps   这一段的平均帧率                      held  拇指是否按住（0/1）
 *   drag  拇指横拉量 −1..1（正 = 左）           steer 车实际收到的转向输入 −1..1（脚本代开时是脚本给的）
 *   want  目标甩尾角，占拉满角的比例（带符号，由输入按手感模型的曲线算出，未经甩尾速度限制）
 *   ang   实际甩尾角（车头与行进方向夹角），占拉满角的比例（带符号）
 *   v     速度 m/s      gear  挡位      rpm   转速
 *   thr   油门 0..1     brk   刹车 0..1  ab    自动刹车（0/1）  hb  手刹（0/1）
 *   push  出弯助推 0..1                  chg   助推充能 0..1
 *   lap   圈（过起终点加一）  s  沿中心线位置（米）  lat  横向偏移（米，正 = 左）
 *   off   出了路面的轮子数（0..4）         hit   这一帧碰撞的速度变化（m/s，冲量 ÷ 车重；≥ 1.1 算撞上，游戏里同一门槛出火花）
 *   w0..w3   各轮：接地 + 2 × 路面代码（w & 1 = 接地，w >> 1 = 路面下标）；轮序 左前、右前、左后、右后
 *   sus0..sus3  各轮悬挂压缩量（米，正 = 压缩）
 * 读法见 tools/test/replay.py。
 */
import { CONTROL_PRESETS } from '../core/controls';
import { specOf } from '../core/cars';
import type { CarState, DriverInput, SurfaceType, World } from '../core/types';
import { ARC, PILOT } from '../physics/CarSim';
import { LOOK, TUNABLES, type Settings } from './settings';
import type { ControlsView } from './Controls';

const HZ = 30;
const SURFACES: SurfaceType[] = ['asphalt', 'kerb', 'grass', 'gravel', 'runoff', 'pit', 'wall'];

/** Column name and scale. */
const COLS: [string, number][] = [
  ['t', 1000],
  ['sim', 1000],
  ['fps', 10],
  ['held', 1],
  ['drag', 1000],
  ['steer', 1000],
  ['want', 1000],
  ['ang', 1000],
  ['v', 100],
  ['gear', 1],
  ['rpm', 0.1],
  ['thr', 100],
  ['brk', 100],
  ['ab', 1],
  ['hb', 1],
  ['push', 100],
  ['chg', 100],
  ['lap', 1],
  ['s', 10],
  ['lat', 100],
  ['off', 1],
  ['hit', 10],
  ['w0', 1],
  ['w1', 1],
  ['w2', 1],
  ['w3', 1],
  ['sus0', 1000],
  ['sus1', 1000],
  ['sus2', 1000],
  ['sus3', 1000],
];

const wrapPi = (a: number): number => {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
};
const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

interface Finished {
  blob: Blob;
  name: string;
  json: string;
  rows: number;
}

export class Recorder {
  /** The last finished recording (also on window.__rec for tests). */
  last: Finished | null = null;
  private on = false;
  private cols: number[][] = [];
  private meta: Record<string, unknown> = {};
  private track: { length: number; step: number; curv: number[] } = { length: 0, step: 5, curv: [] };
  private t0 = 0;
  private lastRow = -1;
  private frames = 0;
  private frameTime = 0;
  private world: World | null = null;
  private button: HTMLElement | null = null;

  constructor() {
    (window as unknown as { __rec: Recorder }).__rec = this;
  }

  /** Is `#rec` in the address? Read at every start, so it can be switched on without a reload. */
  static wanted(): boolean {
    return /(^|[#,&;+\s-])rec(\b|$)/.test(window.location.hash);
  }

  start(world: World, settings: Settings): void {
    this.hide();
    this.on = Recorder.wanted();
    this.world = world;
    if (!this.on) return;
    this.cols = COLS.map(() => []);
    this.t0 = performance.now();
    this.lastRow = -1;
    this.frames = 0;
    this.frameTime = 0;
    const me = world.cars[world.playerCarId];
    const spec = specOf(me.specId);
    const thumb = CONTROL_PRESETS.thumb;
    const sp = world.track;
    const step = 5;
    const curv: number[] = [];
    for (let s = 0; s < sp.length; s += step) curv.push(Math.round(sp.sample(s).curvature * 1e4));
    this.track = { length: +sp.length.toFixed(1), step, curv };
    const scr = window.screen;
    const nav = navigator as Navigator & { deviceMemory?: number };
    this.meta = {
      game: 'thumb-gt',
      build: buildId(),
      recordedAt: new Date().toISOString(),
      hz: HZ,
      car: me.specId,
      carName: spec.name,
      track: world.trackDef.id,
      trackName: world.trackDef.name,
      laps: settings.laps,
      rivals: settings.rivals,
      level: settings.level,
      tuning: Object.fromEntries(TUNABLES.map((t) => [t.id, t.value])),
      timeScale: LOOK.timeScale,
      arc: { ...ARC },
      pilot: { ...PILOT },
      thumb: { ...thumb },
      fullAngle: fullAngle(me),
      sweetLo: ARC.sweetLo,
      sweetHi: ARC.sweetHi,
      surfaces: SURFACES,
      device: {
        ua: nav.userAgent,
        platform: nav.platform,
        dpr: window.devicePixelRatio || 1,
        screen: [scr?.width ?? 0, scr?.height ?? 0],
        viewport: [window.innerWidth, window.innerHeight],
        cores: nav.hardwareConcurrency ?? 0,
        memory: nav.deviceMemory ?? 0,
        touchPoints: nav.maxTouchPoints ?? 0,
        lang: nav.language,
      },
    };
  }

  /** Once per drawn frame, after the simulation steps. */
  frame(world: World, view: ControlsView, dt: number): void {
    if (!this.on || world !== this.world) return;
    this.frames++;
    this.frameTime += dt;
    const now = (performance.now() - this.t0) / 1000;
    if (this.lastRow >= 0 && now - this.lastRow < 1 / HZ - 0.003) return;
    this.lastRow = now;
    const car = world.cars[world.playerCarId];
    const e = car.engine;
    const full = fullAngle(car);
    const inp: DriverInput = car.input;
    const fps = this.frameTime > 0 ? this.frames / this.frameTime : 0;
    this.frames = 0;
    this.frameTime = 0;
    const w = car.wheels;
    const code = (i: number): number => (w[i].contact ? 1 : 0) + 2 * Math.max(0, SURFACES.indexOf(w[i].surface));
    const row = [
      now,
      world.time,
      fps,
      view.held ? 1 : 0,
      view.drag,
      inp.steer,
      wantAngle(inp.steer, full) / full,
      slide(car) / full,
      car.speedAbs,
      e.gear,
      e.rpm,
      e.throttle,
      e.brake,
      e.autoBrake ? 1 : 0,
      e.handbrake ? 1 : 0,
      e.exitBoost ?? 0,
      e.driftCharge ?? 0,
      car.track.lap,
      car.track.s,
      car.track.lateral,
      car.track.wheelsOff,
      car.collision.active ? car.collision.impulse / (specOf(car.specId).mass + 60) : 0,
      code(0),
      code(1),
      code(2),
      code(3),
      w[0].suspensionTravel,
      w[1].suspensionTravel,
      w[2].suspensionTravel,
      w[3].suspensionTravel,
    ];
    for (let i = 0; i < COLS.length; i++) {
      const v = Math.round((Number.isFinite(row[i]) ? row[i] : 0) * COLS[i][1]);
      this.cols[i].push(v);
    }
  }

  /** The race is over (or abandoned): pack the file and offer it. Safe to call more than once. */
  finish(reason: 'finish' | 'quit'): void {
    if (!this.on) return;
    this.on = false;
    const world = this.world;
    const n = this.cols[0]?.length ?? 0;
    if (n < HZ) return;
    if (world) {
      const entry = world.race.entryByCar[world.playerCarId];
      this.meta.result = entry ? { position: entry.position, of: world.race.entries.length, bestLap: entry.bestLap, lapTimes: entry.lapTimes, status: entry.status } : null;
    }
    this.meta.reason = reason;
    const data = this.cols.map((c) => {
      const d = new Array<number>(c.length);
      let prev = 0;
      for (let i = 0; i < c.length; i++) {
        d[i] = c[i] - prev;
        prev = c[i];
      }
      return d;
    });
    const doc = { format: 'thumbgt-rec', version: 1, meta: this.meta, track: this.track, cols: COLS.map((c) => c[0]), scale: COLS.map((c) => c[1]), data };
    const json = JSON.stringify(doc);
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 13);
    const base = `thumbgt-${String(this.meta.track)}-${String(this.meta.car)}-${stamp}.rec.json`;
    this.cols = [];
    void pack(json).then(({ blob, gz }) => {
      this.last = { blob, name: gz ? `${base}.gz` : base, json, rows: n };
      this.show();
    });
  }

  /* ───────────────────────── the export button ───────────────────────── */

  private show(): void {
    const last = this.last;
    if (!last || typeof document === 'undefined') return;
    this.hide();
    const box = document.createElement('div');
    box.style.cssText =
      'position:fixed;left:calc(env(safe-area-inset-left, 0px) + 10px);top:calc(env(safe-area-inset-top, 0px) + 10px);z-index:2147483000;display:flex;gap:6px;align-items:center;font:600 13px/1 system-ui,sans-serif;';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = `导出录制 · ${Math.max(1, Math.round(last.blob.size / 1024))} KB`;
    btn.style.cssText = 'padding:9px 12px;border-radius:16px;border:2px solid #111;background:#ffe14d;color:#111;box-shadow:2px 2px 0 #111;font:inherit;';
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '×';
    close.setAttribute('aria-label', '关闭');
    close.style.cssText = 'width:30px;height:30px;border-radius:15px;border:2px solid #111;background:#fff;color:#111;font:700 16px/1 system-ui;';
    for (const b of [btn, close]) for (const ev of ['pointerdown', 'touchstart']) b.addEventListener(ev, (e) => e.stopPropagation(), { passive: true });
    btn.addEventListener('click', () => this.export(btn));
    close.addEventListener('click', () => this.hide());
    box.append(btn, close);
    document.body.appendChild(box);
    this.button = box;
  }

  private hide(): void {
    this.button?.remove();
    this.button = null;
  }

  /** Share the file (inside the tap, so the browser allows it); download it where sharing files is not possible. */
  private export(btn: HTMLButtonElement): void {
    const last = this.last;
    if (!last) return;
    const type = last.name.endsWith('.gz') ? 'application/gzip' : 'application/json';
    let file: File | null = null;
    try {
      file = new File([last.blob], last.name, { type });
    } catch {
      file = null;
    }
    const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
    if (file && nav.share && nav.canShare?.({ files: [file] })) {
      nav
        .share({ files: [file], title: '拇指 GT 录制', text: last.name })
        .then(() => {
          btn.textContent = '已分享 ✓';
        })
        .catch((err: unknown) => {
          if ((err as { name?: string })?.name !== 'AbortError') this.download(btn);
        });
      return;
    }
    this.download(btn);
  }

  private download(btn: HTMLButtonElement): void {
    const last = this.last;
    if (!last) return;
    try {
      const url = URL.createObjectURL(last.blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = last.name;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
      btn.textContent = '已下载 ✓';
    } catch {
      btn.textContent = '导出失败';
    }
  }
}

/* ───────────────────────── helpers ───────────────────────── */

/** gzip when the browser can (CompressionStream), plain JSON otherwise. */
const pack = async (json: string): Promise<{ blob: Blob; gz: boolean }> => {
  const CS = (globalThis as { CompressionStream?: new (f: string) => GenericTransformStream }).CompressionStream;
  if (CS) {
    try {
      const stream = new Blob([json]).stream().pipeThrough(new CS('gzip') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
      const blob = await new Response(stream).blob();
      return { blob: new Blob([blob], { type: 'application/gzip' }), gz: true };
    } catch {
      /* fall back */
    }
  }
  return { blob: new Blob([json], { type: 'application/json' }), gz: false };
};

/** The bundle's own file name carries the build hash. */
const buildId = (): string => {
  try {
    const u = new URL(import.meta.url);
    return u.pathname.split('/').pop() ?? '';
  } catch {
    return '';
  }
};

/** Full slide angle of this car (rad), as the feel model computes it. */
const fullAngle = (car: CarState): number => Math.max(ARC.steerAngle + 0.05, (CONTROL_PRESETS.thumb.driftMax ?? 0.7) * (specOf(car.specId).slide ?? 1));

/** The angle the thumb asks for (rad, signed), on the feel model's input curve, before the tail's swing limit. */
const wantAngle = (steer: number, full: number): number => {
  const ax = Math.min(1, Math.abs(steer));
  const k = clamp(ARC.steerAngle / (full * Math.max(PILOT.gripZone, 0.1)), 0.05, 0.9);
  return Math.sign(steer) * full * (k * ax + (1 - k) * ax * ax * ax);
};

/** Slide angle (rad, signed): nose against the direction of travel. */
const slide = (car: CarState): number => {
  if (car.speedAbs < 3) return 0;
  const q = car.quaternion;
  const yaw = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x));
  return wrapPi(yaw - Math.atan2(car.velocity.x, car.velocity.z));
};
