/**
 * The two ways to drive, as bundles of driver aids. The physics has no idea which screen orientation the game is in;
 * it only sees these.
 */
import type { Assists } from './types';

export type ControlMode = 'thumb' | 'twoFinger' | 'pedals';

// Every optional aid is spelled out, so that switching from one preset to another leaves nothing of the old one behind.
const BASE: Assists = {
  tractionControl: 'off',
  abs: true,
  autoGears: true,
  steeringAssist: false,
  brakingAssist: false,
  racingLine: 'off',
  pitAssist: true,
  ersAssist: true,
  drsAssist: true,
  autoThrottle: false,
  shiftBrake: false,
  forwardOnly: false,
  flickHandbrake: false,
  selfAlign: 0,
  driftAngle: 0,
  entryHeat: 1,
  spinGuard: 0,
  steerReach: 1.7,
  flickRate: 3.5,
  driftPilot: false,
  driftMax: 0.72,
  yawAssist: 0,
  slideComp: 0,
  exitBoost: 0,
  driftGrip: 0,
  edgeHelp: 0,
  arcade: false,
};

export const CONTROL_PRESETS: Record<ControlMode, Assists> = {
  /**
   * Portrait, one thumb. The car does throttle, gears and braking; the thumb says which way the nose (and so the tail)
   * goes. A hard, fast flick pulls the handbrake. The foot feathers to hold a slide and the hands will not wind the
   * car into a spin.
   */
  thumb: { ...BASE, tractionControl: 'front', autoThrottle: true, autoGears: true, brakingAssist: true, forwardOnly: true, flickHandbrake: false, selfAlign: 1, steerReach: 1.25, driftAngle: 0.4, entryHeat: 1.12, spinGuard: 0, driftPilot: true, driftMax: 0.72, yawAssist: 0.5, slideComp: 0.6, exitBoost: 1, driftGrip: 0.6, edgeHelp: 1, arcade: true },
  /**
   * Landscape, two thumbs. Left steers (and flicks the handbrake, as above), right shifts and brakes. The throttle is
   * always open; a downshift the revs cannot take yet brakes the car until they can, so asking for the gear is the
   * braking point, and holding the downshift pad is the brake pedal. No braking for you, no spin guard: hold the
   * lock and it goes round.
   */
  twoFinger: { ...BASE, tractionControl: 'front', autoThrottle: true, autoGears: false, shiftBrake: true, forwardOnly: true, flickHandbrake: true, selfAlign: 1, steerReach: 1.6, driftAngle: 0.7 },
  /** Keyboard / gamepad with real pedals (and what the AI drives with, minus ABS). */
  pedals: { ...BASE, autoGears: true, steeringAssist: true },
};

/** What the AI drivers have: real pedals, good feet (ABS and a traction limit — they are racing, not showing off). */
export const AI_ASSISTS: Assists = { ...BASE, tractionControl: 'medium', abs: true, autoGears: true };
