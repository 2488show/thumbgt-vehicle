/**
 * 领航员语音（报告 8）：把 Pacenotes.ts 生成的路书念出来。
 *
 * 拼接方案：按「词片段」录音（cd_zuo = 左、cd_n3 = 三、cd_jie = 接 ……，见 FRAGMENTS），一句话 = 若干片段按顺序
 * 接着放，片段之间留 GAP 秒。片段素材放在 public/assets/audio/（文件名 cd_<id>.mp3，可带 _1 _2 变体）。
 *
 * 占位：一句话里有任何一个片段没有素材，就整句改用浏览器语音合成（speechSynthesis，中文语音）；浏览器没有中文语音
 * 就不出声，只靠 HUD 上已有的路书文字。
 *
 * 时机：车到路书点的距离 ≤ max(MIN_REACH, 车速 × 提前秒数) 时念（默认提前 2.6 秒）；45 米内紧跟的下一条用「接」连成一句；
 * 这一条之后到下一条还有 70 米以上，句尾加距离（八十、一百、两百……就近取整，超过 600 米说「长直道」）。
 * 注意：片段 id 不能是纯数字（文件名末尾的 _数字 表示变体），所以「三」是 n3。
 * 同一时间只念一句：前一句没念完，新句子排队（最多 2 句，再多丢最早的）；轮到它时如果离路书点不到 0.7 秒（或已经开过），丢掉。
 */
import type { Pacenote } from '../../race/Pacenotes';
import type { TrackSpline } from '../../core/track/TrackSpline';
import type { AudioBank } from './assets';

/** 全部词片段：id → 念法。`reserved` 的路书生成器目前不产生，先录好留着。 */
export const FRAGMENTS: { id: string; text: string; reserved?: boolean }[] = [
  { id: 'zuo', text: '左' },
  { id: 'you', text: '右' },
  { id: 'n1', text: '一' },
  { id: 'n2', text: '二' },
  { id: 'n3', text: '三' },
  { id: 'n4', text: '四' },
  { id: 'n5', text: '五' },
  { id: 'n6', text: '六' },
  { id: 'fajia', text: '发卡' },
  { id: 'chang', text: '长' },
  { id: 'jie', text: '接' },
  { id: 'xiaoxin', text: '小心' },
  { id: 'tiaotai', text: '跳台' },
  { id: 'poding', text: '坡顶' },
  { id: 'nengfei', text: '能飞' },
  { id: 'lianxu', text: '连续起伏' },
  { id: 'ge2', text: '两个' },
  { id: 'ge3', text: '三个' },
  { id: 'ge4', text: '四个' },
  { id: 'ge5', text: '五个' },
  { id: 'cuoban', text: '搓板' },
  { id: 'jiasudai', text: '加速带' },
  { id: 'shashi', text: '砂石' },
  { id: 'nidi', text: '泥地' },
  { id: 'xuedi', text: '雪地' },
  { id: 'bingmian', text: '冰面' },
  { id: 'huibaiyou', text: '回柏油' },
  { id: 'zuobanbian', text: '左半边' },
  { id: 'youbanbian', text: '右半边' },
  { id: 'd50', text: '五十', reserved: true },
  { id: 'd80', text: '八十' },
  { id: 'd100', text: '一百' },
  { id: 'd150', text: '一百五' },
  { id: 'd200', text: '两百' },
  { id: 'd250', text: '两百五' },
  { id: 'd300', text: '三百' },
  { id: 'd400', text: '四百' },
  { id: 'd500', text: '五百' },
  { id: 'changzhi', text: '长直道' },
  { id: 'buyaoqie', text: '不要切', reserved: true },
  { id: 'shoujin', text: '收紧', reserved: true },
  { id: 'fangkai', text: '放开', reserved: true },
  { id: 'zhongdian', text: '终点', reserved: true },
];
const TEXT = new Map(FRAGMENTS.map((f) => [f.id, f.text]));
export const fragmentText = (id: string): string => TEXT.get(id) ?? '';

/** 每个时间可调的数（调参面板写这里）。 */
export const CODRIVER = { lead: 2.6, volume: 1 };
const MIN_REACH = 45;
const CHAIN = 45;
const GAP = 0.06;
const STALE = 0.7;
const QUEUE = 2;

const SURF: Record<string, string> = { 砂石: 'shashi', 泥: 'nidi', 雪地: 'xuedi', 冰: 'bingmian', 柏油: 'huibaiyou' };
const DIST: [number, string][] = [
  [500, 'd500'],
  [400, 'd400'],
  [300, 'd300'],
  [250, 'd250'],
  [200, 'd200'],
  [150, 'd150'],
  [100, 'd100'],
  [80, 'd80'],
];

/** 一条路书 → 片段 id 列表。 */
export const tokensOf = (n: Pacenote): string[] => {
  const t: string[] = n.warn ? ['xiaoxin'] : [];
  switch (n.kind) {
    case 'corner':
      t.push(n.dir > 0 ? 'zuo' : 'you');
      if (n.grade === 0) t.push('fajia');
      else t.push(`n${Math.min(6, Math.max(1, n.grade))}`);
      if (/长$/.test(n.text)) t.push('chang');
      break;
    case 'crest': {
      const m = /×(\d+)/.exec(n.text);
      if (m) t.push('lianxu', `ge${Math.min(5, Math.max(2, +m[1]))}`);
      else t.push('poding');
      if (n.vFly !== undefined) t.push('nengfei');
      break;
    }
    case 'jump':
      t.push('tiaotai');
      break;
    case 'rough':
      t.push('cuoban');
      break;
    case 'boost':
      t.push('jiasudai');
      break;
    case 'surface': {
      let s = n.text;
      if (s.startsWith('左半边')) t.push('zuobanbian'), (s = s.slice(3));
      else if (s.startsWith('右半边')) t.push('youbanbian'), (s = s.slice(3));
      if (s === '回柏油') s = '柏油';
      const id = SURF[s];
      if (id) t.push(id);
      break;
    }
  }
  return t;
};

/** 距离 → 片段（不到 70 米不报）。 */
export const distanceToken = (d: number): string | null => {
  if (d > 600) return 'changzhi';
  if (d < 70) return null;
  // 就近取整（75 米报「八十」，不报成更小的数）。
  for (const [m, id] of DIST) if (d >= m * 0.9) return id;
  return 'd80';
};

export interface Call {
  /** 第一条路书在赛道上的位置。 */
  s: number;
  tokens: string[];
  text: string;
}

/** 纯逻辑：什么时候念哪一句（不碰声音，离线检查直接用）。 */
export class CodriverPlanner {
  private next = -1;
  constructor(
    private notes: Pacenote[],
    private track: Pick<TrackSpline, 'distanceForward' | 'length'>,
  ) {}

  /** 车在 s、速度 v（m/s）：返回这一帧该加入队列的句子（通常 0 或 1 句）。 */
  update(s: number, v: number, lead = CODRIVER.lead): Call[] {
    const N = this.notes.length;
    const out: Call[] = [];
    if (!N) return out;
    const tr = this.track;
    const ahead = (i: number): number => tr.distanceForward(s, this.notes[i].s);
    if (this.next < 0) {
      // 起步：从车前方最近的一条开始。
      let best = Infinity;
      for (let i = 0; i < N; i++) {
        const d = ahead(i);
        if (d >= 0 && d < best) (best = d), (this.next = i);
      }
      if (this.next < 0) return out;
    }
    const reach = Math.max(MIN_REACH, v * lead);
    for (let guard = 0; guard < N; guard++) {
      const d = ahead(this.next);
      // 开过去了（distanceForward 变成将近一整圈）：跳过不念。
      if (d > tr.length * 0.5) {
        this.next = (this.next + 1) % N;
        continue;
      }
      if (d > reach) break;
      const first = this.notes[this.next];
      const tokens = tokensOf(first);
      let last = first;
      let k = (this.next + 1) % N;
      // 45 米内紧跟的（最多再接两条）：「接」。
      for (let c = 0; c < 2 && k !== this.next && tr.distanceForward(last.s, this.notes[k].s) <= CHAIN; c++) {
        tokens.push('jie', ...tokensOf(this.notes[k]));
        last = this.notes[k];
        k = (k + 1) % N;
      }
      if (k !== this.next) {
        const dt = distanceToken(tr.distanceForward(last.s, this.notes[k].s));
        if (dt) tokens.push(dt);
      }
      out.push({ s: first.s, tokens, text: tokens.map(fragmentText).join(' ') });
      const wrapped = k <= this.next;
      this.next = k;
      if (wrapped && N > 0) break;
    }
    return out;
  }

  /** 句子还值不值得念：离它的路书点不到 STALE 秒或已经开过就丢。 */
  fresh(c: Call, s: number, v: number): boolean {
    const d = this.track.distanceForward(s, c.s);
    return d <= this.track.length * 0.5 && d >= v * STALE;
  }
}

/** 一个片段播完的事件（离线检查读它算时机）。 */
export interface CodriverLog {
  t: number;
  text: string;
  mode: 'sample' | 'speech' | 'text';
  s: number;
}

/**
 * 播放：车内收音 —— 对讲机带通（300 Hz – 3.4 kHz，2 kHz 略提）+ 一点车内短混响。素材是干声，效果在这里加。
 */
export class CodriverVoice {
  private planner: CodriverPlanner | null = null;
  private queue: Call[] = [];
  private busyUntil = 0;
  private input: GainNode;
  private outGain: GainNode;
  private speaking = false;
  private speechTimer = 0;
  private voice: SpeechSynthesisVoice | null | undefined = undefined;
  private sources = new Set<AudioBufferSourceNode>();
  log: CodriverLog[] | null = null;
  /** 过时丢掉的句子数（离线检查看）。 */
  dropped = 0;
  /** 没有素材、浏览器语音合成也不可用：只显示文字（HUD 已经在显示）。 */
  textOnly = false;

  constructor(
    private ctx: BaseAudioContext,
    private bank: AudioBank,
    dest: AudioNode,
    private speechOk = typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined',
  ) {
    this.input = ctx.createGain();
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 300;
    hp.Q.value = 0.7;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 3400;
    lp.Q.value = 0.9;
    const pk = ctx.createBiquadFilter();
    pk.type = 'peaking';
    pk.frequency.value = 2000;
    pk.Q.value = 1;
    pk.gain.value = 4;
    // 轻微削波：对讲机的「颗粒感」。
    const sh = ctx.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < curve.length; i++) {
      const x = (i / (curve.length - 1)) * 2 - 1;
      curve[i] = Math.tanh(1.6 * x) / Math.tanh(1.6);
    }
    sh.curve = curve;
    this.outGain = ctx.createGain();
    this.outGain.gain.value = CODRIVER.volume;
    this.input.connect(hp).connect(lp).connect(pk).connect(sh);
    sh.connect(this.outGain);
    // 车内混响：0.25 秒的短脉冲响应（指数衰减的噪声，偏暗），湿声 18%。
    try {
      const conv = ctx.createConvolver();
      const sr = ctx.sampleRate;
      const ir = ctx.createBuffer(2, Math.floor(sr * 0.25), sr);
      for (let c = 0; c < 2; c++) {
        const d = ir.getChannelData(c);
        let lpv = 0;
        for (let i = 0; i < d.length; i++) {
          lpv += 0.35 * ((Math.random() * 2 - 1) - lpv);
          d[i] = lpv * Math.exp(-i / (sr * 0.05));
        }
      }
      conv.buffer = ir;
      const wet = ctx.createGain();
      wet.gain.value = 0.18;
      sh.connect(conv).connect(wet).connect(this.outGain);
    } catch {
      /* 没有卷积也行 */
    }
    this.outGain.connect(dest);
  }

  setNotes(notes: Pacenote[], track: Pick<TrackSpline, 'distanceForward' | 'length'>): void {
    this.planner = new CodriverPlanner(notes, track);
    this.reset();
  }

  reset(): void {
    this.queue = [];
    this.busyUntil = 0;
    for (const s of this.sources) {
      try {
        s.stop();
      } catch {
        /* */
      }
    }
    this.sources.clear();
    if (this.speaking && this.speechOk) window.speechSynthesis.cancel();
    this.speaking = false;
  }

  /** 每帧：`live` 是否在比赛中（倒计时、完赛后不念）。 */
  update(s: number, v: number, live: boolean, dt: number): void {
    const p = this.planner;
    if (!p) return;
    this.outGain.gain.setTargetAtTime(CODRIVER.volume, this.ctx.currentTime, 0.05);
    if (!live) return;
    for (const c of p.update(s, v)) {
      this.queue.push(c);
      if (this.queue.length > QUEUE) this.queue.shift(), this.dropped++;
    }
    if (this.speaking) {
      this.speechTimer -= dt;
      if (this.speechTimer <= 0) this.speaking = false;
    }
    if (this.speaking || this.ctx.currentTime < this.busyUntil) return;
    while (this.queue.length) {
      const c = this.queue.shift() as Call;
      if (!p.fresh(c, s, v)) {
        this.dropped++;
        continue;
      }
      this.say(c);
      break;
    }
  }

  private say(c: Call): void {
    const t0 = this.ctx.currentTime;
    if (CODRIVER.volume <= 0.001) return;
    if (c.tokens.every((id) => this.bank.has('cd_' + id))) {
      let t = t0 + 0.01;
      for (const id of c.tokens) {
        const buf = this.bank.pick('cd_' + id) as AudioBuffer;
        const src = this.ctx.createBufferSource();
        src.buffer = buf;
        src.connect(this.input);
        src.start(t);
        this.sources.add(src);
        src.onended = () => this.sources.delete(src);
        t += buf.duration + GAP;
      }
      this.busyUntil = t;
      this.log?.push({ t: t0, text: c.text, mode: 'sample', s: c.s });
      return;
    }
    if (this.speechOk && !this.textOnly) {
      const v = this.zhVoice();
      if (v !== null) {
        try {
          const u = new SpeechSynthesisUtterance(c.text.replace(/ /g, '，'));
          u.lang = 'zh-CN';
          if (v) u.voice = v;
          u.rate = 1.35;
          u.volume = Math.min(1, CODRIVER.volume);
          u.onend = () => (this.speaking = false);
          u.onerror = () => (this.speaking = false);
          window.speechSynthesis.speak(u);
          this.speaking = true;
          // 保险：onend 不来（部分安卓）时按字数估计结束时间。
          this.speechTimer = 0.4 + 0.2 * c.text.replace(/ /g, '').length;
          this.log?.push({ t: t0, text: c.text, mode: 'speech', s: c.s });
          return;
        } catch {
          this.speechOk = false;
        }
      }
    }
    this.log?.push({ t: t0, text: c.text, mode: 'text', s: c.s });
  }

  /** 中文语音：找到返回它；列表为空（有的浏览器异步加载）返回 undefined，交给 lang 选；有列表但没有中文返回 null。 */
  private zhVoice(): SpeechSynthesisVoice | null | undefined {
    if (this.voice) return this.voice;
    const list = window.speechSynthesis.getVoices();
    if (!list.length) return undefined;
    this.voice = list.find((x) => /^zh[-_]CN/i.test(x.lang)) ?? list.find((x) => /^(zh|cmn)/i.test(x.lang)) ?? null;
    return this.voice;
  }
}
