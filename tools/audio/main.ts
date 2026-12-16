/**
 * Off-line sound check page (built by tools/audio/render.mjs). Plays a scripted run through the game's real mixer
 * (Sound.renderScript) and hands the samples back to the page's caller.
 *
 * The script: full throttle up through three gears, brake and two downshifts into a corner, a slide that sits in
 * the sweet zone, goes past it, comes back and takes a gear at the limiter, the exit with the push, then a stretch
 * sideways on gravel, on packed snow and on ice, and a lift at high revs (anti-lag).
 */
import { CAR_SPECS, peakPower, specOf, type CarSpec } from '../../src/core/cars';
import { Sound, type SoundFrame, type SoundGroup } from '../../src/game/Sound';
import type { SurfaceType } from '../../src/core/types';

interface Mark {
  t: number;
  label: string;
}

const FPS = 60;

const script = (spec: CarSpec): { frames: SoundFrame[]; marks: Mark[] } => {
  const E = spec.engine;
  const G = spec.gearbox;
  const R = spec.wheelRadius;
  const rpmOf = (v: number, g: number): number => (v / R) * G.ratios[g - 1] * G.final * (60 / (2 * Math.PI));
  const frames: SoundFrame[] = [];
  const marks: Mark[] = [];
  const dt = 1 / FPS;
  let t = 0;
  let v = 7;
  let gear = 1;
  let rpm = rpmOf(v, 1);
  let shift = 0;
  let slide = 0;
  let push = 0;
  let surface: SurfaceType = 'asphalt';
  const mark = (label: string): void => {
    marks.push({ t, label });
  };
  /** One frame: `thr` throttle, `acc` m/s² when the clutch is in. */
  const step = (thr: number, acc: number, front = 0.03): void => {
    if (shift > 0) shift -= dt;
    else v = Math.max(3, v + acc * dt);
    const need = Math.max(E.idle, rpmOf(v, gear));
    if (shift > 0) rpm += (need - rpm) * Math.min(1, dt * 22);
    else rpm = Math.min(E.limiter, need);
    const limiter = rpm >= E.limiter - 5 && thr > 0.5;
    const wheel = (i: number) => ({ contact: true, surface: i >= 2 || surface !== 'asphalt' ? surface : 'asphalt', slip: 0.6 + slide, slipAngle: front, locked: false }) as SoundFrame['wheels'][number];
    frames.push({ rpm, throttle: thr, boost: E.turbo ? Math.min(1, thr * rpm / E.limiter) : 0, limiter, gear, speed: v, slide, wheels: [wheel(0), wheel(1), wheel(2), wheel(3)], exitBoost: push, driftCharge: 0, slipstream: 0 });
    t += dt;
  };
  const shiftTo = (g: number): void => {
    mark(`${g > gear ? 'up' : 'down'} ${gear}→${g}`);
    gear = g;
    shift = G.shiftTime;
  };
  const kw = peakPower(spec).kw;
  const accel = (): number => Math.min(8, (kw * 1000 * 1.1) / (spec.mass * Math.max(v, 4)));

  // 1. Full throttle, up through three gears (at 94% of the limiter), then a moment in fourth.
  mark('launch');
  while (gear < 4 && t < 9) {
    if (shift <= 0 && rpm > E.limiter * 0.94) shiftTo(gear + 1);
    step(1, accel());
  }
  for (let i = 0; i < 50; i++) step(1, accel());
  // 2. Corner entry: off the throttle, brake, two downshifts as the revs allow.
  mark('brake');
  for (let i = 0; i < 110; i++) {
    if (shift <= 0 && gear > 2 && rpmOf(v, gear - 1) < E.limiter * 0.9 && t > marks[marks.length - 1].t + 0.35) shiftTo(gear - 1);
    step(0, -10, 0.06);
  }
  // 3. Into the slide: the tail swings out into the sweet zone and the pilot kicks down a gear.
  mark('slide-in');
  for (let i = 0; i < 24; i++) {
    slide = Math.min(0.65, slide + 0.65 / 24);
    if (i === 6 && gear > 1) shiftTo(gear - 1);
    step(0.6, -1, 0.08);
  }
  mark('sweet');
  for (let i = 0; i < 80; i++) step(0.75, 1.2, 0.09);
  mark('over');
  for (let i = 0; i < 15; i++) {
    slide = Math.min(1.08, slide + 0.43 / 15);
    step(0.7, 0.4, 0.1);
  }
  for (let i = 0; i < 40; i++) step(0.7, 0.4, 0.1);
  mark('sweet-again');
  for (let i = 0; i < 15; i++) {
    slide = Math.max(0.7, slide - 0.38 / 15);
    step(0.85, 2, 0.09);
  }
  // Holding the gear to the limiter while sideways, then a shift up, still sliding.
  for (let i = 0; i < 160; i++) {
    if (shift <= 0 && rpm > E.limiter * 0.985) shiftTo(gear + 1);
    step(1, 4.5, 0.09);
    if (i > 40 && marks[marks.length - 1].label.startsWith('up')) break;
  }
  for (let i = 0; i < 30; i++) step(1, 4, 0.09);
  // 4. Exit: the tail comes in, the push fires and decays.
  mark('exit');
  for (let i = 0; i < 90; i++) {
    slide = Math.max(0, slide - 0.7 / 18);
    push = i < 6 ? (i + 1) / 6 : Math.max(0, 1 - (i - 6) / 84);
    if (shift <= 0 && rpm > E.limiter * 0.94 && gear < G.ratios.length) shiftTo(gear + 1);
    step(1, accel() + 2.5 * push, 0.04);
  }
  push = 0;
  for (let i = 0; i < 30; i++) step(1, accel(), 0.03);
  // 5. Gravel, a little sideways.
  mark('gravel');
  surface = 'gravel';
  for (let i = 0; i < 70; i++) {
    slide = Math.min(0.4, slide + 0.02);
    step(0.8, 0.5, 0.07);
  }
  // Packed snow, then a patch of ice, still sideways; then a lift at high revs (anti-lag bangs on a turbo car).
  mark('snow');
  surface = 'snow';
  for (let i = 0; i < 90; i++) step(0.8, 0.4, 0.07);
  mark('ice');
  surface = 'ice';
  for (let i = 0; i < 45; i++) step(0.8, 0.2, 0.07);
  surface = 'asphalt';
  slide = 0;
  for (let i = 0; i < 50; i++) step(1, accel());
  mark('lift');
  for (let i = 0; i < 30; i++) step(0, -2);
  mark('end');
  for (let i = 0; i < 20; i++) step(0.5, 0, 0.03);
  return { frames, marks };
};

const toB64 = (f: Float32Array): string => {
  const i16 = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) i16[i] = Math.max(-32768, Math.min(32767, Math.round(f[i] * 32767)));
  const u8 = new Uint8Array(i16.buffer);
  let s = '';
  for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode(...u8.subarray(i, i + 8192));
  return btoa(s);
};

(window as unknown as Record<string, unknown>).renderScript = async (carId: string, groups: SoundGroup[] | null) => {
  const spec = specOf(carId);
  const { frames, marks } = script(spec);
  const { samples, events } = await Sound.renderScript(spec, frames, FPS, groups ?? undefined);
  let peak = 0;
  for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
  return { b64: toB64(samples), peak, events, marks, fps: FPS, gears: frames.map((f) => f.gear), slide: frames.map((f) => f.slide) };
};
(window as unknown as Record<string, unknown>).carIds = CAR_SPECS.map((c) => c.id);
