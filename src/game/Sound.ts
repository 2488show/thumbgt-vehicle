/**
 * All sound is synthesised; there are no samples.
 *
 * An engine is a source and a filter, like a voice. The source is one oscillator running at the engine-cycle
 * frequency (rpm / 120 for a four-stroke) with a spectrum written from the engine's layout: an even-firing four puts
 * its energy on every 4th harmonic, a boxer with unequal headers leaks into the 2nd, a V6 into the 3rd, a twin-rotor
 * is bright and buzzy all the way up. The filter is the exhaust: fixed resonances that do not move with the revs,
 * which is why an engine "opens up" as its harmonics sweep through them. Load crossfades a hard on-throttle spectrum
 * with a softer overrun one. On top: induction roar (noise breathing in time with the firing), turbo whistle and
 * blow-off, limiter cut, shift thump, overrun pops, tyre howl and screech, wind that goes hollow in a slipstream.
 */
import { specOf, type CarSpec, type EngineSpec } from '../core/cars';
import type { CarState, World } from '../core/types';

const H = 384;
/** Level of the player's own engine before the master bus (the offline check puts full load near −15 dB RMS). */
const PLAYER_GAIN = 0.11;

const hash = (n: number): number => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};

/** Harmonic amplitudes of one engine cycle for a given engine, on or off load. */
const spectrum = (e: EngineSpec, load: boolean): { real: Float32Array; imag: Float32Array } => {
  const real = new Float32Array(H + 1);
  const imag = new Float32Array(H + 1);
  const cyl = e.cylinders;
  const s = e.sound;
  // How fast the firing harmonics fall away: raspy engines keep their top end.
  const p = (load ? 0.95 : 1.3) - 0.45 * s.rasp;
  for (let h = 1; h <= H; h++) {
    let a = 0;
    if (h % cyl === 0) a = 1 / Math.pow(h / cyl, p);
    else {
      // Everything between the firing harmonics is unevenness: header lengths, bank-to-bank differences, lumpy idle.
      const order = h / cyl;
      let u = 0.035 + 0.05 * s.rumble;
      if (e.config === 'F4' && h % 2 === 0) u = 0.5 * s.rumble + 0.12;
      else if (e.config === 'F4') u = 0.2 * s.rumble + 0.04;
      else if (e.config === 'V6' && h % 3 === 0) u = 0.34;
      else if (e.config === 'V8' && h % 4 === 0) u = 0.5;
      else if (e.config === 'R2' && h % 2 === 0) u = 0.22 + 0.2 * s.rumble;
      else if (e.config === 'I4' && h % 2 === 0) u = 0.1 + 0.1 * s.rumble;
      a = (u * (load ? 0.8 : 1.25)) / Math.pow(Math.max(0.5, order), p + 0.25);
    }
    // Combustion is a pulse of finite width: very high harmonics die regardless.
    a *= Math.exp(-h / (load ? 170 + 140 * s.rasp : 70 + 60 * s.rasp));
    const ph = hash(h * 3.1 + cyl) * Math.PI * 2;
    real[h] = a * Math.cos(ph);
    imag[h] = a * Math.sin(ph);
  }
  return { real, imag };
};

const noiseBuffer = (ctx: AudioContext, seconds: number): AudioBuffer => {
  const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * seconds), ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return buf;
};

const softClip = (amount: number): Float32Array<ArrayBuffer> => {
  const n = 1024;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  const k = 1 + amount * 9;
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    // A little asymmetry gives even harmonics: exhaust pulses are not symmetric.
    curve[i] = Math.tanh(k * (x + 0.12 * amount * (1 - x * x))) / Math.tanh(k);
  }
  return curve;
};

class EngineVoice {
  readonly out: GainNode;
  private readonly ctx: AudioContext;
  private readonly e: EngineSpec;
  private readonly oscLoad: OscillatorNode;
  private readonly oscCoast: OscillatorNode;
  private readonly gLoad: GainNode;
  private readonly gCoast: GainNode;
  private readonly tone: BiquadFilterNode;
  private readonly cut: GainNode;
  private readonly limiterLfo: OscillatorNode;
  private readonly limiterDepth: GainNode;
  private readonly intakeGain: GainNode | null = null;
  private readonly intakeFilter: BiquadFilterNode | null = null;
  private readonly whistle: OscillatorNode | null = null;
  private readonly whistleGain: GainNode | null = null;
  private readonly spoolGain: GainNode | null = null;
  private readonly nodes: AudioNode[] = [];
  private readonly sources: AudioScheduledSourceNode[] = [];
  private level = 1;

  constructor(ctx: AudioContext, spec: CarSpec, noise: AudioBuffer, full: boolean) {
    this.ctx = ctx;
    const e = spec.engine;
    this.e = e;
    const s = e.sound;
    const keep = <T extends AudioNode>(n: T): T => {
      this.nodes.push(n);
      return n;
    };
    const src = (n: AudioScheduledSourceNode): void => {
      this.sources.push(n);
    };
    const f0 = e.idle / 120;
    const wl = spectrum(e, true);
    const wc = spectrum(e, false);
    this.oscLoad = keep(ctx.createOscillator());
    this.oscLoad.setPeriodicWave(ctx.createPeriodicWave(wl.real, wl.imag));
    this.oscLoad.frequency.value = f0;
    this.oscCoast = keep(ctx.createOscillator());
    this.oscCoast.setPeriodicWave(ctx.createPeriodicWave(wc.real, wc.imag));
    this.oscCoast.frequency.value = f0;
    this.gLoad = keep(ctx.createGain());
    this.gCoast = keep(ctx.createGain());
    this.gLoad.gain.value = 0;
    this.gCoast.gain.value = 0.5;
    this.oscLoad.connect(this.gLoad);
    this.oscCoast.connect(this.gCoast);
    const pre = keep(ctx.createGain());
    pre.gain.value = 1.6 + 2.2 * s.rasp;
    this.gLoad.connect(pre);
    this.gCoast.connect(pre);
    const shaper = keep(ctx.createWaveShaper());
    shaper.curve = softClip(0.25 + 0.75 * s.rasp);
    shaper.oversample = full ? '2x' : 'none';
    pre.connect(shaper);

    // The exhaust: a body resonance, a pipe resonance and (for the raspy ones) a metallic edge.
    const sum = keep(ctx.createGain());
    sum.gain.value = 1;
    const dry = keep(ctx.createGain());
    dry.gain.value = 0.3;
    shaper.connect(dry);
    dry.connect(sum);
    const formants: [number, number, number][] = full
      ? [
          // (A phone speaker gives almost nothing below 300 Hz: the middle bands carry the car.)
          [s.toneLow * 0.42, 1.1, 0.6 + 0.5 * s.rumble],
          [s.toneLow, 1.5, 0.9],
          [s.toneLow * 2.6, 1.8, 1.1 + 0.7 * s.rasp],
          [s.toneHigh * 0.55, 2.4, 0.6 + 0.8 * s.rasp],
        ]
      : [
          [s.toneLow * 0.5, 1.1, 0.7],
          [s.toneLow * 2, 1.6, 1.0 + 0.5 * s.rasp],
        ];
    for (const [f, q, g] of formants) {
      const bp = keep(ctx.createBiquadFilter());
      bp.type = 'bandpass';
      bp.frequency.value = f;
      bp.Q.value = q;
      const gg = keep(ctx.createGain());
      gg.gain.value = g;
      shaper.connect(bp);
      bp.connect(gg);
      gg.connect(sum);
    }
    this.tone = keep(ctx.createBiquadFilter());
    this.tone.type = 'lowpass';
    this.tone.frequency.value = s.toneLow * 2;
    this.tone.Q.value = 0.6;
    sum.connect(this.tone);

    // Ignition cut on the limiter, clutch dip on a shift.
    this.cut = keep(ctx.createGain());
    this.cut.gain.value = 1;
    this.limiterLfo = keep(ctx.createOscillator());
    this.limiterLfo.type = 'square';
    this.limiterLfo.frequency.value = 15;
    this.limiterDepth = keep(ctx.createGain());
    this.limiterDepth.gain.value = 0;
    this.limiterLfo.connect(this.limiterDepth);
    this.limiterDepth.connect(this.cut.gain);
    this.tone.connect(this.cut);

    this.out = keep(ctx.createGain());
    this.out.gain.value = 0;
    this.cut.connect(this.out);

    if (full) {
      // Induction: noise that breathes with the firing pulses.
      const n = ctx.createBufferSource();
      n.buffer = noise;
      n.loop = true;
      src(n);
      keep(n);
      this.intakeFilter = keep(ctx.createBiquadFilter());
      this.intakeFilter.type = 'bandpass';
      this.intakeFilter.frequency.value = 500;
      this.intakeFilter.Q.value = 0.9;
      const am = keep(ctx.createGain());
      am.gain.value = 0.55;
      const amDepth = keep(ctx.createGain());
      amDepth.gain.value = 0.45;
      this.oscLoad.connect(amDepth);
      amDepth.connect(am.gain);
      this.intakeGain = keep(ctx.createGain());
      this.intakeGain.gain.value = 0;
      n.connect(this.intakeFilter);
      this.intakeFilter.connect(am);
      am.connect(this.intakeGain);
      this.intakeGain.connect(this.out);
      if (e.turbo && s.turbo > 0) {
        this.whistle = keep(ctx.createOscillator());
        this.whistle.type = 'sine';
        this.whistle.frequency.value = 2500;
        this.whistleGain = keep(ctx.createGain());
        this.whistleGain.gain.value = 0;
        this.whistle.connect(this.whistleGain);
        this.whistleGain.connect(this.out);
        src(this.whistle);
        const hiss = keep(ctx.createBiquadFilter());
        hiss.type = 'highpass';
        hiss.frequency.value = 3800;
        this.spoolGain = keep(ctx.createGain());
        this.spoolGain.gain.value = 0;
        n.connect(hiss);
        hiss.connect(this.spoolGain);
        this.spoolGain.connect(this.out);
      }
    }
    src(this.oscLoad);
    src(this.oscCoast);
    src(this.limiterLfo);
    for (const o of this.sources) o.start();
  }

  /** `pitch` scales frequency (Doppler); `gain` is the overall level of this voice. */
  set(rpm: number, throttle: number, boost: number, limiter: boolean, gain: number, pitch = 1): void {
    const t = this.ctx.currentTime;
    const e = this.e;
    const s = e.sound;
    const f = (Math.max(e.idle * 0.8, rpm) / 120) * pitch;
    this.oscLoad.frequency.setTargetAtTime(f, t, 0.025);
    this.oscCoast.frequency.setTargetAtTime(f, t, 0.025);
    const rev = Math.min(1, Math.max(0, (rpm - e.idle) / (e.limiter - e.idle)));
    // Turbo engines sound like they make power only once the boost is there.
    const load = Math.min(1, throttle * (e.turbo ? 0.45 + 0.55 * boost : 1));
    this.gLoad.gain.setTargetAtTime(load * (0.55 + 0.45 * rev), t, 0.04);
    this.gCoast.gain.setTargetAtTime((1 - load) * (0.6 + 0.25 * rev), t, 0.06);
    this.tone.frequency.setTargetAtTime(s.toneLow * 1.6 + (s.toneHigh - s.toneLow * 1.6) * Math.min(1, rev * (0.35 + 0.65 * load) + 0.12 * load), t, 0.05);
    this.limiterDepth.gain.setTargetAtTime(limiter ? 0.42 : 0, t, 0.01);
    this.cut.gain.setTargetAtTime(limiter ? 0.56 : 1, t, 0.01);
    this.out.gain.setTargetAtTime(gain * this.level * s.exhaust * (0.42 + 0.4 * rev + 0.35 * load), t, 0.05);
    if (this.intakeGain && this.intakeFilter) {
      this.intakeFilter.frequency.setTargetAtTime(260 + rpm * 0.16, t, 0.05);
      this.intakeGain.gain.setTargetAtTime(s.intake * load * load * (0.1 + 0.55 * rev) * (e.turbo ? 0.5 : 1), t, 0.06);
    }
    if (this.whistle && this.whistleGain && this.spoolGain) {
      this.whistle.frequency.setTargetAtTime(2400 + 6200 * boost + rpm * 0.12, t, 0.08);
      this.whistleGain.gain.setTargetAtTime(0.035 * s.turbo * boost * boost, t, 0.08);
      this.spoolGain.gain.setTargetAtTime(0.06 * s.turbo * boost, t, 0.1);
    }
  }

  /** Clutch out for a moment. */
  dip(seconds: number): void {
    const t = this.ctx.currentTime;
    this.level = 1;
    this.out.gain.cancelScheduledValues(t);
    this.out.gain.setTargetAtTime(this.out.gain.value * 0.35, t, 0.012);
    void seconds;
  }

  stop(): void {
    const t = this.ctx.currentTime;
    this.out.gain.cancelScheduledValues(t);
    this.out.gain.setTargetAtTime(0, t, 0.03);
    for (const o of this.sources) {
      try {
        o.stop(t + 0.2);
      } catch {
        /* already stopped */
      }
    }
    setTimeout(() => {
      for (const n of this.nodes) n.disconnect();
    }, 400);
  }
}

interface Rival {
  carId: number;
  voice: EngineVoice;
  pan: StereoPannerNode;
}

export class Sound {
  volume = 0.8;
  muted = false;

  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private bus: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private player: EngineVoice | null = null;
  private rivals: Rival[] = [];
  private preview: { voice: EngineVoice; t: number; spec: CarSpec } | null = null;
  // Continuous layers.
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private buffetDepth: GainNode | null = null;
  private squealF: { f: BiquadFilterNode; g: GainNode } | null = null;
  private squealR: { f: BiquadFilterNode; g: GainNode } | null = null;
  private rumbleGain: GainNode | null = null;
  private gravelGain: GainNode | null = null;
  private layerNodes: AudioNode[] = [];
  private layerSources: AudioScheduledSourceNode[] = [];
  private lastGear = 0;
  private lastThrottle = 0;
  private lastBoost = 0;
  private popTimer = 0;
  private wasLimiter = false;
  /** Set by the game to draw a flame / word when the exhaust bangs. */
  onPop: ((big: boolean) => void) | null = null;
  onShift: ((down: boolean) => void) | null = null;
  private paused = false;
  onBlowOff: (() => void) | null = null;

  /** Must be called from a user gesture at least once. */
  resume(): void {
    if (!this.ctx) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      try {
        this.ctx = new AC({ latencyHint: 'interactive' });
      } catch {
        return;
      }
      const ctx = this.ctx;
      this.master = ctx.createGain();
      this.master.gain.value = this.muted ? 0 : this.volume;
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.knee.value = 12;
      comp.ratio.value = 5;
      comp.attack.value = 0.004;
      comp.release.value = 0.18;
      this.bus = ctx.createGain();
      this.bus.gain.value = 0.9;
      this.bus.connect(comp);
      comp.connect(this.master);
      this.master.connect(ctx.destination);
      this.noise = noiseBuffer(ctx, 2.5);
    }
    // 'interrupted' is what iPhones report after a call or a switch of app.
    if (this.ctx.state !== 'running') void this.ctx.resume().catch(() => undefined);
    this.unlockPhone();
  }

  private unlocked = false;
  private silent: HTMLAudioElement | null = null;
  /**
   * iPhones play Web Audio as "ambient" sound, which the ring/silent switch mutes. Asking for the playback session
   * (and, on older systems, keeping a silent media element playing) makes the game audible like a video would be.
   */
  private unlockPhone(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    try {
      const session = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
      if (session && session.type !== 'playback') session.type = 'playback';
    } catch {
      /* not supported */
    }
    if (this.unlocked && ctx.state === 'running') return;
    try {
      // A one-sample silent buffer started inside the gesture wakes the output on every browser.
      const src = ctx.createBufferSource();
      src.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
      src.connect(ctx.destination);
      src.start(0);
      if (!this.silent) {
        const n = 4410;
        const bytes = new Uint8Array(44 + n);
        const v = new DataView(bytes.buffer);
        const w = (o: number, t: string): void => {
          for (let i = 0; i < t.length; i++) bytes[o + i] = t.charCodeAt(i);
        };
        w(0, 'RIFF');
        v.setUint32(4, 36 + n, true);
        w(8, 'WAVEfmt ');
        v.setUint32(16, 16, true);
        v.setUint16(20, 1, true);
        v.setUint16(22, 1, true);
        v.setUint32(24, 44100, true);
        v.setUint32(28, 44100, true);
        v.setUint16(32, 1, true);
        v.setUint16(34, 8, true);
        w(36, 'data');
        v.setUint32(40, n, true);
        bytes.fill(128, 44);
        let bin = '';
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        const el = new Audio(`data:audio/wav;base64,${btoa(bin)}`);
        el.loop = true;
        el.setAttribute('playsinline', '');
        this.silent = el;
      }
      void this.silent.play().catch(() => undefined);
      this.unlocked = true;
    } catch {
      /* nothing more to try */
    }
  }

  /** 'running' | 'suspended' | 'none' — for the on-screen sound indicator. */
  get state(): string {
    return this.ctx ? this.ctx.state : 'none';
  }

  get ready(): boolean {
    return !!this.ctx && this.ctx.state === 'running';
  }

  setVolume(v: number): void {
    this.volume = v;
    this.applyMaster();
  }

  setMuted(m: boolean): void {
    this.muted = m;
    this.applyMaster();
  }

  setPaused(p: boolean): void {
    this.paused = p;
    if (!this.ctx || !this.master) return;
    this.master.gain.setTargetAtTime(p || this.muted ? 0 : this.volume, this.ctx.currentTime, 0.05);
  }

  private applyMaster(): void {
    if (this.ctx && this.master) this.master.gain.setTargetAtTime(this.muted || this.paused ? 0 : this.volume, this.ctx.currentTime, 0.03);
  }

  /* ───────────────────────── race ───────────────────────── */

  startRace(world: World): void {
    this.stopRace();
    const ctx = this.ctx;
    if (!ctx || !this.bus || !this.noise) return;
    const bus = this.bus;
    const me = world.cars[world.playerCarId];
    this.player = new EngineVoice(ctx, specOf(me.specId), this.noise, true);
    this.player.out.connect(bus);
    for (const car of world.cars) {
      if (car.isPlayer) continue;
      const voice = new EngineVoice(ctx, specOf(car.specId), this.noise, false);
      const pan = ctx.createStereoPanner();
      voice.out.connect(pan);
      pan.connect(bus);
      this.rivals.push({ carId: car.id, voice, pan });
    }
    const keep = <T extends AudioNode>(n: T): T => {
      this.layerNodes.push(n);
      return n;
    };
    const loop = (rate = 1): AudioBufferSourceNode => {
      const n = keep(ctx.createBufferSource());
      n.buffer = this.noise;
      n.loop = true;
      n.playbackRate.value = rate;
      this.layerSources.push(n);
      return n;
    };
    // Wind, with a slow flutter that only comes in when the air is someone else's wake.
    {
      const n = loop(0.9);
      this.windFilter = keep(ctx.createBiquadFilter());
      this.windFilter.type = 'bandpass';
      this.windFilter.frequency.value = 700;
      this.windFilter.Q.value = 0.5;
      this.windGain = keep(ctx.createGain());
      this.windGain.gain.value = 0;
      const lfo = keep(ctx.createOscillator());
      lfo.frequency.value = 8.5;
      this.layerSources.push(lfo);
      const flutter = keep(ctx.createGain());
      flutter.gain.value = 1;
      this.buffetDepth = keep(ctx.createGain());
      this.buffetDepth.gain.value = 0;
      lfo.connect(this.buffetDepth);
      this.buffetDepth.connect(flutter.gain);
      n.connect(this.windFilter);
      this.windFilter.connect(flutter);
      flutter.connect(this.windGain);
      this.windGain.connect(bus);
    }
    // Tyres: fronts scrub low, rears scream higher.
    const squeal = (f0: number, q: number): { f: BiquadFilterNode; g: GainNode } => {
      const n = loop(1.3);
      const f = keep(ctx.createBiquadFilter());
      f.type = 'bandpass';
      f.frequency.value = f0;
      f.Q.value = q;
      const f2 = keep(ctx.createBiquadFilter());
      f2.type = 'peaking';
      f2.frequency.value = f0 * 2.02;
      f2.Q.value = 6;
      f2.gain.value = 9;
      const g = keep(ctx.createGain());
      g.gain.value = 0;
      n.connect(f);
      f.connect(f2);
      f2.connect(g);
      g.connect(bus);
      return { f, g };
    };
    this.squealF = squeal(620, 14);
    this.squealR = squeal(980, 18);
    {
      const n = loop(0.6);
      const lp = keep(ctx.createBiquadFilter());
      lp.type = 'lowpass';
      lp.frequency.value = 130;
      this.rumbleGain = keep(ctx.createGain());
      this.rumbleGain.gain.value = 0;
      n.connect(lp);
      lp.connect(this.rumbleGain);
      this.rumbleGain.connect(bus);
      const n2 = loop(1.1);
      const bp = keep(ctx.createBiquadFilter());
      bp.type = 'bandpass';
      bp.frequency.value = 900;
      bp.Q.value = 0.4;
      this.gravelGain = keep(ctx.createGain());
      this.gravelGain.gain.value = 0;
      n2.connect(bp);
      bp.connect(this.gravelGain);
      this.gravelGain.connect(bus);
    }
    for (const s of this.layerSources) s.start();
    this.lastGear = me.engine.gear;
    this.lastThrottle = 0;
    this.lastBoost = 0;
  }

  stopRace(): void {
    this.player?.stop();
    this.player = null;
    for (const r of this.rivals) {
      r.voice.stop();
      setTimeout(() => r.pan.disconnect(), 400);
    }
    this.rivals = [];
    for (const s of this.layerSources) {
      try {
        s.stop();
      } catch {
        /* already stopped */
      }
    }
    for (const n of this.layerNodes) n.disconnect();
    this.layerSources = [];
    this.layerNodes = [];
    this.windGain = null;
    this.squealF = null;
    this.squealR = null;
    this.rumbleGain = null;
    this.gravelGain = null;
  }

  /** `ear` is the camera position, `right` its right-pointing unit vector. */
  update(world: World | null, ear: { x: number; y: number; z: number }, right: { x: number; z: number }, dt: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    if (this.preview) {
      // Garage: one blip of the throttle, then back to idle.
      const p = this.preview;
      p.t += dt;
      const e = p.spec.engine;
      const up = Math.min(1, p.t / 0.5);
      const down = Math.max(0, (p.t - 0.75) / 0.9);
      const rev = p.t < 0.75 ? up * up * (3 - 2 * up) : Math.max(0, 1 - down) ** 2;
      p.voice.set(e.idle + (e.limiter * 0.82 - e.idle) * rev, p.t < 0.7 ? 1 : 0, p.t < 0.75 ? up : Math.max(0, 1 - down * 2.5), false, PLAYER_GAIN);
      if (p.t > 0.74 && p.t - dt <= 0.74 && e.sound.blowOff) this.blowOff(0.8);
      if (p.t > 2.6) {
        p.voice.stop();
        this.preview = null;
      }
    }
    if (!world || !this.player) return;
    const me = world.cars[world.playerCarId];
    const eng = me.engine;
    const spec = specOf(me.specId);
    const s = spec.engine.sound;
    this.player.set(eng.rpm, eng.throttle, eng.boost, eng.limiter, PLAYER_GAIN);

    // Gear change: clutch dip, thump, and on the raspy ones a bang out of the tail pipe on a hard upshift.
    if (eng.gear !== this.lastGear && this.lastGear !== 0) {
      // The engine goes quiet for the length of the shift, so the lever is what you hear.
      this.player.dip(0.16);
      this.thump(0.5);
      this.shifter(eng.gear < this.lastGear);
      this.onShift?.(eng.gear < this.lastGear);
      if (eng.gear > this.lastGear && eng.rpm > spec.engine.limiter * 0.72 && s.rasp > 0.55 && Math.random() < 0.3 + 0.5 * s.rasp) {
        this.pop(0.7);
        this.onPop?.(true);
      }
    }
    this.lastGear = eng.gear;
    // Lift at high boost: the blow-off valve.
    if (s.blowOff && this.lastThrottle > 0.6 && eng.throttle < 0.25 && this.lastBoost > 0.55) {
      this.blowOff(this.lastBoost);
      this.onBlowOff?.();
    }
    this.lastBoost += (eng.boost - this.lastBoost) * Math.min(1, dt * 6);
    this.lastThrottle += (eng.throttle - this.lastThrottle) * Math.min(1, dt * 14);
    // Overrun crackle.
    this.popTimer -= dt;
    if (s.rasp > 0.5 && eng.throttle < 0.08 && eng.rpm > spec.engine.limiter * 0.55 && this.popTimer <= 0) {
      this.popTimer = 0.09 + Math.random() * 0.3;
      if (Math.random() < 0.5 * s.rasp) {
        this.pop(0.3);
        this.onPop?.(false);
      }
    }
    if (eng.limiter && !this.wasLimiter && Math.random() < 0.5) this.pop(0.35);
    this.wasLimiter = eng.limiter;

    // Tyres and road.
    const w = me.wheels;
    const tarmac = (i: number): number => (w[i].contact && (w[i].surface === 'asphalt' || w[i].surface === 'kerb' || w[i].surface === 'pit') ? 1 : 0);
    const over = (i: number): number => Math.max(0, Math.min(1.6, w[i].slip - 0.92)) * tarmac(i);
    const front = Math.max(over(0), over(1));
    const rear = Math.max(over(2), over(3));
    const moving = Math.min(1, me.speedAbs / 9);
    if (this.squealF && this.squealR) {
      this.squealF.g.gain.setTargetAtTime(Math.min(0.2, front * 0.2) * moving, t, 0.05);
      this.squealF.f.frequency.setTargetAtTime(560 + 160 * Math.min(1, front) + me.speedAbs * 2.4, t, 0.08);
      this.squealR.g.gain.setTargetAtTime(Math.min(0.24, rear * 0.24) * moving, t, 0.05);
      this.squealR.f.frequency.setTargetAtTime(880 + 260 * Math.min(1, rear) + me.speedAbs * 3.2, t, 0.08);
    }
    let off = 0;
    let kerb = 0;
    for (let i = 0; i < 4; i++) {
      if (!w[i].contact) continue;
      if (w[i].surface === 'kerb') kerb++;
      else if (w[i].surface !== 'asphalt' && w[i].surface !== 'pit') off++;
    }
    if (this.rumbleGain && this.gravelGain) {
      const kerbBuzz = kerb > 0 ? 0.5 + 0.5 * Math.sin(t * (40 + me.speedAbs * 3)) : 0;
      this.rumbleGain.gain.setTargetAtTime(Math.min(0.5, me.speedAbs * 0.004 + kerbBuzz * 0.3 * moving), t, 0.03);
      this.gravelGain.gain.setTargetAtTime(Math.min(0.2, (off / 4) * moving * 0.22), t, 0.06);
    }
    // Wind: quieter and fluttering when tucked in behind someone.
    if (this.windGain && this.windFilter && this.buffetDepth) {
      const v = me.speedAbs / 55;
      const tow = Math.min(1, me.aero.slipstream / 0.3);
      this.windGain.gain.setTargetAtTime(Math.min(0.3, v * v * 0.2) * (1 - 0.55 * tow), t, 0.1);
      this.windFilter.frequency.setTargetAtTime(500 + me.speedAbs * 14 - 260 * tow, t, 0.1);
      this.buffetDepth.gain.setTargetAtTime(0.45 * tow, t, 0.1);
    }

    // The others: by distance, left or right of the ear, and shifted by how fast they are closing.
    for (const r of this.rivals) {
      const car = world.cars[r.carId];
      if (!car) continue;
      const dx = car.position.x - ear.x;
      const dz = car.position.z - ear.z;
      const d = Math.hypot(dx, dz) + 0.001;
      const gain = d > 130 ? 0 : (PLAYER_GAIN * 0.85) / (1 + (d / 9) * (d / 9));
      const closing = -((car.velocity.x - me.velocity.x) * dx + (car.velocity.z - me.velocity.z) * dz) / d;
      r.voice.set(car.engine.rpm, car.engine.throttle, car.engine.boost, car.engine.limiter, gain, 1 + Math.max(-0.12, Math.min(0.12, closing / 340)));
      r.pan.pan.setTargetAtTime(Math.max(-0.9, Math.min(0.9, ((dx * right.x + dz * right.z) / d) * 0.9)), t, 0.05);
    }
  }

  /* ───────────────────────── garage ───────────────────────── */

  rev(spec: CarSpec): void {
    this.resume();
    const ctx = this.ctx;
    if (!ctx || !this.bus || !this.noise) return;
    this.preview?.voice.stop();
    const voice = new EngineVoice(ctx, spec, this.noise, true);
    voice.out.connect(this.bus);
    this.preview = { voice, t: 0, spec };
  }

  /** Dev check: render one engine at a fixed operating point, off-line, and hand back the samples. */
  static async renderEngine(spec: CarSpec, rpm: number, throttle: number, boost: number, seconds = 1.6): Promise<Float32Array> {
    const sr = 44100;
    const off = new OfflineAudioContext(1, Math.floor(sr * seconds), sr) as unknown as AudioContext;
    const voice = new EngineVoice(off, spec, noiseBuffer(off, 2.5), true);
    voice.out.connect(off.destination);
    voice.set(rpm, throttle, boost, false, PLAYER_GAIN);
    const buf = await (off as unknown as OfflineAudioContext).startRendering();
    return buf.getChannelData(0);
  }

  /* ───────────────────────── one-shots ───────────────────────── */

  private burst(freq: number, q: number, gain: number, attack: number, decay: number, type: BiquadFilterType = 'bandpass', sweepTo = 0): void {
    const ctx = this.ctx;
    if (!ctx || !this.bus || !this.noise) return;
    const t = ctx.currentTime;
    const n = ctx.createBufferSource();
    n.buffer = this.noise;
    n.loopStart = Math.random() * 2;
    n.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.setValueAtTime(freq, t);
    if (sweepTo > 0) f.frequency.exponentialRampToValueAtTime(sweepTo, t + attack + decay);
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0008, t + attack + decay);
    n.connect(f);
    f.connect(g);
    g.connect(this.bus);
    n.start(t, Math.random() * 2);
    n.stop(t + attack + decay + 0.05);
    n.onended = () => g.disconnect();
  }

  private tone(freq: number, to: number, gain: number, seconds: number, type: OscillatorType = 'sine'): void {
    const ctx = this.ctx;
    if (!ctx || !this.bus) return;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (to !== freq) o.frequency.exponentialRampToValueAtTime(to, t + seconds);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0008, t + seconds);
    o.connect(g);
    g.connect(this.bus);
    o.start(t);
    o.stop(t + seconds + 0.05);
    o.onended = () => g.disconnect();
  }

  private thump(level: number): void {
    this.burst(220, 0.8, 0.22 * level, 0.004, 0.07, 'lowpass');
    this.tone(120, 70, 0.12 * level, 0.07);
  }

  /**
   * A hand on a gear lever: the click out of the gate, the lever through neutral, and the clunk as it goes home.
   * A downshift is thrown harder.
   */
  shifter(down: boolean): void {
    const g = down ? 1.5 : 1.25;
    // Out of gear: a sharp metallic click.
    this.burst(3200, 4, 0.62 * g, 0.0008, 0.02, 'bandpass');
    this.burst(900, 1.5, 0.3 * g, 0.001, 0.03, 'bandpass');
    // Through the gate.
    setTimeout(() => this.burst(1600, 2.5, 0.3 * g, 0.001, 0.035, 'bandpass'), 36);
    // Home: the clunk, with weight under it so it is heard over the engine on a phone speaker.
    setTimeout(
      () => {
        this.burst(2400, 3, 0.75 * g, 0.0008, 0.028, 'bandpass');
        this.burst(600, 1.2, 0.6 * g, 0.001, 0.07, 'lowpass');
        this.tone(230, 90, 0.55 * g, 0.1);
        this.thump(0.9);
      },
      down ? 84 : 98,
    );
  }

  pop(level: number): void {
    this.burst(700 + Math.random() * 500, 0.7, 0.5 * level, 0.002, 0.07 + Math.random() * 0.05, 'lowpass');
    this.tone(150, 60, 0.3 * level, 0.09);
  }

  blowOff(level: number): void {
    this.burst(3200, 1.4, 0.2 * level, 0.01, 0.38, 'bandpass', 900);
    // Compressor flutter: a few quick chuffs after the main sigh.
    const ctx = this.ctx;
    if (!ctx) return;
    for (let k = 0; k < 4; k++) setTimeout(() => this.burst(1500 - k * 180, 2, 0.07 * level, 0.004, 0.035, 'bandpass'), 90 + k * 42);
  }

  crash(strength: number, wall: boolean): void {
    const s = Math.min(1, strength);
    this.tone(wall ? 95 : 80, 38, 0.6 * s + 0.15, 0.22);
    this.burst(wall ? 1700 : 1100, 0.6, 0.5 * s + 0.1, 0.002, 0.22, 'lowpass');
    if (wall) this.burst(4200, 3, 0.12 * s, 0.01, 0.3, 'bandpass');
  }

  beep(go: boolean): void {
    this.resume();
    this.tone(go ? 880 : 440, go ? 880 : 440, 0.22, go ? 0.55 : 0.14, 'square');
  }

  click(): void {
    this.tone(660, 990, 0.08, 0.05, 'triangle');
  }

  chime(): void {
    this.tone(660, 660, 0.14, 0.12, 'triangle');
    setTimeout(() => this.tone(990, 990, 0.14, 0.22, 'triangle'), 110);
  }
}
