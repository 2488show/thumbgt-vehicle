/**
 * 音频素材加载层（报告 8）。
 *
 * - 素材放在 public/assets/audio/，同目录一个 manifest.json 列出全部文件：`{ "files": ["land_heavy_1.mp3", ...] }`。
 *   文件名去掉扩展名和末尾的 `_数字` 就是素材名（同名多个文件 = 变体，播放时随机挑，不连着重复同一个）。
 *   没有 manifest、某个文件下载 / 解码失败：那一项当作没有，Sound.ts 退回现有的合成声。永远不报错、不静音。
 * - 格式统一用 mp3（44.1 kHz）：iOS Safari、安卓、桌面浏览器的 decodeAudioData 都能解，最稳。
 *   mp3 编码器会在头尾补几十毫秒静音，循环素材播放时两头各裁掉 LOOP_TRIM 秒（交付的循环素材要预留交叉淡化尾巴）。
 *   测试时也接受 wav / m4a / ogg（manifest 里写什么就加载什么）。
 * - 每个素材名在 AUDIO_DEFS 里有一项：音量、随机音量 / 音高范围、是否循环。没有登记的素材名也能播（用默认值）。
 */
import { MINI } from '../../platform';

export interface AudioDef {
  /** 基准音量（线性）。 */
  gain: number;
  /** 每次播放音量在 gain×(1±gainJit) 之间随机。 */
  gainJit: number;
  /** 每次播放音高在 1±pitchJit 之间随机（playbackRate）。 */
  pitchJit: number;
  loop: boolean;
}

const one = (gain = 1, gainJit = 0.1, pitchJit = 0.05): AudioDef => ({ gain, gainJit, pitchJit, loop: false });
const loop = (gain = 1): AudioDef => ({ gain, gainJit: 0, pitchJit: 0, loop: true });

/** 全部素材名（和 docs/任务-音效生成-给agy.md 的清单一一对应）。 */
export const AUDIO_DEFS: Record<string, AudioDef> = {
  // 落地 / 底盘
  land_light: one(0.8),
  land_medium: one(0.9),
  land_heavy: one(1),
  land_perfect: one(0.5, 0.05, 0),
  susp_bottom: one(0.8, 0.15, 0.06),
  skidplate_hit: one(0.8),
  stone_hit: one(0.5, 0.4, 0.15),
  // 换挡
  shift_up: one(0.8, 0.1, 0.04),
  shift_down: one(0.9, 0.1, 0.04),
  // 碰撞
  wall_scrape: one(0.8, 0.15, 0.08),
  wall_hit: one(1),
  car_hit: one(0.9),
  // 路面循环（滚动 / 打滑），以及碎石打底盘
  roll_asphalt: loop(0.6),
  roll_dirt: loop(0.7),
  roll_snow: loop(0.7),
  roll_ice: loop(0.5),
  skid_asphalt: loop(0.8),
  skid_dirt: loop(0.8),
  skid_snow: loop(0.7),
  skid_ice: loop(0.6),
  gravel_underbody: loop(0.5),
  // 加速放能、腾空风
  boost_thump: one(1, 0.08, 0.03),
  boost_rush: loop(0.7),
  air_wind: loop(0.6),
  // 倒计时、终点
  count_beep: one(0.8, 0, 0),
  count_go: one(0.9, 0, 0),
  finish: one(0.9, 0, 0),
};

const DEFAULT_DEF = one();
export const defOf = (id: string): AudioDef => AUDIO_DEFS[id] ?? DEFAULT_DEF;

/** mp3 循环素材两头裁掉的秒数（盖住编码器补的静音）。 */
export const LOOP_TRIM = 0.03;

const BASE = './assets/audio/';
const STEM = /^(.+?)(?:_(\d+))?\.(mp3|m4a|ogg|opus|wav)$/i;

/** 文件名 → 素材名（`land_heavy_2.mp3` → `land_heavy`；领航员片段 `cd_左.mp3` → `cd_左`）。 */
export const stemOf = (file: string): string | null => {
  const m = STEM.exec(file.split('/').pop() ?? '');
  return m ? m[1] : null;
};

/** 小工具版：插一个经典脚本，读它挂在 window 上的 { 文件名: base64 }。 */
const loadPacked = (src: string): Promise<Record<string, string> | null> =>
  new Promise((done) => {
    const w = window as unknown as { __THUMBGT_AUDIO__?: Record<string, string> };
    if (w.__THUMBGT_AUDIO__) return done(w.__THUMBGT_AUDIO__);
    const el = document.createElement('script');
    el.src = src;
    el.onload = () => done(w.__THUMBGT_AUDIO__ ?? null);
    el.onerror = () => done(null);
    document.head.appendChild(el);
  });

const fromBase64 = (b64: string): ArrayBuffer => {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
};

export class AudioBank {
  private bufs = new Map<string, AudioBuffer[]>();
  private last = new Map<string, number>();
  private loading: Promise<void> | null = null;
  /** 加载完成后调用（Sound 借此把循环层接上）。 */
  onReady: (() => void) | null = null;

  constructor(private base = BASE) {}

  get size(): number {
    return this.bufs.size;
  }

  has(id: string): boolean {
    return (this.bufs.get(id)?.length ?? 0) > 0;
  }

  /** 把已解码好的缓冲区直接放进来（离线检查用）。 */
  put(id: string, buf: AudioBuffer): void {
    const a = this.bufs.get(id) ?? [];
    a.push(buf);
    this.bufs.set(id, a);
  }

  /** 读 manifest 并解码全部文件。重复调用只加载一次；任何失败都吞掉。 */
  load(ctx: BaseAudioContext): Promise<void> {
    if (this.loading) return this.loading;
    this.loading = (async () => {
      let files: string[] = [];
      // 小工具版：容器不许 fetch，素材在构建时转成 base64 写进 assets/audio-data.js（按需插一个 <script> 读进来）。
      let packed: Record<string, string> | null = null;
      if (MINI) {
        packed = await loadPacked(this.base + 'audio-data.js');
        if (!packed) return;
        files = Object.keys(packed).sort();
      } else {
        try {
          const r = await fetch(this.base + 'manifest.json', { cache: 'no-cache' });
          if (!r.ok) return;
          const j = (await r.json()) as { files?: unknown };
          if (Array.isArray(j.files)) files = j.files.filter((f): f is string => typeof f === 'string');
        } catch {
          return;
        }
      }
      // [报告 9] 按优先级分两批下载（第一批全部到齐才发第二批）：先领航员、倒计时和全部循环层（开局就要），再其余的一次性音效。
      // 第一批到齐就通知 Sound 接上循环层；没到的一次性音效这期间照旧用合成声兜底（和没有素材时一样）。
      const first = (f: string): boolean => {
        const id = stemOf(f) ?? '';
        return id.startsWith('cd_') || id.startsWith('count_') || defOf(id).loop;
      };
      const one = async (f: string): Promise<void> => {
        const id = stemOf(f);
        if (!id) return;
        try {
          let data: ArrayBuffer;
          if (MINI) {
            const b64 = packed ? packed[f] : '';
            if (!b64) return;
            data = fromBase64(b64);
          } else {
            const r = await fetch(this.base + encodeURI(f));
            if (!r.ok) return;
            data = await r.arrayBuffer();
          }
          // Safari 旧版只有回调式 decodeAudioData。
          const buf = await new Promise<AudioBuffer>((ok, bad) => {
            const p = ctx.decodeAudioData(data, ok, bad);
            if (p && typeof p.then === 'function') p.then(ok, bad);
          });
          this.put(id, buf);
        } catch {
          /* 这一个当作没有 */
        }
      };
      await Promise.all(files.filter(first).map(one));
      if (this.bufs.size) this.onReady?.();
      await Promise.all(files.filter((f) => !first(f)).map(one));
      // 变体按文件名排好，随机挑选与加载顺序无关。
      if (this.bufs.size) this.onReady?.();
    })();
    return this.loading;
  }

  /** 随机挑一个变体（有两个以上时不连着重复上一次）。 */
  pick(id: string): AudioBuffer | null {
    const a = this.bufs.get(id);
    if (!a || !a.length) return null;
    let i = Math.floor(Math.random() * a.length);
    if (a.length > 1 && i === this.last.get(id)) i = (i + 1 + Math.floor(Math.random() * (a.length - 1))) % a.length;
    this.last.set(id, i);
    return a[i];
  }

  /**
   * 播一次：`level` 是事件强度给的音量系数（0..1+），`rate` 是额外音高系数（按速度 / 冲击缩放），`at` 延后秒数。
   * 返回音源（调用方可以登记到可停止集合），没有素材返回 null —— 调用方据此退回合成声。
   */
  play(ctx: BaseAudioContext, id: string, dest: AudioNode, level = 1, rate = 1, at = 0): AudioBufferSourceNode | null {
    const buf = this.pick(id);
    if (!buf) return null;
    const d = defOf(id);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = Math.max(0.25, rate * (1 + d.pitchJit * (Math.random() * 2 - 1)));
    const g = ctx.createGain();
    g.gain.value = Math.max(0, d.gain * level * (1 + d.gainJit * (Math.random() * 2 - 1)));
    src.connect(g);
    g.connect(dest);
    src.start(ctx.currentTime + Math.max(0, at));
    src.onended = () => g.disconnect();
    return src;
  }
}

/**
 * 一组循环层（例如四种路面的滚动声）：每层一个循环音源 + 增益，set() 给每层目标音量，按时间常数交叉淡入淡出。
 * 只为 bank 里真有的素材建层；音高跟随一个公共系数（车速）。
 */
export class LoopSet {
  private layers = new Map<string, { src: AudioBufferSourceNode; g: GainNode }>();

  constructor(ctx: BaseAudioContext, bank: AudioBank, ids: string[], dest: AudioNode, keep: (n: AudioScheduledSourceNode, g: AudioNode) => void) {
    for (const id of ids) {
      const buf = bank.pick(id);
      if (!buf) continue;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      if (buf.duration > LOOP_TRIM * 4) {
        src.loopStart = LOOP_TRIM;
        src.loopEnd = buf.duration - LOOP_TRIM;
      }
      const g = ctx.createGain();
      g.gain.value = 0;
      src.connect(g);
      g.connect(dest);
      // 从随机位置开始，几层不会同相。
      src.start(ctx.currentTime, LOOP_TRIM + Math.random() * Math.max(0, buf.duration - 4 * LOOP_TRIM));
      keep(src, g);
      this.layers.set(id, { src, g });
    }
  }

  has(id: string): boolean {
    return this.layers.has(id);
  }

  /** 目标音量（0..1，乘上素材登记的 gain），tc 为交叉淡化时间常数（秒）。 */
  set(id: string, level: number, t: number, tc = 0.08, rate?: number): void {
    const l = this.layers.get(id);
    if (!l) return;
    l.g.gain.setTargetAtTime(Math.max(0, level) * defOf(id).gain, t, tc);
    if (rate !== undefined) l.src.playbackRate.setTargetAtTime(Math.max(0.3, rate), t, 0.1);
  }
}
