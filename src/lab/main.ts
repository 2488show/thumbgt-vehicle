/**
 * 实验台页面：1920×1080。
 * URL 参数：
 *   exp=E2 或 exp=E2,E3（默认全部非占位实验，前后加封面和总结）
 *   pending=1  把占位实验也算进“全部”
 *   auto=1     自动播放（30 帧/秒的真实时间，只用来看；录制不用）
 *   t=帧号     起始帧
 * 录制接口（画面时间完全由步进决定，不依赖真实时钟）：
 *   window.__lab.ready / whenReady   计算完成
 *   window.__lab.total               总帧数（30 fps）
 *   window.__lab.step(n)             前进 n 帧并重画
 *   window.__lab.seek(f)             跳到第 f 帧
 *   window.__lab.done                已经到最后一帧
 *   window.__lab.dataURL(q)          当前画面 JPEG（base64 data URL）
 *   window.__lab.segments            每个片段的起止帧
 */
import { EXPERIMENTS } from './experiments';
import { runExperiment } from './sim';
import { FPS, H, W, drawCover, drawResultCard, drawRun, drawSummary, drawTitleCard, prepare, type Prepared } from './render';

const params = new URLSearchParams(location.search);
const canvas = document.getElementById('c') as HTMLCanvasElement;
const ctx = canvas.getContext('2d')!;
const msg = document.getElementById('msg')!;

interface Seg { kind: 'cover' | 'title' | 'run' | 'hold' | 'result' | 'summary'; start: number; len: number; idx: number }
const TITLE_F = 4 * FPS;
const HOLD_F = Math.round(1.5 * FPS);
const RESULT_F = 7 * FPS;
const COVER_F = 3 * FPS;
const SUMMARY_F = 8 * FPS;

interface Api {
  ready: boolean;
  whenReady: Promise<void>;
  total: number;
  frame: number;
  done: boolean;
  segments: { kind: string; id: string; start: number; len: number }[];
  step: (n: number) => void;
  seek: (f: number) => void;
  dataURL: (q?: number) => string;
}

const fit = (): void => {
  const s = Math.min(innerWidth / W, innerHeight / H);
  (document.getElementById('stage') as HTMLElement).style.transform = `translate(-50%,-50%) scale(${s})`;
};
addEventListener('resize', fit);
fit();

const main = async (): Promise<void> => {
  const want = (params.get('exp') ?? 'all').split(',');
  const exps = want[0] === 'all' ? EXPERIMENTS.filter((e) => !e.pending || params.get('pending') === '1') : EXPERIMENTS.filter((e) => want.includes(e.id));
  const preps: Prepared[] = [];
  for (const e of exps) {
    msg.textContent = `计算 ${e.id} ……`;
    preps.push(prepare(await runExperiment(e)));
  }
  const segs: Seg[] = [];
  let f = 0;
  const push = (kind: Seg['kind'], len: number, idx: number): void => {
    segs.push({ kind, start: f, len, idx });
    f += len;
  };
  const multi = exps.length > 1;
  if (multi) push('cover', COVER_F, -1);
  preps.forEach((p, i) => {
    push('title', TITLE_F, i);
    push('run', p.runFrames, i);
    push('hold', HOLD_F, i);
    push('result', RESULT_F, i);
  });
  if (multi) push('summary', SUMMARY_F, -1);
  const total = f;

  const render = (fr: number): void => {
    const s = segs.find((x) => fr >= x.start && fr < x.start + x.len) ?? segs[segs.length - 1];
    const k = fr - s.start;
    const p = preps[Math.max(0, s.idx)];
    if (s.kind === 'cover') drawCover(ctx, exps);
    else if (s.kind === 'summary') drawSummary(ctx, preps);
    else if (s.kind === 'title') drawTitleCard(ctx, p, s.idx, preps.length);
    else if (s.kind === 'result') drawResultCard(ctx, p, s.idx, preps.length);
    else {
      const step = s.kind === 'hold' ? p.res.a.steps : Math.min(p.res.a.steps, Math.round(k * p.stepsPerFrame));
      drawRun(ctx, p, s.idx, preps.length, step);
    }
  };

  let resolve!: () => void;
  const whenReady = new Promise<void>((r) => (resolve = r));
  const api: Api = {
    ready: false,
    whenReady,
    total,
    frame: Math.max(0, Math.min(total - 1, Number(params.get('t') ?? 0))),
    get done(): boolean {
      return this.frame >= total - 1;
    },
    segments: segs.map((s) => ({ kind: s.kind, id: s.idx >= 0 ? exps[s.idx].id : '', start: s.start, len: s.len })),
    step(n: number): void {
      this.frame = Math.min(total - 1, this.frame + n);
      render(this.frame);
    },
    seek(fr: number): void {
      this.frame = Math.max(0, Math.min(total - 1, fr));
      render(this.frame);
    },
    dataURL: (q = 0.92) => canvas.toDataURL('image/jpeg', q),
  };
  (window as unknown as { __lab: Api }).__lab = api;
  render(api.frame);
  api.ready = true;
  resolve();
  msg.style.display = 'none';

  if (params.get('auto') === '1') {
    let last = performance.now();
    let acc = 0;
    const tick = (now: number): void => {
      acc += now - last;
      last = now;
      const n = Math.floor((acc * FPS) / 1000);
      if (n > 0) {
        acc -= (n * 1000) / FPS;
        api.step(n);
      }
      if (!api.done) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
};
void main();
