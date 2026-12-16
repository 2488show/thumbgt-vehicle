/**
 * Scripted "players" for headless playtests. They see what a player sees (the car's speed and slide angle and the
 * road ahead) and produce exactly what a player can: a thumb position.
 *   pilotBot — one thumb on the feel model: drags towards where the car should be pointing.
 */
import { clamp, wrapAngle } from '../core/math';
import type { CarState, DriverInput, World } from '../core/types';
import { carYaw } from '../core/world';
import * as THREE from 'three';

const _t = new THREE.Vector3();

/**
 * A thumb on the drift pilot: the player looks down the road and drags towards where the car should be pointing.
 * `eager` scales how much angle the bot asks for (1 = points the nose at the road ahead; above 1 = shows off).
 */
export const pilotBot = (car: CarState, world: World, out: DriverInput, state: { steer: number }, dt: number, eager = 1.2, driftMax = 0.72, lag = 9, lineShare = 0): void => {
  const v = Math.max(car.speedAbs, 3);
  const look = clamp(6 + 0.8 * v, 12, 42);
  // Aims at the middle of the road by default (as the baseline bot did); lineShare > 0 moves the aim that share of
  // the way towards the racing line.
  const line = world.racingLine;
  let lat = 0;
  if (line && line.length) {
    const n = line.length;
    const L = world.track.length;
    const i = Math.floor(((((car.track.s + look) % L) + L) % L) / (L / n)) % n;
    lat = line[i].lateral * lineShare;
  }
  world.track.trackToWorld(car.track.s + look, lat, _t);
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
