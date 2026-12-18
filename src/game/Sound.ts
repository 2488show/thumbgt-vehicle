/**
 * All sound is synthesised; there are no samples.
 *
 * An engine is a source and a filter, like a voice. The source is one oscillator running at the engine-cycle
 * frequency (rpm / 120 for a four-stroke) with a spectrum written from the engine's layout: an even-firing four puts
 * its energy on every 4th harmonic, a boxer with unequal headers leaks into the 2nd, a V6 into the 3rd, a twin-rotor
 * is bright and buzzy all the way up. The filter is the exhaust: fixed resonances that do not move with the revs,
 * which is why an engine "opens up" as its harmonics sweep through them. Load crossfades a hard on-throttle spectrum
 * with a softer overrun one. On top: induction roar (noise breathing in time with the firing), turbo whistle and
 * blow-off, limiter cut, overrun pops, wind that goes hollow in a slipstream.
 *
 * A gear change is a sequence on the audio clock (never a timer): ignition cut, lever out, neutral, lever home, engine
 * back, and on a downshift a blip of the revs. Tyres are layered by slide angle against the sweet zone (hiss while
 * gripping, full screech inside it, a chattering scrub past it); loose ground crunches instead. The exit push has
 * its own whoomp and rush. Mixer groups (engine / shift / tyre / fx / wind / chassis) let tools/audio render each on
 * its own.
 *
 * The chassis group is the body and the suspension, read from each wheel's travel frame to frame: landings (by axle,
 * so a nose-first landing is two hits), the bump stop, top-out, damper strokes (a continuous low glug that follows
 * the suspension speed, knocks on fast or deep strokes), bush creaks and the skid plate.
 *
 * [报告 8] Recorded assets (src/game/audio/assets.ts, public/assets/audio/) take over event by event: every one-shot
 * first asks the bank for a sample and only synthesises when there is none; the surface loops (roll_* / skid_*),
 * the boost rush and the air wind crossfade by parameter and mute the synthetic layer they replace. The co-driver
 * (audio/Codriver.ts) reads the pacenotes through a radio filter on its own bus. Event table: docs/报告8-音频接口.md.
 */
import { specOf, type CarSpec, type EngineSpec } from '../core/cars';
import { CONTROL_PRESETS } from '../core/controls';
import type { CarState, SurfaceType, World } from '../core/types';
import { ARC } from '../physics/CarSim';
import { events } from '../core/events';
import { AudioBank, LoopSet } from './audio/assets';
export { AudioBank } from './audio/assets';
import { CODRIVER, CodriverVoice } from './audio/Codriver';
import type { Pacenote } from '../race/Pacenotes';
import type { TrackSpline } from '../core/track/TrackSpline';
import { AUDIO_TUNE } from './settings';
import { MINI } from '../platform';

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

const noiseBuffer = (ctx: BaseAudioContext, seconds: number): AudioBuffer => {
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
  private readonly ctx: BaseAudioContext;
  private readonly e: EngineSpec;
  private readonly oscLoad: OscillatorNode;
  private readonly oscCoast: OscillatorNode;
  private readonly gLoad: GainNode;
  private readonly gCoast: GainNode;
  private readonly tone: BiquadFilterNode;
  private readonly cut: GainNode;
  /** Clutch / ignition cut on a shift: scheduled on the audio clock, never overwritten by set(). */
  private readonly duck: GainNode;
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

  constructor(ctx: BaseAudioContext, spec: CarSpec, noise: AudioBuffer, full: boolean) {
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

    this.duck = keep(ctx.createGain());
    this.duck.gain.value = 1;
    this.cut.connect(this.duck);
    this.out = keep(ctx.createGain());
    this.out.gain.value = 0;
    this.duck.connect(this.out);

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

  /**
   * Shape the shift cut: `points` are [seconds from now, level] pairs, reached by straight ramps. The engine is
   * cut while the clutch is out and comes back when the gear is home.
   */
  duckShape(points: [number, number][], delay = 0): void {
    const t = this.ctx.currentTime;
    const g = this.duck.gain;
    if (delay > 0) {
      // Let the shift already in progress finish its shape up to `delay`, then carry on from there.
      g.cancelScheduledValues(t + delay);
    } else {
      g.cancelScheduledValues(t);
      g.setValueAtTime(g.value, t);
    }
    for (const [dt, v] of points) g.linearRampToValueAtTime(v, t + delay + dt);
  }

  /** Back to full level at once (a pause or a restart must not leave the engine ducked). */
  unduck(): void {
    const t = this.ctx.currentTime;
    this.duck.gain.cancelScheduledValues(t);
    this.duck.gain.setValueAtTime(1, t);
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

/* ───────────────────────── what the sound reads from a car ───────────────────────── */

/** Everything the player's sound needs from one frame. The offline renderer (tools/audio) feeds these directly. */
export interface SoundFrame {
  rpm: number;
  throttle: number;
  boost: number;
  limiter: boolean;
  gear: number;
  /** |speed| in m/s. */
  speed: number;
  /** |slide angle| as a share of this car's full angle (the sweet zone is ARC.sweetLo..sweetHi of it). */
  slide: number;
  /** Per wheel: on the ground, what it is on, combined slip (1 ≈ peak grip), |slip angle| in rad, locked. */
  wheels: { contact: boolean; surface: SurfaceType; slip: number; slipAngle: number; locked: boolean }[];
  /** 0..1 exit push, 0..1 stored charge. */
  exitBoost: number;
  driftCharge: number;
  slipstream: number;
  /**
   * Suspension, for the chassis layer (optional: frames without it leave that layer silent). Per wheel travel in m
   * (+ = compressed, the same order as `wheels`: FL, FR, RL, RR); body vertical speed (m/s, + = up); all wheels off
   * the ground; floor-scrape 0..1.
   */
  travel?: number[];
  vy?: number;
  airborne?: boolean;
  bottoming?: number;
  /**
   * [界声] One-frame events (the offline script sets them; in the game they come from the event bus): the stored
   * drift charge released on a boost strip (cells 0..3), and how the car came back down after a jump.
   */
  release?: number;
  landed?: 'perfect' | 'ok' | 'rough';
}

const wrapPi = (a: number): number => {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
};
const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const smooth = (a: number, b: number, x: number): number => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Signed slide angle of a car (rad, nose relative to the direction of travel); 0 when nearly stopped. */
export const slideAngle = (car: CarState): number => {
  const q = car.quaternion;
  const yaw = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x));
  return car.speedAbs > 6 ? wrapPi(yaw - Math.atan2(car.velocity.x, car.velocity.z)) : 0;
};

/** The full slide angle of a car (rad): the thumb pulled all the way. */
export const fullAngle = (car: CarState): number => (CONTROL_PRESETS.thumb.driftMax ?? 0.7) * (specOf(car.specId).slide ?? 1);

export const frameOf = (car: CarState): SoundFrame => {
  const e = car.engine;
  return {
    rpm: e.rpm,
    throttle: e.throttle,
    boost: e.boost,
    limiter: e.limiter,
    gear: e.gear,
    speed: car.speedAbs,
    slide: Math.min(1.6, Math.abs(slideAngle(car)) / Math.max(0.1, fullAngle(car))),
    wheels: car.wheels.map((w) => ({ contact: w.contact, surface: w.surface, slip: w.slip, slipAngle: Math.abs(w.slipAngle), locked: w.locked })),
    exitBoost: e.exitBoost ?? 0,
    driftCharge: e.driftCharge ?? 0,
    slipstream: car.aero.slipstream,
    travel: car.wheels.map((w) => w.suspensionTravel),
    vy: car.velocity.y,
    airborne: car.chassis.airborne,
    bottoming: car.chassis.bottoming,
  };
};

/** Paved (screech) or loose (crunch). Anything new a track adds counts as loose. */
const paved = (s: SurfaceType): boolean => s === 'asphalt' || s === 'kerb' || s === 'pit';

/* ───────────────────────── the mixer ───────────────────────── */

/**
 * How the game gets past the iPhone ring/silent switch.
 * - 'loud': ask for the media ("playback") audio session, so the game is heard with the switch on silent. The price:
 *   iOS stops whatever music was playing in the background. On systems without `navigator.audioSession` (before
 *   iOS 17) the only way in is a looping silent media element, which also puts a player on the lock screen; it now
 *   plays only while a race is running and is torn down (no source) on pause, in the garage and when the page hides.
 * - 'mix': the "ambient" session: mixes with background music, but the silent switch mutes the game.
 * Both at once is not possible on iOS: the category that ignores the switch is the one that interrupts other audio.
 */
export type RingerMode = 'loud' | 'mix';
export const DEFAULT_RINGER: RingerMode = 'loud';

/** Mixer groups. The offline check renders them one at a time. */
/** 冲线后引擎声的衰减：时间常数（秒）和最后停住的比例。 */
const END_TAU = 2.2;
const END_FLOOR = 0.15;

export type SoundGroup = 'engine' | 'shift' | 'tyre' | 'fx' | 'wind' | 'chassis';
const GROUPS: SoundGroup[] = ['engine', 'shift', 'tyre', 'fx', 'wind', 'chassis'];

interface Pan {
  node: AudioNode;
  set(p: number, t: number): void;
}

/** A stereo panner, or (where there is none) a plain pass-through. */
const makePan = (ctx: BaseAudioContext): Pan => {
  if (typeof (ctx as { createStereoPanner?: unknown }).createStereoPanner === 'function') {
    try {
      const p = ctx.createStereoPanner();
      return { node: p, set: (v, t) => p.pan.setTargetAtTime(v, t, 0.05) };
    } catch {
      /* fall through */
    }
  }
  const g = ctx.createGain();
  return { node: g, set: () => undefined };
};

interface Rival {
  carId: number;
  voice: EngineVoice;
  pan: Pan;
}

/** A crunch: sparse random grains of noise. Looped and sped up with the car, it is gravel under the tyres. */
const crunchBuffer = (ctx: BaseAudioContext, seconds: number): AudioBuffer => {
  const sr = ctx.sampleRate;
  const buf = ctx.createBuffer(1, Math.floor(sr * seconds), sr);
  const d = buf.getChannelData(0);
  const decay = Math.exp(-1 / (sr * 0.0016));
  let env = 0;
  let amp = 0;
  for (let i = 0; i < d.length; i++) {
    if (Math.random() < 900 / sr) {
      amp = 0.25 + 0.75 * Math.random() ** 2;
      env = 1;
    }
    env *= decay;
    d[i] = (Math.random() * 2 - 1) * env * amp;
  }
  return buf;
};

/**
 * Packed snow under a tyre: soft, dull grains (each a short squeak of low-passed noise) packed close together.
 * Looped and sped up with the car it is the "crump crump" of compacting snow.
 */
const snowBuffer = (ctx: BaseAudioContext, seconds: number): AudioBuffer => {
  const sr = ctx.sampleRate;
  const buf = ctx.createBuffer(1, Math.floor(sr * seconds), sr);
  const d = buf.getChannelData(0);
  let env = 0;
  let amp = 0;
  let decay = 0;
  let lp = 0;
  for (let i = 0; i < d.length; i++) {
    if (Math.random() < 140 / sr) {
      amp = 0.35 + 0.65 * Math.random();
      env = 1;
      decay = Math.exp(-1 / (sr * (0.008 + Math.random() * 0.02)));
    }
    env *= decay;
    lp += 0.18 * ((Math.random() * 2 - 1) - lp);
    d[i] = lp * env * amp * 2.2;
  }
  return buf;
};

/** A one-shot event, logged when `log` is on (the offline check measures around these times). */
export interface SoundEvent {
  t: number;
  kind: string;
  /** Strength, where the event has one (landings: 0..1). */
  v?: number;
}

/** Rivals closer than this get an engine voice; further than RIVAL_FAR lose it again. At most RIVAL_VOICES at once. */
const RIVAL_NEAR = 110;
const RIVAL_FAR = 150;
const RIVAL_VOICES = 3;

export class Sound {
  volume = 0.8;
  muted = false;
  /** See RingerMode. The settings screen (work package 丁) may offer the choice; this is the default. */
  ringer: RingerMode = DEFAULT_RINGER;
  /** Overall level of the gear-lever sounds (1 = as designed). */
  shiftLevel = 1;

  private ctx: BaseAudioContext | null = null;
  private live: AudioContext | null = null;
  private master: GainNode | null = null;
  private bus: GainNode | null = null;
  private groups: Partial<Record<SoundGroup, GainNode>> = {};
  private noise: AudioBuffer | null = null;
  private crunch: AudioBuffer | null = null;
  private snowBuf: AudioBuffer | null = null;
  private player: EngineVoice | null = null;
  private playerSpec: CarSpec | null = null;
  private rivals = new Map<number, Rival>();
  private preview: { voice: EngineVoice; t: number; spec: CarSpec } | null = null;
  // Continuous layers.
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private buffetDepth: GainNode | null = null;
  private hiss: { f: BiquadFilterNode; g: GainNode } | null = null;
  private squealF: { f: BiquadFilterNode; g: GainNode } | null = null;
  private squealR: { f: BiquadFilterNode; f2: BiquadFilterNode; g: GainNode } | null = null;
  private squealR2: { f: BiquadFilterNode; g: GainNode } | null = null;
  private harsh: { f: BiquadFilterNode; g: GainNode; lfo: OscillatorNode } | null = null;
  private rumbleGain: GainNode | null = null;
  private gravel: { src: AudioBufferSourceNode; f: BiquadFilterNode; g: GainNode; body: GainNode } | null = null;
  /** Snow: the crunch of packing snow, and the hush of a tyre sliding across it (thin and high on ice). */
  private snow: { src: AudioBufferSourceNode; g: GainNode; slideF: BiquadFilterNode; slideG: GainNode } | null = null;
  /** Stones flung at the floor pan: time to the next one. */
  private stoneTimer = 0;
  /** Anti-lag bangs on a lift (rally turbo cars): time until another burst may fire. */
  private alsTimer = 0;
  private push: { f: BiquadFilterNode; g: GainNode; whine: OscillatorNode; wg: GainNode } | null = null;
  /** Chassis group: three fixed pans (left wheels, centre, right wheels) that every chassis sound goes through. */
  private chPan: AudioNode[] = [];
  /** The dampers working: a low "glug" per side and a mid knock, their gains following the suspension speed. */
  private damper: { lowL: GainNode; lowR: GainNode; mid: GainNode; midF: BiquadFilterNode } | null = null;
  private susp = { bump: 0.085, droop: 0.11, max: 0.16 };
  private sus = {
    ready: false,
    travel: [0, 0, 0, 0],
    rate: [0, 0, 0, 0],
    contact: [true, true, true, true],
    /** Seconds each wheel has been off the ground; its travel the last time it was on it. */
    air: [0, 0, 0, 0],
    lastOn: [0, 0, 0, 0],
    /** Per-wheel cool-downs: bump stop, top-out, damper knock, bush creak. */
    coolStop: [0, 0, 0, 0],
    coolDroop: [0, 0, 0, 0],
    coolKnock: [0, 0, 0, 0],
    coolCreak: [0, 0, 0, 0],
    /** Strokes: smoothed suspension speed, direction (+1 compressing, −1 extending), where it began, its top speed. */
    rs: [0, 0, 0, 0],
    dir: [1, 1, 1, 1],
    from: [0, 0, 0, 0],
    peak: [0, 0, 0, 0],
    /** Per axle: seconds both wheels have been off the ground, the fastest sink seen meanwhile. */
    axleAir: [0, 0],
    axleSink: [0, 0],
    /** Small one-shots share a budget (tokens/s) so rough ground cannot flood the phone with nodes. */
    tokens: 6,
    lastVy: 0,
    lastBottom: 0,
    coolBottom: 0,
  };
  private layerNodes: AudioNode[] = [];
  private layerSources: AudioScheduledSourceNode[] = [];
  /** One-shots that are playing or waiting to start: a pause or a restart stops them. */
  private shots = new Set<AudioScheduledSourceNode>();
  private lastGear = 0;
  private lastThrottle = 0;
  private lastBoost = 0;
  private lastPush = 0;
  private popTimer = 0;
  private wasLimiter = false;
  // The shift in progress.
  private shiftAge = 9;
  private shiftDur = 0.2;
  private shiftUp = true;
  private blipRpm = 0;
  private shiftHome = 0.1;
  private racing = false;
  /** Set by the game to draw a flame / word when the exhaust bangs. */
  onPop: ((big: boolean) => void) | null = null;
  onShift: ((down: boolean) => void) | null = null;
  private paused = false;
  onBlowOff: (() => void) | null = null;
  /** A landing (one per axle), strength 0..1: for a camera shake or the cockpit rig, if the game wants one. */
  onLand: ((strength: number, rear: boolean) => void) | null = null;
  /** Offline check: one-shot events with their audio-clock times. */
  log: SoundEvent[] | null = null;
  /** [界声] In the air: 0..1, eased (the engine flares, the wind goes hollow); seconds all four wheels have been off. */
  private airK = 0;
  private airFor = 0;
  /** [界声] Unsubscribe from the event bus (boost strip, landing) for the race in progress. */
  private offs: (() => void)[] = [];
  /** [报告 8] Recorded assets (empty until public/assets/audio/manifest.json lists some), their loops, the co-driver. */
  bank = new AudioBank();
  private loops: LoopSet | null = null;
  private codriver: CodriverVoice | null = null;
  private pace: { notes: Pacenote[]; track: TrackSpline } | null = null;
  /** Boost strip release: the rush loop's envelope (1 at the release, falling). */
  private rushEnv = 0;
  private rushLen = 1;

  /** Must be called from a user gesture at least once. */
  resume(): void {
    if (!this.live) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      try {
        this.live = new AC({ latencyHint: 'interactive' });
      } catch {
        return;
      }
      this.attach(this.live);
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
          this.releasePhone();
          this.codriver?.reset();
        }
      });
      // [报告 8] iOS lets speech synthesis talk only after a first utterance from a tap: an empty one here.
      try {
        if ('speechSynthesis' in window) window.speechSynthesis.speak(new SpeechSynthesisUtterance(''));
      } catch {
        /* no speech: the pacenotes stay text only */
      }
    }
    // 'interrupted' is what iPhones report after a call or a switch of app.
    if (this.live.state !== 'running') void this.live.resume().catch(() => undefined);
    this.unlockPhone();
  }

  /** Build the mixer on a context (the live one, or an offline one for the check). */
  private attach(ctx: BaseAudioContext): void {
    this.ctx = ctx;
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
    for (const g of GROUPS) {
      const n = ctx.createGain();
      n.connect(this.bus);
      this.groups[g] = n;
    }
    this.chPan = [-0.35, 0, 0.35].map((v) => {
      const p = makePan(ctx);
      p.set(v, 0);
      p.node.connect(this.out('chassis'));
      return p.node;
    });
    this.bus.connect(comp);
    comp.connect(this.master);
    this.master.connect(ctx.destination);
    this.noise = noiseBuffer(ctx, 2.5);
    this.crunch = crunchBuffer(ctx, 1.7);
    this.snowBuf = snowBuffer(ctx, 1.3);
    // [报告 8] The co-driver goes straight to the master (past the compressor: the engine must not pump the voice).
    this.codriver = new CodriverVoice(ctx, this.bank, this.master);
    if (this.pace) this.codriver.setNotes(this.pace.notes, this.pace.track);
    if (ctx === this.live) {
      this.bank.onReady = () => {
        if (this.racing && !this.loops) this.buildLoops();
      };
      void this.bank.load(ctx);
    }
  }

  /** [报告 8] The stage's pacenotes, for the co-driver (Game, at the start of each race). */
  setPacenotes(notes: Pacenote[], track: TrackSpline): void {
    this.pace = { notes, track };
    this.codriver?.setNotes(notes, track);
  }

  /** [报告 8] Play a recorded one-shot if the bank has one; false = synthesise instead. */
  private sample(id: string, level: number, group: SoundGroup | AudioNode = 'fx', rate = 1, at = 0): boolean {
    const ctx = this.ctx;
    if (!ctx || !this.bus || !this.bank.has(id)) return false;
    const src = this.bank.play(ctx, id, typeof group === 'string' ? this.out(group) : group, level, rate, at);
    if (!src) return false;
    this.mark('sample:' + id, at, Math.round(level * 100) / 100);
    this.shots.add(src);
    src.addEventListener('ended', () => this.shots.delete(src));
    return true;
  }

  /** [报告 8] The surface / boost / air loops, for whichever of them the bank has. */
  private buildLoops(): void {
    const ctx = this.ctx;
    if (!ctx || !this.bus || !this.bank.size) return;
    const tyre = this.out('tyre');
    this.loops = new LoopSet(
      ctx,
      this.bank,
      ['roll_asphalt', 'roll_dirt', 'roll_snow', 'roll_ice', 'skid_asphalt', 'skid_dirt', 'skid_snow', 'skid_ice', 'gravel_underbody', 'boost_rush', 'air_wind'],
      tyre,
      (src, g) => {
        this.layerSources.push(src);
        this.layerNodes.push(g);
      },
    );
  }

  /** 冲线后过了多久（秒），和由此算出的引擎音量系数（1 = 比赛中）。 */
  private endFor = 0;
  private endK = 1;

  private out(g: SoundGroup): GainNode {
    return this.groups[g] as GainNode;
  }

  private unlocked = false;
  private silent: HTMLAudioElement | null = null;
  private silentUrl = '';

  /** Choose how the game treats the silent switch (see RingerMode). Takes effect at once. */
  setRinger(mode: RingerMode): void {
    this.ringer = mode;
    if (mode === 'mix') this.stopSilent();
    this.applySession();
    if (mode === 'loud' && this.racing && !this.paused) this.playSilent();
  }

  private get session(): { type: string } | undefined {
    try {
      return (navigator as unknown as { audioSession?: { type: string } }).audioSession;
    } catch {
      return undefined;
    }
  }

  private applySession(): void {
    const s = this.session;
    if (!s) return;
    const want = this.ringer === 'loud' ? 'playback' : 'ambient';
    try {
      if (s.type !== want) s.type = want;
    } catch {
      /* not supported */
    }
  }

  /**
   * iPhones play Web Audio as "ambient" sound, which the ring/silent switch mutes. In 'loud' mode we ask for the
   * playback session; only where that API is missing do we fall back to a silent media element, and only in a race.
   */
  private unlockPhone(): void {
    const ctx = this.live;
    if (!ctx) return;
    this.applySession();
    if (this.racing && !this.paused) this.playSilent();
    if (this.unlocked && ctx.state === 'running') return;
    try {
      // A one-sample silent buffer started inside the gesture wakes the output on every browser.
      const src = ctx.createBufferSource();
      src.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
      src.connect(ctx.destination);
      src.start(0);
      this.unlocked = true;
    } catch {
      /* nothing more to try */
    }
  }

  /** The old-iPhone fallback: a looping silent clip, only while racing in 'loud' mode, only without audioSession. */
  private playSilent(): void {
    if (this.ringer !== 'loud' || this.session || typeof Audio === 'undefined') return;
    try {
      // 小工具容器不许 data: 媒体：用打包脚本放进包里的同一段静音（tools/minitool/pack.py 生成）。
      if (!this.silentUrl && MINI) this.silentUrl = './assets/audio/silence.wav';
      if (!this.silentUrl) {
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
        this.silentUrl = `data:audio/wav;base64,${btoa(bin)}`;
      }
      if (!this.silent) {
        const el = new Audio();
        el.loop = true;
        el.setAttribute('playsinline', '');
        el.setAttribute('x-webkit-airplay', 'deny');
        (el as unknown as { disableRemotePlayback: boolean }).disableRemotePlayback = true;
        this.silent = el;
      }
      if (!this.silent.src) this.silent.src = this.silentUrl;
      if (this.silent.paused) void this.silent.play().catch(() => undefined);
    } catch {
      /* nothing more to try */
    }
  }

  /** Take the silent clip down completely, so no player is left on the lock screen. */
  private stopSilent(): void {
    const el = this.silent;
    if (!el) return;
    try {
      el.pause();
      el.removeAttribute('src');
      el.load();
    } catch {
      /* ignore */
    }
    try {
      const ms = (navigator as unknown as { mediaSession?: { playbackState: string } }).mediaSession;
      if (ms) ms.playbackState = 'none';
    } catch {
      /* ignore */
    }
  }

  /** The page went to the background: let go of the phone's audio. */
  private releasePhone(): void {
    this.stopSilent();
    this.stopShots();
  }

  /** 'running' | 'suspended' | 'none' — for the on-screen sound indicator. */
  get state(): string {
    return this.live ? this.live.state : 'none';
  }

  get ready(): boolean {
    return !!this.live && this.live.state === 'running';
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
    if (p) {
      // Nothing scheduled may go off behind the pause menu, and the engine must not come back ducked.
      this.stopShots();
      this.codriver?.reset();
      this.shiftAge = 9;
      this.player?.unduck();
      this.stopSilent();
    } else if (this.racing) this.playSilent();
    this.applyMaster();
  }

  private applyMaster(): void {
    if (this.ctx && this.master) this.master.gain.setTargetAtTime(this.muted || this.paused ? 0 : this.volume, this.ctx.currentTime, 0.03);
  }

  /** Stop every one-shot that is playing or waiting. */
  private stopShots(): void {
    for (const s of this.shots) {
      try {
        s.stop();
      } catch {
        /* not started yet or already stopped */
      }
    }
    this.shots.clear();
  }

  /** Offline check: level of one mixer group (0 mutes it). */
  setGroup(g: SoundGroup, level: number): void {
    const n = this.groups[g];
    if (n) n.gain.value = level;
  }

  /* ───────────────────────── race ───────────────────────── */

  startRace(world: World): void {
    const me = world.cars[world.playerCarId];
    this.begin(specOf(me.specId), me.engine.gear);
    this.racing = true;
    if (!this.paused) this.playSilent();
    // [界声] The boost strip and the landing are events (physics): listen for the player's car for this race only.
    // (begin() calls stopRace(), which drops any old listeners, so a restart never leaves two.)
    const id = world.playerCarId;
    this.offs.push(
      events.on('car:boost-zone', ({ carId, charge }) => {
        if (carId === id && !this.paused) this.boostRelease(charge);
      }),
      events.on('car:landing', ({ carId, quality, airtime }) => {
        if (carId === id && !this.paused) this.landed(quality, airtime);
      }),
    );
  }

  /** Player's engine and the continuous layers. */
  private begin(spec: CarSpec, gear: number): void {
    this.stopRace();
    const ctx = this.ctx;
    if (!ctx || !this.bus || !this.noise || !this.crunch) return;
    this.player = new EngineVoice(ctx, spec, this.noise, true);
    this.player.out.connect(this.out('engine'));
    this.playerSpec = spec;
    const keep = <T extends AudioNode>(n: T): T => {
      this.layerNodes.push(n);
      return n;
    };
    const loop = (rate = 1, buffer = this.noise): AudioBufferSourceNode => {
      const n = keep(ctx.createBufferSource());
      n.buffer = buffer;
      n.loop = true;
      n.playbackRate.value = rate;
      this.layerSources.push(n);
      return n;
    };
    const tyre = this.out('tyre');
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
      this.windGain.connect(this.out('wind'));
    }
    // Tyres, in three layers by slide angle: a hiss while gripping, a full screech in the sweet zone, a harsh
    // chattering scrub past it.
    {
      const n = loop(1.0);
      const f = keep(ctx.createBiquadFilter());
      f.type = 'bandpass';
      f.frequency.value = 2600;
      f.Q.value = 0.9;
      const g = keep(ctx.createGain());
      g.gain.value = 0;
      n.connect(f);
      f.connect(g);
      g.connect(tyre);
      this.hiss = { f, g };
    }
    const squeal = (f0: number, q: number, rate: number): { f: BiquadFilterNode; f2: BiquadFilterNode; g: GainNode } => {
      const n = loop(rate);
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
      g.connect(tyre);
      return { f, f2, g };
    };
    this.squealF = squeal(620, 14, 1.3);
    this.squealR = squeal(980, 18, 1.3);
    // A second rear voice a little apart: two tyres never scream on exactly one note, and the beat between them
    // is what makes a slide sound full.
    this.squealR2 = squeal(1130, 16, 1.17);
    {
      const n = loop(1.4);
      const f = keep(ctx.createBiquadFilter());
      f.type = 'bandpass';
      f.frequency.value = 1900;
      f.Q.value = 2.2;
      const chatter = keep(ctx.createGain());
      chatter.gain.value = 0.55;
      const lfo = keep(ctx.createOscillator());
      lfo.type = 'square';
      lfo.frequency.value = 34;
      this.layerSources.push(lfo);
      const depth = keep(ctx.createGain());
      depth.gain.value = 0.45;
      lfo.connect(depth);
      depth.connect(chatter.gain);
      const g = keep(ctx.createGain());
      g.gain.value = 0;
      n.connect(f);
      f.connect(chatter);
      chatter.connect(g);
      g.connect(tyre);
      this.harsh = { f, g, lfo };
    }
    {
      const n = loop(0.6);
      const lp = keep(ctx.createBiquadFilter());
      lp.type = 'lowpass';
      lp.frequency.value = 130;
      this.rumbleGain = keep(ctx.createGain());
      this.rumbleGain.gain.value = 0;
      n.connect(lp);
      lp.connect(this.rumbleGain);
      // (Road rumble is ambience, mixed with the wind, not with the tyre layers.)
      this.rumbleGain.connect(this.out('wind'));
      // Gravel: grains of crunch (rate follows the speed) over a low body of noise.
      const src = loop(1, this.crunch);
      const f = keep(ctx.createBiquadFilter());
      f.type = 'bandpass';
      f.frequency.value = 1700;
      f.Q.value = 0.7;
      const g = keep(ctx.createGain());
      g.gain.value = 0;
      src.connect(f);
      f.connect(g);
      g.connect(tyre);
      const n2 = loop(1.1);
      const bp = keep(ctx.createBiquadFilter());
      bp.type = 'bandpass';
      bp.frequency.value = 500;
      bp.Q.value = 0.6;
      const body = keep(ctx.createGain());
      body.gain.value = 0;
      n2.connect(bp);
      bp.connect(body);
      body.connect(tyre);
      this.gravel = { src, f, g, body };
    }
    if (this.snowBuf) {
      const src = loop(1, this.snowBuf);
      const lp = keep(ctx.createBiquadFilter());
      lp.type = 'lowpass';
      lp.frequency.value = 1500;
      const g = keep(ctx.createGain());
      g.gain.value = 0;
      src.connect(lp);
      lp.connect(g);
      g.connect(tyre);
      const n = loop(0.8);
      const slideF = keep(ctx.createBiquadFilter());
      slideF.type = 'bandpass';
      slideF.frequency.value = 600;
      slideF.Q.value = 0.9;
      const slideG = keep(ctx.createGain());
      slideG.gain.value = 0;
      n.connect(slideF);
      slideF.connect(slideG);
      slideG.connect(tyre);
      this.snow = { src, g, slideF, slideG };
    }
    // The exit push: a rush of air rising with it and a thin whine on top.
    {
      const n = loop(1.2);
      const f = keep(ctx.createBiquadFilter());
      f.type = 'bandpass';
      f.frequency.value = 700;
      f.Q.value = 1.1;
      const g = keep(ctx.createGain());
      g.gain.value = 0;
      n.connect(f);
      f.connect(g);
      g.connect(this.out('fx'));
      const whine = keep(ctx.createOscillator());
      whine.type = 'triangle';
      whine.frequency.value = 900;
      this.layerSources.push(whine);
      const wg = keep(ctx.createGain());
      wg.gain.value = 0;
      whine.connect(wg);
      wg.connect(this.out('fx'));
      this.push = { f, g, whine, wg };
    }
    // The dampers: low-passed noise per side (the "glug" of oil through the valves and the body moving on its
    // springs) and a mid knock a phone speaker can play. Gains follow the suspension speed frame by frame.
    if (this.chPan.length === 3) {
      const n = loop(0.7);
      const lp = keep(ctx.createBiquadFilter());
      lp.type = 'lowpass';
      lp.frequency.value = 125;
      lp.Q.value = 1.1;
      const lowL = keep(ctx.createGain());
      const lowR = keep(ctx.createGain());
      lowL.gain.value = 0;
      lowR.gain.value = 0;
      n.connect(lp);
      lp.connect(lowL);
      lp.connect(lowR);
      lowL.connect(this.chPan[0]);
      lowR.connect(this.chPan[2]);
      const midF = keep(ctx.createBiquadFilter());
      midF.type = 'bandpass';
      midF.frequency.value = 340;
      midF.Q.value = 1.3;
      const mid = keep(ctx.createGain());
      mid.gain.value = 0;
      n.connect(midF);
      midF.connect(mid);
      mid.connect(this.chPan[1]);
      this.damper = { lowL, lowR, mid, midF };
    }
    const sp = spec.susp;
    this.susp = { bump: sp.bumpStopTravel ?? 0.085, droop: sp.maxDroop ?? 0.11, max: sp.maxTravel ?? 0.16 };
    this.sus.ready = false;
    this.sus.tokens = 6;
    for (const s of this.layerSources) s.start();
    this.buildLoops();
    this.rushEnv = 0;
    this.codriver?.reset();
    this.lastGear = gear;
    this.lastThrottle = 0;
    this.lastBoost = 0;
    this.lastPush = 0;
    this.shiftAge = 9;
  }

  stopRace(): void {
    for (const off of this.offs) off();
    this.offs = [];
    this.airK = 0;
    this.airFor = 0;
    this.racing = false;
    this.stopSilent();
    this.stopShots();
    this.player?.stop();
    this.player = null;
    for (const r of this.rivals.values()) this.dropRival(r);
    this.rivals.clear();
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
    this.hiss = null;
    this.squealF = null;
    this.squealR = null;
    this.squealR2 = null;
    this.harsh = null;
    this.rumbleGain = null;
    this.gravel = null;
    this.snow = null;
    this.push = null;
    this.damper = null;
    this.loops = null;
    this.codriver?.reset();
    this.shiftAge = 9;
    this.endFor = 0;
    this.endK = 1;
  }

  private dropRival(r: Rival): void {
    r.voice.stop();
    const pan = r.pan.node;
    setTimeout(() => pan.disconnect(), 400);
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
    this.bus?.gain.setTargetAtTime(0.9 * AUDIO_TUNE.fxVol, t, 0.05);
    CODRIVER.volume = AUDIO_TUNE.codriverVol;
    CODRIVER.lead = AUDIO_TUNE.codriverLead;
    if (!world || !this.player) return;
    const me = world.cars[world.playerCarId];
    // 冲线以后引擎声（自己和对手的）慢慢收小：约 1.5 秒降到一半，最后停在原来的 15%，不再一直满音量吵着。
    const entry = world.race.entryByCar[me.id];
    const over = !!entry && entry.status !== 'racing';
    this.endFor = over ? this.endFor + dt : 0;
    this.endK = over ? END_FLOOR + (1 - END_FLOOR) * Math.exp(-this.endFor / END_TAU) : 1;
    this.drive(frameOf(me), dt);
    if (this.codriver && !this.paused) {
      const e = world.race.entryByCar[me.id];
      const ph = world.race.phase;
      this.codriver.update(me.track.s, me.speedAbs, !!e && e.status === 'racing' && ph !== 'formation' && ph !== 'lights', dt);
    }

    // The others: by distance, left or right of the ear, and shifted by how fast they are closing. Only the few
    // near ones have a voice at all; the rest cost nothing.
    for (const car of world.cars) {
      if (car.isPlayer) continue;
      const dx = car.position.x - ear.x;
      const dz = car.position.z - ear.z;
      const d = Math.hypot(dx, dz) + 0.001;
      let r = this.rivals.get(car.id);
      if (r && d > RIVAL_FAR) {
        this.dropRival(r);
        this.rivals.delete(car.id);
        continue;
      }
      if (!r) {
        if (d > RIVAL_NEAR || this.rivals.size >= RIVAL_VOICES || !this.noise) continue;
        const voice = new EngineVoice(ctx, specOf(car.specId), this.noise, false);
        const pan = makePan(ctx);
        voice.out.connect(pan.node);
        pan.node.connect(this.out('engine'));
        r = { carId: car.id, voice, pan };
        this.rivals.set(car.id, r);
      }
      const gain = ((PLAYER_GAIN * 0.85) / (1 + (d / 9) * (d / 9))) * smooth(RIVAL_FAR, RIVAL_NEAR, d) * this.endK;
      const closing = -((car.velocity.x - me.velocity.x) * dx + (car.velocity.z - me.velocity.z) * dz) / d;
      r.voice.set(car.engine.rpm, car.engine.throttle, car.engine.boost, car.engine.limiter, gain, 1 + Math.max(-0.12, Math.min(0.12, closing / 340)));
      r.pan.set(Math.max(-0.9, Math.min(0.9, ((dx * right.x + dz * right.z) / d) * 0.9)), t);
    }
  }

  /** The player's car for one frame: engine, shifts, tyres, road, wind, push. */
  drive(f: SoundFrame, dt: number): void {
    const ctx = this.ctx;
    const spec = this.playerSpec;
    if (!ctx || !this.player || !spec) return;
    const t = ctx.currentTime;
    const E = spec.engine;
    const s = E.sound;

    // Gear change: lever out, engine cut, through neutral, lever home, engine back.
    if (f.gear !== this.lastGear && this.lastGear > 0 && f.gear > 0) this.gearChange(this.lastGear, f.gear, f);
    this.lastGear = f.gear;
    this.shiftAge += dt;
    let rpm = f.rpm;
    let throttle = f.throttle;
    if (this.shiftAge < this.shiftDur) {
      if (this.shiftUp) throttle = 0;
      else {
        // The heel-and-toe blip: the revs jump past what the lower gear needs and settle as the clutch bites.
        const env = Math.sin(Math.PI * clamp(this.shiftAge / (this.shiftHome * 1.15), 0, 1));
        rpm = Math.min(E.limiter * 1.02, rpm + env * this.blipRpm);
        throttle = Math.max(throttle, env);
      }
    }
    // [界声] In the air the driven wheels spin free: the revs flare toward the limiter (a little under it), and fall
    // back as the tyres bite on landing (airK eases out over ~80 ms).
    this.airFor = f.airborne ? this.airFor + dt : 0;
    this.airK += ((this.airFor > 0.06 ? 1 : 0) - this.airK) * Math.min(1, dt / (this.airFor > 0.06 ? 0.12 : 0.08));
    if (this.airK > 0.01) {
      const flare = this.airK * Math.max(0.35, throttle);
      rpm += (E.limiter * 0.96 - rpm) * 0.6 * flare;
      throttle = Math.max(throttle, 0.5 * flare);
    }
    this.player.set(rpm, throttle, f.boost, f.limiter, PLAYER_GAIN * this.endK);
    if (f.release !== undefined && f.release > 0) this.boostRelease(f.release);
    if (f.landed) this.landed(f.landed, 0.8);

    // Lift at high boost: the blow-off valve.
    if (s.blowOff && this.lastThrottle > 0.6 && f.throttle < 0.25 && this.lastBoost > 0.55) {
      this.blowOff(this.lastBoost);
      this.onBlowOff?.();
    }
    this.lastBoost += (f.boost - this.lastBoost) * Math.min(1, dt * 6);
    this.lastThrottle += (f.throttle - this.lastThrottle) * Math.min(1, dt * 14);
    // Overrun crackle.
    this.popTimer -= dt;
    if (s.rasp > 0.5 && f.throttle < 0.08 && f.rpm > E.limiter * 0.55 && this.popTimer <= 0) {
      this.popTimer = 0.09 + Math.random() * 0.3;
      if (Math.random() < 0.5 * s.rasp) {
        this.pop(0.3);
        this.onPop?.(false);
      }
    }
    if (f.limiter && !this.wasLimiter && Math.random() < 0.5) this.pop(0.35);
    this.wasLimiter = f.limiter;

    // Tyres. Rear wheels carry the slide; split them into paved (screech) and loose (crunch).
    const w = f.wheels;
    let pavedRear = 0;
    let looseAll = 0;
    let snowy = 0;
    let icy = 0;
    let contact = 0;
    for (let i = 0; i < 4; i++) {
      if (!w[i].contact) continue;
      contact++;
      const su = w[i].surface;
      if (paved(su)) {
        if (i >= 2) pavedRear += 0.5;
      } else if (su === 'snow' || su === 'ice') {
        snowy += 0.25;
        if (su === 'ice') icy += 0.25;
      } else looseAll += 0.25;
    }
    const moving = smooth(2.5, 11, f.speed);
    const a = f.slide;
    const lo = ARC.sweetLo;
    const hi = ARC.sweetHi;
    // How hard the fronts are working while still gripping (slip angle at the edge of grip ≈ 0.12 rad).
    const work = clamp(Math.max(w[0].slipAngle, w[1].slipAngle) / 0.12, 0, 1);
    const sliding = smooth(lo - 0.2, lo, a);
    const over = smooth(hi, hi + 0.18, a);
    const lock = w[0].locked || w[1].locked || w[2].locked || w[3].locked ? 1 : 0;
    const scrubF = Math.max(0, Math.min(1.6, Math.max(w[0].slip, w[1].slip) - 0.92)) * (paved(w[0].surface) ? 1 : 0);
    // [报告 8] Recorded surface loops: rolling by the share of wheels on each surface and the speed, sliding by the
    // slide; where a surface has its loop, the synthetic layer for it is muted (k* = 0).
    const L = this.loops;
    let kPaved = 1;
    let kSkid = 1;
    let kLoose = 1;
    let kSnow = 1;
    if (L) {
      let pavedAll = 0;
      for (let i = 0; i < 4; i++) if (w[i].contact && paved(w[i].surface)) pavedAll += 0.25;
      const share = { asphalt: pavedAll, dirt: looseAll, snow: snowy - icy, ice: icy };
      const rate = 0.6 + f.speed / 40;
      const slideK = Math.max(sliding, 0.7 * lock, 0.5 * work * smooth(0.05, 0.35, a));
      for (const k of ['asphalt', 'dirt', 'snow', 'ice'] as const) {
        L.set('roll_' + k, share[k] * moving * (0.35 + 0.65 * Math.min(1, f.speed / 30)), t, 0.08, rate);
        L.set('skid_' + k, share[k] * moving * slideK * (1 - 0.3 * over), t, 0.05);
      }
      L.set('gravel_underbody', looseAll * moving * Math.min(1, 0.3 + f.speed / 35 + 0.6 * a), t, 0.08, rate);
      if (L.has('roll_asphalt')) kPaved = 0;
      if (L.has('skid_asphalt')) kSkid = 0;
      if (L.has('roll_dirt') || L.has('skid_dirt')) kLoose = 0;
      if (L.has('roll_snow') || L.has('skid_snow')) kSnow = 0;
    }
    if (this.hiss) {
      // Gripping: a soft hiss that grows as the tyres work, and gives way to the screech.
      const g = 0.05 * moving * Math.max(0.6 * work, smooth(0.05, 0.35, a)) * (1 - 0.7 * sliding) * (contact > 0 ? 1 - looseAll - snowy : 0);
      this.hiss.g.gain.setTargetAtTime(g * kPaved, t, 0.06);
      this.hiss.f.frequency.setTargetAtTime(2200 + 1400 * work + f.speed * 8, t, 0.1);
    }
    if (this.squealF && this.squealR && this.squealR2) {
      const front = Math.max(scrubF, 0.6 * lock);
      this.squealF.g.gain.setTargetAtTime(Math.min(0.2, front * 0.2) * moving, t, 0.05);
      this.squealF.f.frequency.setTargetAtTime(560 + 160 * Math.min(1, front) + f.speed * 2.4, t, 0.08);
      // The sweet zone: full screech. Past it the note climbs and thins (less tone, more noise).
      const full = Math.max(sliding, 0.7 * lock);
      const rear = full * pavedRear * moving * kSkid;
      this.squealR.g.gain.setTargetAtTime(1.1 * rear * (1 - 0.35 * over), t, 0.05);
      this.squealR.f.frequency.setTargetAtTime((880 + 200 * Math.min(1, a) + f.speed * 3.2) * (1 + 0.16 * over), t, 0.08);
      this.squealR.f.Q.setTargetAtTime(18 - 9 * over, t, 0.08);
      this.squealR2.g.gain.setTargetAtTime(0.7 * rear * (1 - 0.35 * over), t, 0.05);
      this.squealR2.f.frequency.setTargetAtTime((1010 + 230 * Math.min(1, a) + f.speed * 3.6) * (1 + 0.2 * over), t, 0.08);
    }
    if (this.harsh) {
      // Over the top: a chattering, tearing scrub.
      this.harsh.g.gain.setTargetAtTime(0.45 * over * pavedRear * moving * kSkid, t, 0.04);
      this.harsh.f.frequency.setTargetAtTime(1700 + f.speed * 12, t, 0.1);
      this.harsh.lfo.frequency.setTargetAtTime(26 + f.speed * 0.4, t, 0.1);
    }
    if (this.gravel) {
      // Loose ground: crunch at a rate that follows the speed, louder when the car is sideways on it.
      const bite = 0.35 + 0.65 * Math.max(work, Math.min(1, a / Math.max(0.2, lo)));
      this.gravel.src.playbackRate.setTargetAtTime(0.55 + f.speed / 26, t, 0.1);
      this.gravel.g.gain.setTargetAtTime(Math.min(0.7, 0.55 * looseAll * moving * bite) * kLoose, t, 0.05);
      this.gravel.f.frequency.setTargetAtTime(1300 + f.speed * 14, t, 0.1);
      this.gravel.body.gain.setTargetAtTime(Math.min(0.14, 0.12 * looseAll * moving) * (L?.has('gravel_underbody') ? 0 : 1), t, 0.06);
    }
    if (this.snow) {
      // Snow: packing crunch with the speed (none on ice), and a hush across it when the car slides.
      const pack = snowy - icy;
      this.snow.src.playbackRate.setTargetAtTime(0.5 + f.speed / 30, t, 0.1);
      this.snow.g.gain.setTargetAtTime(Math.min(0.3, 0.22 * pack * moving * (0.5 + 0.5 * Math.max(work, sliding))) * kSnow, t, 0.06);
      const sl = Math.max(sliding, 0.6 * work) * moving;
      this.snow.slideG.gain.setTargetAtTime(Math.min(0.2, (0.15 * pack + 0.1 * icy) * sl), t, 0.05);
      this.snow.slideF.frequency.setTargetAtTime((icy > pack ? 2600 : 520) + f.speed * 6 + 300 * a, t, 0.1);
    }
    // Stones off the tyres striking the floor pan: sparse sharp ticks with a short metal ring, faster with speed
    // and with the car sideways on loose ground.
    this.stoneTimer -= dt;
    if (looseAll > 0 && f.speed > 4 && this.stoneTimer <= 0) {
      const rate = clamp((f.speed * 0.32 + 9 * a) * looseAll, 0.5, 22);
      this.stoneTimer = (-Math.log(1 - Math.random() * 0.999) / rate);
      const lvl = (0.04 + 0.1 * Math.random() ** 2) * Math.min(1, 0.4 + f.speed / 30);
      this.stone(lvl);
    }
    // Anti-lag: a lift off full throttle at high revs on a turbo car fires a string of bangs from the exhaust.
    this.alsTimer -= dt;
    if (E.turbo && s.blowOff && this.lastThrottle > 0.75 && f.throttle < 0.2 && f.rpm > E.limiter * 0.6 && this.alsTimer <= 0) {
      this.alsTimer = 0.7;
      this.als(0.6 + 0.4 * Math.min(1, f.rpm / E.limiter));
    }
    let kerb = 0;
    for (let i = 0; i < 4; i++) if (w[i].contact && w[i].surface === 'kerb') kerb++;
    if (this.rumbleGain) {
      const kerbBuzz = kerb > 0 ? 0.5 + 0.5 * Math.sin(t * (40 + f.speed * 3)) : 0;
      this.rumbleGain.gain.setTargetAtTime(Math.min(0.5, f.speed * 0.004 + kerbBuzz * 0.3 * moving) * (1 - 0.9 * this.airK), t, 0.03);
    }
    // Wind: quieter and fluttering when tucked in behind someone.
    if (this.windGain && this.windFilter && this.buffetDepth) {
      const v = f.speed / 55;
      const tow = Math.min(1, f.slipstream / 0.3);
      // [界声] In the air: no road under the car, only air round it. The wind swells and drops to a hollow, resonant rush.
      const air = this.airK;
      this.windGain.gain.setTargetAtTime(Math.min(0.3, v * v * 0.2) * (1 - 0.55 * tow) * (1 + 0.7 * air), t, 0.08);
      this.windFilter.frequency.setTargetAtTime((500 + f.speed * 14 - 260 * tow) * (1 - 0.5 * air), t, 0.08);
      this.windFilter.Q.setTargetAtTime(0.5 + 1.6 * air, t, 0.08);
      this.buffetDepth.gain.setTargetAtTime(0.45 * tow, t, 0.1);
    }
    // [报告 8] Recorded air wind (over the jump) and the boost rush: loops that follow the air time / the push.
    if (L) {
      L.set('air_wind', this.airK * Math.min(1, 0.3 + f.speed / 40), t, 0.1, 0.8 + f.speed / 80);
      this.rushEnv = Math.max(0, this.rushEnv - dt / this.rushLen);
      L.set('boost_rush', Math.max(f.exitBoost, this.rushEnv ** 0.7), t, 0.06, 0.85 + 0.3 * Math.max(f.exitBoost, this.rushEnv) + f.speed / 200);
    }
    // The exit push: a whoomp as it fires, then a rising rush for as long as it lasts.
    const pushOn = f.exitBoost;
    if (pushOn > 0.05 && this.lastPush <= 0.05) this.pushStart(pushOn);
    this.lastPush = pushOn;
    if (this.push) {
      this.push.g.gain.setTargetAtTime(0.16 * pushOn * (L?.has('boost_rush') ? 0 : 1), t, 0.05);
      this.push.f.frequency.setTargetAtTime(700 + 1900 * pushOn + f.speed * 6, t, 0.08);
      this.push.whine.frequency.setTargetAtTime(900 + 900 * pushOn + f.speed * 5, t, 0.08);
      this.push.wg.gain.setTargetAtTime(0.022 * pushOn * (L?.has('boost_rush') ? 0 : 1), t, 0.06);
    }
    this.chassis(f, dt);
  }

  /* ───────────────────────── chassis: landings and the suspension ───────────────────────── */

  /**
   * Everything the body and the suspension say, from the frame-to-frame change of each wheel's travel:
   * - a landing (an axle back on the ground after ≥ 70 ms in the air): the floor and the body coming down, by how
   *   fast it was sinking; front and rear axles each land on their own, so a nose-first landing is heard twice;
   * - the bump stop (travel crossing into it): a hard rubber-and-metal "clank";
   * - top-out (a wheel leaving the ground and dropping to full droop): a short "clack";
   * - damper strokes: the continuous low glug follows the suspension speed; a fast compression adds a knock;
   * - a bush creak when a wheel turns round at the far end of its travel;
   * - the skid plate slamming the ground (chassis.bottoming rising).
   */
  private chassis(f: SoundFrame, dt: number): void {
    const tr = f.travel;
    const ctx = this.ctx;
    if (!tr || tr.length < 4 || !ctx || !this.damper) return;
    const S = this.sus;
    const R = this.susp;
    const t = ctx.currentTime;
    const h = Math.max(1 / 240, dt);
    const vy = f.vy ?? 0;
    S.tokens = Math.min(6, S.tokens + dt * 14);
    const spend = (): boolean => {
      if (S.tokens < 1) return false;
      S.tokens -= 1;
      return true;
    };
    let actL = 0;
    let actR = 0;
    let comp = 0;
    const landed: number[] = [];
    for (let i = 0; i < 4; i++) {
      const c = f.wheels[i].contact;
      const was = S.contact[i];
      const x = tr[i];
      // Suspension speed (m/s, + = compressing). Anything absurd is a reset or a teleport, not a stroke.
      let rate = S.ready && c && was ? (x - S.travel[i]) / h : 0;
      if (Math.abs(rate) > 8) rate = 0;
      S.coolStop[i] -= dt;
      S.coolDroop[i] -= dt;
      S.coolKnock[i] -= dt;
      S.coolCreak[i] -= dt;
      if (c) {
        if (!was) {
          landed.push(i);
          // The landing has its own sound: its compression stroke does not knock as well.
          if (S.air[i] >= 0.07) S.coolKnock[i] = 0.25;
        }
        S.air[i] = 0;
        S.lastOn[i] = x;
      } else {
        const before = S.air[i];
        S.air[i] += dt;
        // Top-out: off the ground long enough to be a real drop (not one missed frame on rough ground).
        if (S.ready && before < 0.035 && S.air[i] >= 0.035 && S.coolDroop[i] <= 0 && f.speed > 2 && spend()) {
          S.coolDroop[i] = 0.3;
          // Louder the further it had to drop (the travel it had before it left) and the faster the car.
          this.topOut(i, clamp((0.3 + f.speed / 60) * (0.5 + clamp((S.lastOn[i] + R.droop) / R.droop, 0, 1.5)), 0.25, 1));
        }
      }
      // Into the bump stop.
      if (S.ready && c && x > R.bump && (S.travel[i] <= R.bump || !was) && S.coolStop[i] <= 0) {
        const speed = Math.max(rate, was ? 0 : Math.max(0, -S.lastVy));
        const k = clamp(0.25 + speed / 3 + (x - R.bump) / Math.max(0.01, R.max - R.bump), 0.2, 1);
        S.coolStop[i] = 0.18;
        this.bumpStop(i, k, !was);
      }
      // A quick compression (washboard, a stone, a rut): the damper knocks. Rising edge of the raw speed.
      if (S.ready && c && was && rate > 0.9 && S.rate[i] <= 0.9 && S.coolKnock[i] <= 0 && spend()) {
        S.coolKnock[i] = 0.09;
        this.damperKnock(i, clamp((rate - 0.9) / 2.2, 0.08, 1));
      }
      // Whole strokes, on the smoothed speed (≈ 40 ms, so washboard ripples do not count as strokes).
      S.rs[i] += (rate - S.rs[i]) * Math.min(1, dt * 25);
      if (!c) {
        S.dir[i] = -1;
        S.from[i] = x;
        S.peak[i] = 0;
      } else if (S.dir[i] > 0) {
        S.peak[i] = Math.max(S.peak[i], S.rs[i]);
        if (S.rs[i] < -0.05) {
          // A compression stroke ends: a long one that ends deep is the body coming down onto its springs at the
          // bottom of a whoop, a slow, low "glug" (a landing has its own sound and its stroke does not count).
          const amp = x - S.from[i];
          const depth = clamp(x / R.bump, 0, 1);
          if (S.ready && amp > 0.06 && depth > 0.3 && S.coolKnock[i] <= 0 && spend()) {
            S.coolKnock[i] = 0.12;
            this.damperKnock(i, clamp((amp / 0.2) * 0.75 + S.peak[i] / 2, 0.3, 0.9), depth);
          }
          S.dir[i] = -1;
          S.from[i] = x;
          S.peak[i] = 0;
        }
      } else {
        S.peak[i] = Math.max(S.peak[i], -S.rs[i]);
        if (S.rs[i] > 0.05) {
          // An extension stroke ends near full droop: the bushes and the spring seat creak as the wheel turns round.
          const amp = S.from[i] - x;
          if (S.ready && amp > 0.06 && x < -0.45 * R.droop && S.coolCreak[i] <= 0) {
            S.coolCreak[i] = 0.45;
            if (Math.random() < 0.7 && spend()) this.creak(i, clamp(S.peak[i] / 0.8 + 0.2, 0.3, 1));
          }
          S.dir[i] = 1;
          S.from[i] = x;
          S.peak[i] = 0;
        }
      }
      if (i % 2 === 0) actL += rate * rate;
      else actR += rate * rate;
      if (rate > 0) comp += rate;
      S.rate[i] = rate;
      S.travel[i] = x;
      S.contact[i] = c;
    }
    // Landings, by axle: the first wheel of an axle back down after the axle was in the air.
    for (let a = 0; a < 2; a++) {
      const i0 = a * 2;
      const off = !f.wheels[i0].contact && !f.wheels[i0 + 1].contact;
      if (off) {
        S.axleAir[a] += dt;
        S.axleSink[a] = Math.max(S.axleSink[a], -vy);
        continue;
      }
      const air = S.axleAir[a];
      S.axleAir[a] = 0;
      if (air < 0.07 || !S.ready || !(landed.includes(i0) || landed.includes(i0 + 1))) {
        S.axleSink[a] = 0;
        continue;
      }
      // How hard: the sink speed (falling back on the air time when there is no vertical speed in the frame).
      const sink = f.vy === undefined ? air * 9.81 * 0.5 : Math.max(S.axleSink[a], -S.lastVy, 0);
      S.axleSink[a] = 0;
      const L = clamp((sink - 0.4) / 5.5, 0, 1) * (a === 1 ? 0.9 : 1);
      if (L <= 0.01) continue;
      const both = landed.includes(i0) && landed.includes(i0 + 1);
      this.landing(L, both ? this.chPan[1] : this.chPan[landed.includes(i0) ? 0 : 2]);
      this.onLand?.(L, a === 1);
    }
    // The dampers' continuous voice: follows the rms suspension speed of each side.
    const shape = (v: number): number => clamp(Math.sqrt(v / 2) / 1.6, 0, 1) ** 1.1;
    const d = this.damper;
    d.lowL.gain.setTargetAtTime(1.0 * shape(actL), t, 0.012);
    d.lowR.gain.setTargetAtTime(1.0 * shape(actR), t, 0.012);
    d.mid.gain.setTargetAtTime(0.4 * clamp(comp / 3, 0, 1) ** 1.2, t, 0.015);
    d.midF.frequency.setTargetAtTime(300 + 120 * clamp(comp / 3, 0, 1), t, 0.05);
    // The skid plate meets the ground.
    const b = f.bottoming ?? 0;
    S.coolBottom -= dt;
    if (S.ready && b > 0.15 && S.lastBottom < 0.08 && S.coolBottom <= 0) {
      S.coolBottom = 0.25;
      this.skidPlate(clamp(b, 0.3, 1));
    }
    S.lastBottom = b;
    S.lastVy = vy;
    S.ready = true;
  }

  /** A random factor around 1. */
  private static j(spread = 0.15): number {
    return 1 - spread + 2 * spread * Math.random();
  }

  /**
   * The body coming back to earth, `L` 0..1: the low drop of the whole car (a fast downward sweep), the thud of the
   * floor, the knock of the panels in the middle range, and on a big one the shell and the floor ringing and the
   * loose things in the boot (spare wheel, jack, tools) rattling after it.
   */
  private landing(L: number, dest: AudioNode, at = 0): void {
    // (Gains of filtered noise look large: white noise through a band keeps only √(bandwidth / 22 kHz) of its level,
    // so a narrow panel ring needs ×10 what a wide thud does to be heard at all.)
    const J = Sound.j;
    this.mark('land', at, Math.round(L * 100) / 100);
    // [报告 8] Recorded: three weights by the sink speed, louder and a touch lower the harder it comes down.
    if (this.sample(L < 0.35 ? 'land_light' : L < 0.7 ? 'land_medium' : 'land_heavy', 0.55 + 0.6 * L, dest, 1.04 - 0.08 * L, at)) return;
    const k = L ** 0.8;
    // The body dropping onto its springs: a fast downward sweep under everything, and the floor's dull thud.
    this.tone(78 * J(), 30, 0.3 * k, 0.15 + 0.13 * L, 'sine', at, dest);
    this.burst(160 * J(), 0.9, 2.6 * k, 0.002, 0.09 + 0.15 * L, 'lowpass', 70, at, dest);
    // The panels and the floor pan: a wide knock in the middle (what a phone speaker plays).
    this.burst(470 * J(0.25), 1.3, 2.9 * k, 0.0015, 0.05 + 0.06 * L, 'bandpass', 0, at + 0.003, dest);
    if (L > 0.2) {
      // The shell: two panel resonances, narrow bands of noise that ring for a moment.
      this.burst(320 + 260 * Math.random(), 14, 2.6 * L, 0.001, 0.1 + 0.18 * L, 'bandpass', 0, at + 0.004, dest);
      this.burst(620 + 280 * Math.random(), 16, 1.9 * L, 0.001, 0.07 + 0.12 * L, 'bandpass', 0, at + 0.006, dest);
    }
    if (L > 0.45) {
      // The skid plate's own bang on a hard one, a touch after the tyres take the first of it.
      this.burst(900 * J(), 0.8, 0.9 * L, 0.001, 0.04, 'lowpass', 0, at + 0.012, dest);
    }
    // The loose things (spare wheel, jack, tools): a few clinks, scattered, quieter as they settle.
    const n = Math.floor(L * 5 + Math.random() * 1.2);
    let tt = at + 0.03 + 0.03 * Math.random();
    for (let c = 0; c < n; c++) {
      const lv = 0.55 * L * (1 - c / (n + 1)) * J(0.3);
      this.burst(1700 + 2600 * Math.random(), 7, lv, 0.0008, 0.012 + 0.02 * Math.random(), 'bandpass', 0, tt, dest);
      if (c === 0 && L > 0.5) {
        const ring = 700 + 500 * Math.random();
        this.tone(ring, ring * 0.97, 0.03 * L, 0.14, 'triangle', tt, dest);
      }
      tt += 0.03 + 0.07 * Math.random();
    }
  }

  /** The bump stop: a hard rubber "thock" with the knock of the upright and a hint of metal. */
  private bumpStop(i: number, k: number, landing: boolean): void {
    const J = Sound.j;
    const dest = this.chPan[i % 2 === 0 ? 0 : 2];
    this.mark(landing ? 'stop-land' : 'stop', 0);
    if (this.sample('susp_bottom', 0.5 + 0.6 * k, dest)) return;
    this.tone(150 * J(), 58, 0.26 * k, 0.09, 'sine', 0, dest);
    this.burst(320 * J(), 0.9, 1.5 * k, 0.001, 0.055, 'lowpass', 0, 0, dest);
    this.burst(760 * J(0.2), 7, 1.8 * k, 0.001, 0.07, 'bandpass', 0, 0.002, dest);
    this.burst(2600 * J(), 3, 0.45 * k, 0.0006, 0.01, 'bandpass', 0, 0, dest);
  }

  /** Top-out: the damper reaching full extension as a wheel drops away, a short dry "clack". */
  private topOut(i: number, k: number): void {
    const J = Sound.j;
    const dest = this.chPan[i % 2 === 0 ? 0 : 2];
    this.mark('droop', 0);
    this.burst(1800 * J(), 4, 0.32 * k, 0.0006, 0.012, 'bandpass', 0, 0, dest);
    this.burst(420 * J(), 0.9, 0.5 * k, 0.001, 0.035, 'lowpass', 0, 0, dest);
    this.tone(190 * J(), 120, 0.05 * k, 0.05, 'sine', 0, dest);
  }

  /**
   * A compression stroke: oil forced through the valves, a dull "glug". `depth` (0..1, how far into its travel the
   * wheel already is) makes it longer and lower: the body settling onto the springs at the bottom of a whoop.
   */
  private damperKnock(i: number, k: number, depth = 0): void {
    const J = Sound.j;
    const dest = this.chPan[i % 2 === 0 ? 0 : 2];
    const len = 1 + 1.2 * depth;
    this.mark('knock', 0);
    this.tone((72 - 18 * depth) * J(), 40 - 8 * depth, 0.09 * k, 0.07 * len, 'sine', 0, dest);
    this.burst((260 - 70 * depth) * J(), 1.1, (0.75 + 0.4 * depth) * k, 0.002 + 0.008 * depth, 0.05 * len, 'lowpass', 0, 0, dest);
    // The middle "thock" (body mounts and the strut top), stronger on a deep stroke so a phone speaker carries it.
    this.burst((430 - 60 * depth) * J(0.2), 1.6, (0.45 + 1.1 * depth) * k, 0.002, 0.035 * len, 'bandpass', 0, 0.004, dest);
  }

  /** A bush or spring seat creaking as a wheel turns round at the end of its travel. */
  private creak(i: number, k: number): void {
    const dest = this.chPan[i % 2 === 0 ? 0 : 2];
    const f0 = 850 + 500 * Math.random();
    this.mark('creak', 0);
    this.burst(f0, 11, 0.4 * k, 0.03, 0.12 + 0.08 * Math.random(), 'bandpass', f0 * (Math.random() < 0.5 ? 1.35 : 0.75), 0, dest);
  }

  /** The skid plate slamming and scraping the ground. */
  private skidPlate(k: number): void {
    const dest = this.chPan[1];
    this.mark('plate', 0);
    if (this.sample('skidplate_hit', 0.5 + 0.6 * k, dest)) return;
    this.tone(70, 36, 0.3 * k, 0.14, 'sine', 0, dest);
    this.burst(650, 0.9, 1.5 * k, 0.001, 0.06, 'lowpass', 0, 0, dest);
    this.burst(1400, 2, 0.6 * k, 0.004, 0.16, 'bandpass', 900, 0.01, dest);
  }


  /**
   * One gear change, as a sequence on the audio clock: on a loaded upshift the ignition cut ("pa"), the lever out
   * (click), through neutral, the lever home (clunk); the engine cut for the length of it and back when the gear is
   * in. A downshift adds the blip: the revs jump as the gear goes home.
   */
  private gearChange(from: number, to: number, f: SoundFrame): void {
    const spec = this.playerSpec;
    if (!spec || !this.player || !this.ctx) return;
    const up = to > from;
    const E = spec.engine;
    // A downshift takes a little longer: the blip happens in neutral, before the gear goes home.
    const dur = up ? clamp(spec.gearbox.shiftTime * 0.8, 0.12, 0.24) : clamp(spec.gearbox.shiftTime * 1.1, 0.16, 0.3);
    const home = up ? dur * 0.62 : dur * 0.75;
    const load = Math.max(this.lastThrottle, f.throttle);
    // Two shifts close together (a double downshift): the second waits until the first gear is home, so each
    // clunk is heard on its own.
    const delay = Math.max(0, this.shiftHome + 0.05 - this.shiftAge);
    this.shiftAge = -delay;
    this.shiftDur = dur;
    this.shiftUp = up;
    this.blipRpm = 0.14 * (E.limiter - E.idle);
    if (up) this.player.duckShape([[0.012, 0.14], [home + 0.02, 0.14], [dur + 0.07, 1]], delay);
    // Down: clutch out, the blip (loud, in neutral), a hole as the clutch takes up and the gear goes home, back.
    else this.player.duckShape([[0.012, 0.35], [home * 0.3, 0.45], [home * 0.65, 1.15], [home - 0.004, 0.2], [home + 0.065, 0.2], [dur + 0.14, 1]], delay);
    this.shiftHome = home;
    if (up && load > 0.45) this.cutCrack(load, delay);
    this.shifter(!up, home, delay);
    this.onShift?.(!up);
    if (up && f.rpm > E.limiter * 0.72 && E.sound.rasp > 0.55 && Math.random() < 0.3 + 0.5 * E.sound.rasp) {
      this.pop(0.7, delay + 0.03);
      this.onPop?.(true);
    }
  }

  /* ───────────────────────── garage ───────────────────────── */

  rev(spec: CarSpec): void {
    this.resume();
    const ctx = this.ctx;
    if (!ctx || !this.bus || !this.noise) return;
    this.preview?.voice.stop();
    const voice = new EngineVoice(ctx, spec, this.noise, true);
    voice.out.connect(this.out('engine'));
    this.preview = { voice, t: 0, spec };
  }

  /** Dev check: render one engine at a fixed operating point, off-line, and hand back the samples. */
  static async renderEngine(spec: CarSpec, rpm: number, throttle: number, boost: number, seconds = 1.6): Promise<Float32Array> {
    const sr = 44100;
    const off = new OfflineAudioContext(1, Math.floor(sr * seconds), sr);
    const voice = new EngineVoice(off, spec, noiseBuffer(off, 2.5), true);
    voice.out.connect(off.destination);
    voice.set(rpm, throttle, boost, false, PLAYER_GAIN);
    const buf = await off.startRendering();
    return buf.getChannelData(0);
  }

  /**
   * Dev check (tools/audio): play a scripted run through the real mixer, off-line. `frames` are fed one per 1/fps
   * second, exactly as the game would. `groups` lists the mixer groups to keep (all when omitted). Returns the mono
   * mix and the one-shot events with their times.
   */
  static async renderScript(spec: CarSpec, frames: SoundFrame[], fps: number, groups?: SoundGroup[], bank?: AudioBank): Promise<{ samples: Float32Array; events: SoundEvent[] }> {
    const sr = 44100;
    const seconds = frames.length / fps + 0.5;
    const off = new OfflineAudioContext(1, Math.floor(sr * seconds), sr);
    const snd = new Sound();
    if (bank) snd.bank = bank;
    snd.volume = 1;
    snd.attach(off);
    if (groups) for (const g of GROUPS) snd.setGroup(g, groups.includes(g) ? 1 : 0);
    snd.log = [];
    snd.begin(spec, frames[0]?.gear ?? 1);
    frames.forEach((fr, i) => {
      void off.suspend(i / fps).then(() => {
        snd.drive(fr, 1 / fps);
        void off.resume();
      });
    });
    const buf = await off.startRendering();
    return { samples: buf.getChannelData(0), events: snd.log };
  }

  /* ───────────────────────── one-shots ───────────────────────── */

  private mark(kind: string, at: number, v?: number): void {
    if (this.log && this.ctx) this.log.push({ t: this.ctx.currentTime + at, kind, v });
  }

  /** Filtered noise; `at` delays it on the audio clock (never a timer, so a pause or a restart can stop it). */
  private burst(freq: number, q: number, gain: number, attack: number, decay: number, type: BiquadFilterType = 'bandpass', sweepTo = 0, at = 0, group: SoundGroup | AudioNode = 'fx'): void {
    const ctx = this.ctx;
    if (!ctx || !this.bus || !this.noise) return;
    const t = ctx.currentTime + at;
    const n = ctx.createBufferSource();
    n.buffer = this.noise;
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
    g.connect(typeof group === 'string' ? this.out(group) : group);
    n.start(t, Math.random() * 2);
    n.stop(t + attack + decay + 0.05);
    this.shots.add(n);
    n.onended = () => {
      this.shots.delete(n);
      g.disconnect();
    };
  }

  private tone(freq: number, to: number, gain: number, seconds: number, type: OscillatorType = 'sine', at = 0, group: SoundGroup | AudioNode = 'fx'): void {
    const ctx = this.ctx;
    if (!ctx || !this.bus) return;
    const t = ctx.currentTime + at;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (to !== freq) o.frequency.exponentialRampToValueAtTime(to, t + seconds);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0008, t + seconds);
    o.connect(g);
    g.connect(typeof group === 'string' ? this.out(group) : group);
    o.start(t);
    o.stop(t + seconds + 0.05);
    this.shots.add(o);
    o.onended = () => {
      this.shots.delete(o);
      g.disconnect();
    };
  }

  private thump(level: number, at = 0, group: SoundGroup = 'fx'): void {
    this.burst(220, 0.8, 0.22 * level, 0.004, 0.07, 'lowpass', 0, at, group);
    this.tone(120, 70, 0.12 * level, 0.07, 'sine', at, group);
  }

  /** The ignition cut on a loaded upshift: a short, dry crack. */
  private cutCrack(load: number, at = 0): void {
    const k = clamp(load, 0, 1);
    this.mark('cut', at);
    this.burst(1800, 0.8, 0.95 * k, 0.0008, 0.03, 'lowpass', 0, at, 'shift');
    this.burst(4200, 0.9, 0.42 * k, 0.0005, 0.014, 'highpass', 0, at, 'shift');
    this.tone(150, 70, 0.35 * k, 0.05, 'sine', at, 'shift');
  }

  /**
   * A hand on a gear lever: the click out of the gate, the lever through neutral, and the clunk as it goes home at
   * `home` seconds. A downshift is thrown harder.
   */
  shifter(down: boolean, home = 0.1, at = 0): void {
    const g = (down ? 1.5 : 1.25) * this.shiftLevel;
    const h = at + home;
    // [报告 8] Recorded lever: the asset holds the whole movement (out, gate, home); its "home" sits at ~0.1 s.
    if (this.sample(down ? 'shift_down' : 'shift_up', this.shiftLevel, 'shift', 1, Math.max(0, h - 0.1))) return;
    // Out of gear: a sharp metallic click.
    this.mark('out', at);
    this.burst(3200, 4, 0.55 * g, 0.0008, 0.02, 'bandpass', 0, at, 'shift');
    this.burst(900, 1.5, 0.28 * g, 0.001, 0.03, 'bandpass', 0, at, 'shift');
    // Through the gate: a short brush of metal, and the detent.
    this.burst(1700, 2.2, 0.22 * g, 0.004, 0.04, 'bandpass', 1100, at + home * 0.4, 'shift');
    this.burst(2600, 5, 0.18 * g, 0.0008, 0.012, 'bandpass', 0, at + home * 0.75, 'shift');
    // Home: the clunk, with a knock in the middle of the range a phone speaker can play, and weight under it.
    this.mark('home', h);
    this.burst(2400, 3, 0.8 * g, 0.0008, 0.03, 'bandpass', 0, h, 'shift');
    this.burst(1150, 5, 0.55 * g, 0.001, 0.05, 'bandpass', 0, h, 'shift');
    this.burst(600, 1.2, 0.6 * g, 0.001, 0.07, 'lowpass', 0, h, 'shift');
    this.tone(230, 90, 0.5 * g, 0.1, 'sine', h, 'shift');
    this.thump(0.9, h, 'shift');
  }

  pop(level: number, at = 0): void {
    this.burst(700 + Math.random() * 500, 0.7, 0.5 * level, 0.002, 0.07 + Math.random() * 0.05, 'lowpass', 0, at);
    this.tone(150, 60, 0.3 * level, 0.09, 'sine', at);
  }

  /** One stone hitting the floor: a tick and a short ring of the panel. */
  stone(level: number, at = 0): void {
    if (this.sample('stone_hit', level * 6, 'tyre', 1, at)) return;
    this.burst(2400 + Math.random() * 3200, 5, level, 0.0008, 0.018 + Math.random() * 0.02, 'bandpass', 0, at, 'tyre');
    const ring = 850 + Math.random() * 900;
    this.tone(ring, ring * 0.96, level * 0.22, 0.05 + Math.random() * 0.05, 'triangle', at, 'tyre');
  }

  /** Anti-lag: three to five uneven bangs, the first the biggest. */
  als(level: number): void {
    this.mark('als', 0);
    const n = 3 + Math.floor(Math.random() * 3);
    let at = 0.02;
    for (let k = 0; k < n; k++) {
      const l = level * (k === 0 ? 1 : 0.45 + 0.5 * Math.random());
      this.burst(380 + Math.random() * 380, 0.8, 0.75 * l, 0.0015, 0.09 + Math.random() * 0.06, 'lowpass', 0, at);
      this.tone(110 + Math.random() * 40, 48, 0.45 * l, 0.12, 'sine', at);
      at += 0.05 + Math.random() * 0.07;
    }
    this.onPop?.(true);
  }

  blowOff(level: number): void {
    this.burst(3200, 1.4, 0.2 * level, 0.01, 0.38, 'bandpass', 900);
    // Compressor flutter: a few quick chuffs after the main sigh.
    for (let k = 0; k < 4; k++) this.burst(1500 - k * 180, 2, 0.07 * level, 0.004, 0.035, 'bandpass', 0, 0.09 + k * 0.042);
  }

  /** The push fires: a low whoomp and a sweep up. */
  private pushStart(level: number): void {
    const k = 0.6 + 0.4 * clamp(level, 0, 1);
    this.mark('push', 0);
    if (this.sample('boost_thump', 0.4 + 0.3 * k)) return;
    this.tone(95, 42, 0.42 * k, 0.22);
    this.burst(380, 1.2, 0.3 * k, 0.03, 0.32, 'bandpass', 2600);
  }

  /**
   * [界声] The stored drift charge goes off on a boost strip, `cells` 0..3: the shove in the back. A deep "whoomp"
   * that drops (the car squats), a rush of air and turbo sweeping up, and per extra cell another kick and a longer,
   * higher sweep; three cells end on a crack from the exhaust. Heavier than the old exit push, still under the bus.
   */
  boostRelease(cells: number): void {
    const n = clamp(cells, 0.3, 3);
    const k = 0.55 + 0.15 * n;
    this.mark('release', 0, Math.round(n * 100) / 100);
    // [报告 8] Recorded: one low shove (the rush loop carries the air afterwards, for longer with more cells).
    this.rushEnv = 1;
    this.rushLen = 0.7 + 0.35 * n;
    if (this.loops?.has('boost_rush') && this.sample('boost_thump', 0.6 + 0.15 * n, 'fx', 1.05 - 0.05 * n)) {
      if (n >= 2.95) this.onPop?.(true);
      return;
    }
    if (this.sample('boost_thump', 0.6 + 0.15 * n, 'fx', 1.05 - 0.05 * n)) {
      // No rush loop: keep the synthetic air sweep over the recorded shove.
      const len = 0.45 + 0.2 * n;
      this.burst(420, 1.1, 0.5 * k, 0.05, len, 'bandpass', 2400 + 700 * n, 0.02);
      return;
    }
    // The shove: a sub drop and the body's thud.
    this.tone(88, 30, 0.75 * k, 0.34 + 0.08 * n);
    this.tone(176, 60, 0.22 * k, 0.16, 'sine', 0.002);
    this.burst(240, 0.9, 1.6 * k, 0.004, 0.22 + 0.05 * n, 'lowpass', 60);
    // Air and turbo: a band of noise sweeping up, longer and higher with more cells; a thin whistle over it.
    const len = 0.45 + 0.2 * n;
    this.burst(420, 1.1, 0.5 * k, 0.05, len, 'bandpass', 2400 + 700 * n, 0.02);
    this.tone(1400, 2600 + 500 * n, 0.03 * k, len * 0.9, 'triangle', 0.04);
    // Each extra cell: another kick in the back, a beat later.
    for (let c = 1; c < Math.floor(n + 0.01); c++) {
      const at = 0.11 * c;
      this.tone(74, 32, 0.34 * k, 0.24, 'sine', at);
      this.burst(320, 1, 0.5 * k, 0.003, 0.14, 'lowpass', 80, at);
    }
    if (n >= 2.95) {
      // Full: a crack from the exhaust as it goes.
      this.burst(650, 0.8, 0.55, 0.0015, 0.09, 'lowpass', 0, 0.02);
      this.burst(520, 0.8, 0.4, 0.0015, 0.08, 'lowpass', 0, 0.09);
      this.onPop?.(true);
    }
  }

  /**
   * [界声] Back on the ground (the chassis layer already plays the thud): a perfect landing gets a short bright
   * "ding-ding" — a rising fifth and octave on soft triangles, a sparkle of air on top. Not shrill: under 2.2 kHz
   * for the tones, low level.
   */
  landed(quality: 'perfect' | 'ok' | 'rough', airtime = 0.6): void {
    this.mark(`landed-${quality}`, 0);
    if (quality !== 'perfect') return;
    if (this.sample('land_perfect', 1, 'fx', 1, 0.05)) return;
    const at = 0.05;
    const k = 0.8 + 0.2 * clamp(airtime / 1.2, 0, 1);
    this.tone(1046, 1046, 0.075 * k, 0.11, 'triangle', at);
    this.tone(1568, 1568, 0.07 * k, 0.13, 'triangle', at + 0.065);
    this.tone(2093, 2093, 0.06 * k, 0.26, 'triangle', at + 0.13);
    this.tone(523, 523, 0.06 * k, 0.3, 'sine', at + 0.13);
    this.burst(7000, 1.2, 0.05 * k, 0.004, 0.16, 'bandpass', 9500, at + 0.13);
  }

  crash(strength: number, wall: boolean): void {
    const s = Math.min(1, strength);
    // [报告 8] Recorded: a glancing touch of the barrier scrapes, a real hit bangs; car-on-car has its own.
    if (wall && s < 0.35 ? this.sample('wall_scrape', 0.5 + s, 'fx', 0.95 + 0.2 * Math.random()) : this.sample(wall ? 'wall_hit' : 'car_hit', 0.4 + 0.6 * s, 'fx', 1.05 - 0.1 * s)) return;
    this.tone(wall ? 95 : 80, 38, 0.6 * s + 0.15, 0.22);
    this.burst(wall ? 1700 : 1100, 0.6, 0.5 * s + 0.1, 0.002, 0.22, 'lowpass');
    if (wall) this.burst(4200, 3, 0.12 * s, 0.01, 0.3, 'bandpass');
  }

  beep(go: boolean): void {
    this.resume();
    if (this.sample(go ? 'count_go' : 'count_beep', 1)) return;
    this.tone(go ? 880 : 440, go ? 880 : 440, 0.22, go ? 0.55 : 0.14, 'square');
  }

  click(): void {
    this.tone(660, 990, 0.08, 0.05, 'triangle');
  }

  /** [报告 8] Over the finish line. */
  finish(): void {
    if (!this.sample('finish', 1)) this.chime();
  }

  chime(): void {
    this.tone(660, 660, 0.14, 0.12, 'triangle');
    this.tone(990, 990, 0.14, 0.22, 'triangle', 0.11);
  }
}
