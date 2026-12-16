/**
 * The two ways to drive, as bundles of driver aids. The physics has no idea which screen orientation the game is in;
 * it only sees these.
 */
import type { Assists } from './types';

export type ControlMode = 'thumb' | 'pedals';

// Every optional aid is spelled out, so that switching from one preset to another leaves nothing of the old one behind.
// (Fields of Assists that no longer do anything — selfAlign, driftAngle, spinGuard, yawAssist, slideComp, driftGrip,
// flickHandbrake, shiftBrake — belonged to the steering-wheel and old drift-pilot schemes and are left at their off value.)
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
  forwardOnly: false,
  entryHeat: 1,
  driftPilot: false,
  driftMax: 0.72,
  exitBoost: 0,
  edgeHelp: 0,
  arcade: false,
};

export const CONTROL_PRESETS: Record<ControlMode, Assists> = {
  /**
   * Portrait, one thumb, the feel model (physics/Feel.ts). The thumb asks for an attitude (how far the tail hangs
   * out); the car does throttle, gears and braking.
   */
  thumb: { ...BASE, tractionControl: 'front', autoThrottle: true, autoGears: true, brakingAssist: true, forwardOnly: true, entryHeat: 1.12, driftPilot: true, driftMax: 0.72, exitBoost: 1, edgeHelp: 1, arcade: true },
  /** Keyboard / gamepad with real pedals and plain tyre physics (dev tests only). */
  pedals: { ...BASE, autoGears: true, steeringAssist: true },
};

/**
 * The opponents drive the same feel model as the player (src/ai/ThumbDriver.ts). They work their own pedals, so
 * each can brake for the corners at its own pace; the automatic brake stays on underneath as a safety net and is set
 * a little later than the player's so the quickest level is not held back by it.
 */
export const AI_ASSISTS: Assists = { ...CONTROL_PRESETS.thumb, autoThrottle: false, entryHeat: 1.3 };
