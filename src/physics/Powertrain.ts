/**
 * Powertrain helpers: per-car torque curve, engine braking and gear ratios (all read from the car's CarTune).
 */
import { TAU } from '../core/math';
import { interp, type CarTune } from './tuning';

export const RADS_TO_RPM = 60 / TAU;

/** Crank torque (N·m) at full throttle and full boost. */
export const engineTorque = (t: CarTune, rpm: number): number => interp(t.rpmPts, t.tqPts, rpm);

/** Closed-throttle drag torque at the crank (positive number). */
export const engineBrakeTorque = (t: CarTune, rpm: number): number => t.ENGINE.engineBrakeBase + t.ENGINE.engineBrakePerRpm * rpm;

/** Overall ratio for a gear: 0 in neutral, negative in reverse. */
export const ratioFor = (t: CarTune, gear: number): number => (gear > 0 ? t.ratios[Math.min(gear, t.gears) - 1] : gear < 0 ? -t.ratios[0] * 1.15 : 0);
