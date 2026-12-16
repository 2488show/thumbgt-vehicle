/**
 * Simplified performance envelope the AI assumes for the cars on track. All accelerations in m/s², speeds in m/s.
 *
 * The envelope is a reference car built from the CarSpecs of the session (`configureVehicleModel`); each brain then
 * scales it by how its own car compares (`gripOf`). Corner speeds and braking distances scale with grip, so one
 * reference profile serves a mixed grid; what a car can do on the straights is left to its own engine.
 */
import { CAR, GRAVITY, TYRE_DATA, type TyreCompound } from '../core/constants';
import { CAR_SPECS, peakPower, type CarSpec } from '../core/cars';
import { clamp, lerp, smoothstep } from '../core/math';

/** Steady-state lateral grip a car reaches relative to its tyre's peak friction (measured on the skidpad). */
const LAT_USE = 0.83;
/** Braking the AI plans with, relative to peak friction (ABS-less threshold braking leaves a margin). */
const BRAKE_USE = 0.9;

export let V_TOP = 75;
export let WHEELBASE: number = CAR.wheelbase;
export const MAX_STEER = 0.44;
export let CAR_LENGTH: number = CAR.length;

let LAT_LOW = 0.92;
let LAT_DF = 0;
let LAT_CAP = 1.6;
let BRAKE_LOW = 1.0;
let BRAKE_DF = 0;
let BRAKE_CAP = 1.7;
let DRAG = 0.0003;
let POWER_OVER_MASS = 120;
let TRACTION_G = 0.6;
let REF_MU = 1.1;

const massOf = (s: CarSpec): number => s.mass + s.fuel;
const tractionOf = (s: CarSpec): number => {
  // Share of the weight on the driven wheels under acceleration, times grip.
  const rearShare = 1 - s.frontWeight;
  const shift = (0.5 * s.cgHeight) / s.wheelbase;
  const driven = s.frontDrive * (s.frontWeight - shift) + (1 - s.frontDrive) * (rearShare + shift);
  return s.tyre.mu * (s.frontDrive > 0 && s.frontDrive < 1 ? 0.92 : driven);
};

/** Estimated top speed (m/s): where wheel power meets drag, capped by top gear at the limiter. */
export const topSpeedOf = (s: CarSpec): number => {
  const p = peakPower(s).kw * 1000 * 0.9;
  const m = massOf(s);
  let v = 40;
  for (let i = 0; i < 40; i++) v = Math.cbrt(Math.max(1, p - 0.013 * m * GRAVITY * v) / s.aero.cd);
  const geared = ((s.engine.limiter * Math.PI) / 30 / (s.gearbox.ratios[s.gearbox.ratios.length - 1] * s.gearbox.final)) * s.wheelRadius;
  return Math.min(v, geared);
};

/** Build the reference envelope from the cars taking part (defaults to every known car). */
export const configureVehicleModel = (specs: CarSpec[] = CAR_SPECS): void => {
  const list = specs.length ? specs : CAR_SPECS;
  const avg = (f: (s: CarSpec) => number): number => list.reduce((a, s) => a + f(s), 0) / list.length;
  REF_MU = avg((s) => s.tyre.mu);
  LAT_LOW = REF_MU * LAT_USE;
  // Downforce adds load without adding mass: Δg = μ · cl · v² / (m · g).
  LAT_DF = avg((s) => (s.tyre.mu * LAT_USE * s.aero.cl) / (massOf(s) * GRAVITY));
  LAT_CAP = LAT_LOW * 1.6;
  BRAKE_LOW = REF_MU * BRAKE_USE;
  BRAKE_DF = avg((s) => (s.tyre.mu * BRAKE_USE * s.aero.cl + s.aero.cd) / (massOf(s) * GRAVITY));
  BRAKE_CAP = BRAKE_LOW * 1.6;
  DRAG = avg((s) => s.aero.cd / massOf(s));
  POWER_OVER_MASS = Math.max(...list.map((s) => (peakPower(s).kw * 1000 * 0.88) / massOf(s)));
  TRACTION_G = avg(tractionOf);
  V_TOP = Math.max(...list.map(topSpeedOf)) * 1.02;
  WHEELBASE = avg((s) => s.wheelbase);
  CAR_LENGTH = Math.max(...list.map((s) => s.length));
};
configureVehicleModel();

/** How a car's grip compares with the reference envelope (1 = the reference). */
export const gripOf = (spec: CarSpec): number => spec.tyre.mu / REF_MU;

export const latAccel = (v: number, grip = 1): number => GRAVITY * grip * Math.min(LAT_CAP, LAT_LOW + LAT_DF * v * v);
export const brakeAccel = (v: number, grip = 1): number => GRAVITY * grip * Math.min(BRAKE_CAP, BRAKE_LOW + BRAKE_DF * v * v);
export const dragAccel = (v: number): number => DRAG * v * v;
export const driveAccel = (v: number, grip = 1, throttleCap = 1): number => {
  if (v >= V_TOP) return 0;
  const power = (throttleCap * POWER_OVER_MASS) / Math.max(v, 8);
  const traction = GRAVITY * TRACTION_G * grip;
  return Math.max(0, Math.min(power, traction) - DRAG * v * v);
};

/**
 * Slow pace comes from the speed profile (corner speeds and, via paceMultEff, lower straight-line targets that the
 * driver lifts-and-coasts to). A pedal cap is only a light touch at the very bottom of the range.
 */
export const throttleCapFor = (mult: number): number => clamp(0.85 + 0.15 * ((mult - 0.5) / 0.12), 0.85, 1);

/** Speed at which lateral capability equals v²·k. */
export const cornerSpeed = (k: number, grip = 1): number => {
  k = Math.abs(k);
  if (k < 1e-5) return V_TOP;
  const denom = k - GRAVITY * grip * LAT_DF;
  const vDf = denom > 1e-6 ? Math.sqrt((LAT_LOW * GRAVITY * grip) / denom) : V_TOP;
  const vCap = Math.sqrt((LAT_CAP * GRAVITY * grip) / k);
  return Math.min(vDf, vCap, V_TOP);
};

/** Absolute grip of a compound on a track of given wetness (a new sport tyre on a dry track = 1). */
export const compoundGrip = (compound: TyreCompound, wetness: number): number => {
  const w = clamp(wetness, 0, 1);
  switch (compound) {
    case 'intermediate':
      return 0.9 - 0.3 * Math.abs(w - 0.5);
    case 'wet':
      return 0.6 + 0.3 * smoothstep(0.2, 0.75, w);
    default:
      return TYRE_DATA[compound].grip * (1 - 0.45 * w);
  }
};

/** Grip retained at a given wear level (with a cliff near the end). */
export const wearGrip = (wear: number): number => {
  const w = clamp(wear, 0, 1);
  return 1 - 0.1 * w * w - (w > 0.85 ? (w - 0.85) * 1.6 : 0);
};

export const isSlick = (c: TyreCompound): boolean => c === 'soft' || c === 'medium' || c === 'hard';

/** Pace multipliers bite hardest in slow corners; fast corners keep roughly half the deficit, straights none. */
export const paceMultEff = (vCorner: number, mult: number): number => lerp(mult, 1, 0.55 * smoothstep(0.64 * V_TOP, V_TOP, vCorner));
