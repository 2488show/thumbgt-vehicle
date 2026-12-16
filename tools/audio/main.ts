/**
 * Off-line sound check page (built by tools/audio/render.mjs). Plays a scripted run through the game's real mixer
 * (Sound.renderScript) and hands the samples back to the page's caller.
 *
 * The script: full throttle up through three gears, brake and two downshifts into a corner, a slide that sits in
 * the sweet zone, goes past it, comes back and takes a gear at the limiter, the exit with the push, then a stretch
 * sideways on gravel, on packed snow and on ice, and a lift at high revs (anti-lag).
 *
 * Then the chassis part (工作包二·声): steady gravel, a small crest taken light, a big jump (nose first, the rear axle
 * ~80–110 ms later), a stretch of washboard and a stretch of big whoops. The travel of each wheel comes from a
 * quarter-car per corner (this car's springs, dampers, bump stop and droop) run at 120 Hz over a ground profile, so
 * the suspension moves the way the game's would.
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
  // Suspension state fed into each frame (still = all wheels down, no travel).
  const sus = { travel: [0, 0, 0, 0], contact: [true, true, true, true], vy: 0 };
  /** [界声] One-frame extras for the next frame (boost strip release, landing quality). */
  let extra: Partial<SoundFrame> = {};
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
    const wheel = (i: number) => ({ contact: sus.contact[i], surface: i >= 2 || surface !== 'asphalt' ? surface : 'asphalt', slip: 0.6 + slide, slipAngle: front, locked: false }) as SoundFrame['wheels'][number];
    frames.push({ rpm, throttle: thr, boost: E.turbo ? Math.min(1, thr * rpm / E.limiter) : 0, limiter, gear, speed: v, slide, wheels: [wheel(0), wheel(1), wheel(2), wheel(3)], exitBoost: push, driftCharge: 0, slipstream: 0, travel: [...sus.travel], vy: sus.vy, airborne: !sus.contact.some((c) => c), bottoming: 0, ...extra });
    extra = {};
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

  // 6. The chassis. Four quarter-cars (one per corner) over a ground profile; rear wheels a wheelbase behind.
  const S = spec.susp;
  const bumpAt = S.bumpStopTravel ?? 0.085;
  const droop = S.maxDroop ?? 0.11;
  const maxT = S.maxTravel ?? 0.16;
  const wb = 2.5;
  const m = spec.mass / 4;
  const corner = [0, 1, 2, 3].map((i) => ({ y: 0, v: 0, front: i < 2, k: i < 2 ? S.springF : S.springR, cb: i < 2 ? S.bumpF : S.bumpR, cr: i < 2 ? S.reboundF : S.reboundR, prevT: 0 }));
  let dist = 0;
  let ground: (x: number, i: number) => number = () => 0;
  /** Drive `n` frames at speed `vel` over `g` (x = distance of that wheel along the road, metres). */
  const drive = (n: number, vel: number, g: (x: number, i: number) => number, thr = 0.8): void => {
    ground = g;
    for (let f = 0; f < n; f++) {
      v = vel;
      for (let sub = 0; sub < 2; sub++) {
        const h = dt / 2;
        dist += vel * h;
        corner.forEach((c, i) => {
          const x = dist - (c.front ? 0 : wb);
          let tr = ground(x, i) - c.y;
          let on = true;
          if (tr < -droop) {
            on = false;
            tr = -droop;
          } else if (tr > maxT) tr = maxT;
          const rate = on ? (tr - c.prevT) / h : 0;
          let F = 0;
          if (on) {
            F = m * 9.81 + c.k * tr + (rate > 0 ? c.cb : c.cr) * rate * 2.2;
            if (tr > bumpAt) F += 500_000 * (tr - bumpAt);
            if (F < 0) F = 0;
          }
          c.v += (F / m - 9.81) * h;
          c.y += c.v * h;
          // The tyre will not go through the road: a corner pushed past full travel moves with the ground.
          if (ground(x, i) - c.y > maxT) {
            const gy = ground(x, i) - maxT;
            c.v = Math.max(c.v, (gy - c.y) / h);
            c.y = gy;
          }
          c.prevT = tr;
          sus.travel[i] = tr;
          sus.contact[i] = on;
        });
      }
      sus.vy = corner.reduce((a, c) => a + c.v, 0) / 4;
      step(thr, 0, 0.04);
    }
  };
  const tex = (x: number, i: number): number => 0.003 * Math.sin(x * 7 + i * 1.7) + 0.0015 * Math.sin(x * 23.1 + i);
  surface = 'gravel';
  slide = 0;
  mark('cruise');
  drive(90, 20, tex);
  // A small crest taken light: 0.12 m high over 8 m.
  const crestAt = dist + 4;
  const crest = (x: number, i: number): number => {
    const u = (x - crestAt) / 8;
    return tex(x, i) + (u > 0 && u < 1 ? 0.09 * (1 - Math.cos(2 * Math.PI * u)) : 0);
  };
  mark('crest');
  drive(80, 21, crest);
  drive(30, 21, tex);
  // The big jump: a 1.0 m kicker over 7 m, a sharp lip, then the road falls away by 1.2 m to a flat landing.
  const kickAt = dist + 4;
  const jump = (x: number, i: number): number => {
    const u = x - kickAt;
    if (u < 0) return tex(x, i);
    if (u < 7) return 1.0 * (u / 7) ** 1.6;
    return -0.2 + tex(x, i);
  };
  mark('jump');
  drive(150, 30, jump);
  // Washboard: corrugations 0.75 m apart, a little deeper on the left.
  const wash = (x: number, i: number): number => (i % 2 === 0 ? 0.011 : 0.008) * Math.sin((2 * Math.PI * x) / 0.75 + (i % 2) * 0.9) + tex(x, i) - 0.2;
  mark('washboard');
  drive(150, 14, wash);
  // Big whoops: 0.13 m waves 10 m long (the suspension works its whole range, and now and then a wheel hangs).
  const whoop = (x: number, i: number): number => 0.13 * Math.sin((2 * Math.PI * x) / 10 + (i % 2) * 0.35) + tex(x, i) - 0.2;
  mark('whoops');
  drive(180, 16, whoop);
  mark('chassis-end');
  drive(40, 16, (x, i) => tex(x, i) - 0.2);

  // 7. [界声] The boost strips and a jump: the stored charge released, one cell, two, three (each with the push
  // decaying over ~1.6 s), then a kicker with the engine flaring in the air and a perfect landing.
  const flat = (x: number, i: number): number => tex(x, i) - 0.2;
  for (const cells of [1, 2, 3]) {
    mark(`release ${cells}`);
    extra = { release: cells };
    for (let i = 0; i < 110; i++) {
      push = i < 6 ? (i + 1) / 6 : Math.max(0, 1 - (i - 6) / (60 + 25 * cells));
      drive(1, 22 + 2 * cells, flat, 1);
      if (i === 0) extra = {};
    }
    push = 0;
    drive(40, 26, flat, 1);
  }
  const kick2 = dist + 4;
  const jump2 = (x: number, i: number): number => {
    const u = x - kick2;
    if (u < 0) return tex(x, i) - 0.2;
    if (u < 7) return -0.2 + 0.9 * (u / 7) ** 1.6;
    return -0.4 + tex(x, i);
  };
  mark('jump-perfect');
  let wasAir = false;
  let down = false;
  for (let i = 0; i < 160; i++) {
    const air = !sus.contact.some((c) => c);
    if (wasAir && !air && !down) {
      down = true;
      mark('touchdown');
      extra = { landed: 'perfect' };
    }
    wasAir = air;
    drive(1, 30, jump2, 1);
  }
  mark('end-7');
  drive(30, 28, (x, i) => tex(x, i) - 0.4);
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
  return { b64: toB64(samples), peak, events, marks, fps: FPS, gears: frames.map((f) => f.gear), slide: frames.map((f) => f.slide), travel: frames.map((f) => f.travel), contact: frames.map((f) => f.wheels.map((w) => w.contact)), vy: frames.map((f) => f.vy) };
};
/** A recorded run (tools/audio/record.ts): the frames the game's sound read on a real lap. */
(window as unknown as Record<string, unknown>).renderFrames = async (carId: string, frames: SoundFrame[], fps: number, groups: SoundGroup[] | null) => {
  const { samples, events } = await Sound.renderScript(specOf(carId), frames, fps, groups ?? undefined);
  let peak = 0;
  for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
  return { b64: toB64(samples), peak, events };
};
(window as unknown as Record<string, unknown>).carIds = CAR_SPECS.map((c) => c.id);
