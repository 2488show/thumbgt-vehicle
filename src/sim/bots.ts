/**
 * Scripted "players" for headless playtests. They see what a player sees (the car's speed, gear, revs, slide angle and
 * the racing line) and produce exactly what a player can: a steering position and shift requests.
 *   thumbBot  — one thumb: steering only (the car's automatic foot and gearbox do the rest).
 *   twoBot    — two thumbs: steering, sequential shifts, and the brake (holding the downshift paddle).
 */
import { GRAVITY } from '../core/constants';
import { specOf } from '../core/cars';
import { clamp, lerp, smoothstep, wrapAngle } from '../core/math';
import type { CarState, DriverInput, RacingLinePoint, World } from '../core/types';
import { carYaw } from '../core/world';
import { buildTune, type CarTune } from '../physics/tuning';
import * as THREE from 'three';

const _t = new THREE.Vector3();
const tunes = new Map<string, CarTune>();
const tuneOf = (car: CarState): CarTune => {
  let t = tunes.get(car.specId);
  if (!t) {
    t = buildTune(specOf(car.specId));
    tunes.set(car.specId, t);
  }
  return t;
};

const lineAt = (line: RacingLinePoint[], length: number, s: number): RacingLinePoint => {
  const n = line.length;
  const i = Math.floor((((s % length) + length) % length) / (length / n)) % n;
  return line[i];
};

export interface BotOptions {
  /** 0..1: how much of the line's speed the bot dares to carry (two-finger bot only). */
  pace?: number;
  /** Extra steering smoothing (s). */
  hands?: number;
}

/** Thumb position that points the front of the car at the racing line a little way ahead. */
export const steerBot = (car: CarState, world: World, out: DriverInput, state: { steer: number }, dt: number, reach = 1.7): void => {
  const t = tuneOf(car);
  const line = world.racingLine;
  const v = Math.max(car.speed, 3);
  const look = clamp(8 + 0.62 * v, 10, 46);
  // A decent human, not an ideal one: half-way between the middle of the road and the racing line.
  const lat = line ? lineAt(line, world.track.length, car.track.s + look).lateral * 0.5 : 0;
  world.track.trackToWorld(car.track.s + look, lat, _t);
  const yaw = carYaw(car);
  const err = wrapAngle(Math.atan2(_t.x - car.position.x, _t.z - car.position.z) - yaw);
  // Wheel angle that would arc the car through the look-ahead point.
  const want = Math.atan((2 * t.wheelbase * Math.sin(err)) / look);
  // The steering self-aligns to where the front axle is travelling; the thumb only adds the difference.
  const fx = Math.sin(yaw);
  const fz = Math.cos(yaw);
  const vLat = car.velocity.x * fz - car.velocity.z * fx + car.angularVelocity.y * (t.frontAxleZ - t.comZ);
  const vLong = car.velocity.x * fx + car.velocity.z * fz;
  const beta = Math.atan2(vLat, Math.max(Math.abs(vLong), 2.5)) * smoothstep(3, 10, car.speedAbs);
  const lock = lerp(t.STEER.lockRest, Math.atan(t.STEER.tanPeak * reach), smoothstep(3, 10, car.speedAbs));
  let cmd = clamp((want - beta) / lock, -1, 1);
  // What any thumb does when the tail comes round: stop asking for more.
  const vLatR = car.velocity.x * fz - car.velocity.z * fx + car.angularVelocity.y * (t.rearAxleZ - t.comZ);
  const slide = Math.atan2(-vLatR, Math.max(Math.abs(vLong), 3));
  if (cmd * slide > 0) cmd *= 1 - clamp((Math.abs(slide) - 0.2) / 0.25, 0, 1);
  state.steer += (cmd - state.steer) * Math.min(1, dt * 14);
  out.steer = state.steer;
  out.throttle = 0;
  out.brake = 0;
};

export interface TwoBotState {
  steer: number;
  cooldown: number;
  braking: boolean;
}

export const twoBot = (car: CarState, world: World, out: DriverInput, state: TwoBotState, dt: number, opts: BotOptions = {}): void => {
  steerBot(car, world, out, state, dt, 1.6);
  out.gearUp = false;
  out.gearDown = false;
  if (state.cooldown > 0) {
    state.cooldown -= dt;
    return;
  }
  const t = tuneOf(car);
  const line = world.racingLine;
  if (!line || car.chassis.held) return;
  // The line's speeds are for the grid's reference car: scale to this car's tyres, and leave a human's margin.
  const pace = opts.pace ?? 1;
  const v = car.speed;
  // The fastest the car may be going right now and still make every corner ahead on the brakes.
  const aB = t.ASSIST.brakeG * GRAVITY * 0.92;
  let vAllow = 1e9;
  for (let d = 0; d <= 220; d += 6) {
    const vt = world.track.cornerSpeed(car.track.s + d, t.ASSIST.latG) * pace;
    const va = Math.sqrt(vt * vt + 2 * aB * Math.max(0, d - 4));
    if (va < vAllow) vAllow = va;
  }
  const gear = car.engine.gear;
  const wantBrake = v > vAllow + (state.braking ? -0.3 : 0.5);
  state.braking = wantBrake;
  // Holding the downshift paddle is the brake.
  out.brake = wantBrake ? clamp((v - vAllow) * 0.45, 0.2, 1) * (1 - 0.5 * Math.abs(out.steer)) : 0;
  if (car.engine.targetGear !== gear) return;
  const rpmRoad = (car.speedAbs / t.R) * t.ratios[gear - 1] * (30 / Math.PI);
  if (!wantBrake && gear < t.gears && rpmRoad > t.upRpm[gear] - 40) {
    out.gearUp = true;
    state.cooldown = t.ENGINE.shiftTime + 0.12;
  } else if (gear > 1 && rpmRoad < (gear === 2 ? t.crawlDown2 : t.downRpm[gear])) {
    out.gearDown = true;
    state.cooldown = t.ENGINE.shiftTime + 0.12;
  }
};

/**
 * A thumb on the drift pilot: the player looks down the road and drags towards where the car should be pointing.
 * `eager` scales how much angle the bot asks for (1 = points the nose at the road ahead; above 1 = shows off).
 */
export const pilotBot = (car: CarState, world: World, out: DriverInput, state: { steer: number }, dt: number, eager = 1.2, driftMax = 0.72, lag = 9): void => {
  const v = Math.max(car.speedAbs, 3);
  const look = clamp(6 + 0.8 * v, 12, 42);
  world.track.trackToWorld(car.track.s + look, 0, _t);
  // Angle from where the car is going (not where it points) to the road ahead: positive = the road is to the left.
  const going = car.speedAbs > 4 ? Math.atan2(car.velocity.x, car.velocity.z) : carYaw(car);
  const err = wrapAngle(Math.atan2(_t.x - car.position.x, _t.z - car.position.z) - going);
  // Invert the two-zone input map (see PILOT.gripZone): small errors are steering, large ones a slide.
  const a = Math.abs(err) * eager;
  const grip = 0.1;
  const z = 0.55;
  const x = a <= grip ? (a / grip) * z : z + (1 - z) * Math.pow(clamp((a - grip) / Math.max(0.05, driftMax - grip), 0, 1), 1 / 1.15);
  const cmd = Math.sign(err) * x;
  // A thumb is not instant.
  state.steer += (cmd - state.steer) * Math.min(1, dt * lag);
  out.steer = state.steer;
  out.throttle = 0;
  out.brake = 0;
};
