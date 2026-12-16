/**
 * Physics tuning. Everything a car *is* comes from its CarSpec (core/cars.ts); `buildTune` turns a spec into the
 * constant tables the simulation reads every step. Things that are the same for every car (collision response,
 * kerb shape, slipstream geometry) stay module constants.
 * Units: SI (m, s, kg, N, rad) unless stated.
 */
import { GRAVITY } from '../core/constants';
import { peakPower, type CarSpec } from '../core/cars';
import { DEG2RAD } from '../core/math';

export const SUBSTEPS = 2;

export interface CarTune {
  spec: CarSpec;
  /** Wheel radius. */
  R: number;
  wheelbase: number;
  frontAxleZ: number;
  rearAxleZ: number;
  frontTrackHalf: number;
  /** Wheel hard points at rest in the car frame (x left, y up, z forward), order FL FR RL RR. */
  wl: [number, number, number][];
  comHeight: number;
  /** Longitudinal offset of the centre of mass from the centre of the wheelbase (+ = forward). */
  comZ: number;
  rideHeight: number;
  halfLength: number;
  halfWidth: number;
  box: { w: number; h: number; l: number };
  inertiaScale: number;
  /** Floor corners for scrape checks: [x, z, nearest wheel index]. */
  floor: [number, number, number][];

  gears: number;
  /** Overall ratios (engine rpm per wheel rpm) for gears 1..n. */
  ratios: number[];
  rpmPts: number[];
  tqPts: number[];
  /** Auto-gearbox tables indexed by gear (1..n): upshift above upRpm[g], downshift below downRpm[g]. */
  upRpm: number[];
  downRpm: number[];
  /** The 2→1 downshift point for a driver without traction control (see buildTune). */
  crawlDown2: number;
  frontDrive: number;
  rearDrive: number;
  /** Share of the asked drift angle this car carries. */
  slide: number;
  /** Feel model, per car: multipliers on the model's pull, top speed, cornering and quickness of the nose. */
  arcThrust: number;
  arcTop: number;
  arcGrip: number;
  arcTurn: number;
  diffLockF: number;
  diffLockR: number;
  centreLock: number;

  SUSP: {
    springF: number;
    springR: number;
    progressive: number;
    bumpF: number;
    reboundF: number;
    bumpR: number;
    reboundR: number;
    arbF: number;
    arbR: number;
    bumpStopTravel: number;
    bumpStopK: number;
    maxDroop: number;
    maxTravel: number;
    frontShare: number;
    bottomingClearance: number;
    plankK: number;
    plankC: number;
  };
  TYRE: {
    muPeak: number;
    muAxle: number[];
    loadRef: number;
    loadSens: number;
    kappaPeak: number;
    tanAlphaPeak: number;
    vLow: number;
    inertiaF: number;
    inertiaR: number;
    heatPerJoule: number;
    rollHeat: number;
    coolBase: number;
    coolSpeed: number;
    wearPerJoule: number;
    startTemp: number;
  };
  AERO: { cl: number; frontShare: number; cd: number; dragHeight: number; bottomingDrag: number };
  BRAKES: { torqueF: number; torqueR: number; absTarget: number; absRelease: number; handbrake: number };
  ENGINE: {
    idle: number;
    limiter: number;
    shiftTime: number;
    revMatch: number;
    autoHold: number;
    inertia: number;
    drivelineEff: number;
    engineBrakeBase: number;
    engineBrakePerRpm: number;
    fuelRate: number;
    launchRpm: number;
    revUpRate: number;
    revDownRate: number;
    /** Highest rpm a downshift may land on. */
    downshiftMaxRpm: number;
    turbo: { spoolStart: number; spoolFull: number; lagUp: number; lagDown: number; offBoost: number } | null;
  };
  STEER: {
    lockRest: number;
    lockHighSpeed: number;
    lockFixed: number;
    /** Commanded front slip-angle range at speed when the steering self-aligns. */
    slipLock: number;
    /** tan of the tyre's peak slip angle (steering reach is expressed in multiples of it). */
    tanPeak: number;
    rate: number;
    alignRate: number;
    ackermann: number;
    counterSteerGain: number;
    counterSteerDeadband: number;
  };
  /** What the driver aids assume the car can do (g). */
  ASSIST: { latG: number; brakeG: number };
}

const DRIVELINE_EFF: Record<CarSpec['layout'], number> = { FF: 0.92, FR: 0.9, MR: 0.9, '4WD': 0.87 };

/**
 * What each car is like under the feel model. Power to weight decides how hard it pulls and how fast it goes;
 * weight and driven wheels decide how much it corners and how quickly the nose comes round.
 */
const feelOf = (spec: CarSpec): { arcThrust: number; arcTop: number; arcGrip: number; arcTurn: number } => {
  const pw = peakPower(spec).kw / spec.mass; // kW per kg: about 0.10 (small hatch) to 0.17 (mid-engined V6)
  const k = Math.max(0, Math.min(1, (pw - 0.1) / 0.075));
  const awd = spec.frontDrive > 0.05 && spec.frontDrive < 0.95;
  const fwd = spec.frontDrive >= 0.95;
  const light = Math.max(0, Math.min(1, (1400 - spec.mass) / 400));
  return {
    arcThrust: 0.72 + 0.56 * k,
    arcTop: 0.88 + 0.24 * k,
    arcGrip: 0.93 + 0.1 * light + (awd ? 0.06 : 0),
    arcTurn: (fwd ? 0.82 : awd ? 0.9 : 1) + 0.16 * light,
  };
};

/** Wheel thrust per N·m of crank torque is ratio / R; this is the full-boost thrust in a gear at a given rpm. */
const thrustAt = (rpmPts: number[], tqPts: number[], ratio: number, rpm: number): number => interp(rpmPts, tqPts, rpm) * ratio;

export const interp = (xs: number[], ys: number[], x: number): number => {
  if (x <= xs[0]) return ys[0];
  const n = xs.length;
  if (x >= xs[n - 1]) return ys[n - 1];
  let i = 1;
  while (i < n - 1 && xs[i] < x) i++;
  const u = (x - xs[i - 1]) / (xs[i] - xs[i - 1]);
  return ys[i - 1] + (ys[i] - ys[i - 1]) * u;
};

export const buildTune = (spec: CarSpec): CarTune => {
  const R = spec.wheelRadius;
  const L = spec.wheelbase;
  const frontAxleZ = L / 2;
  const rearAxleZ = -L / 2;
  const eng = spec.engine;
  const box = spec.gearbox;
  const ratios = box.ratios.map((r) => r * box.final);
  const rpmPts = eng.curve.map((p) => p[0]);
  const tqPts = eng.curve.map((p) => p[1]);
  const n = ratios.length;

  // Upshift where the next gear pushes harder; otherwise just before the limiter.
  const upRpm: number[] = new Array(n + 1).fill(eng.limiter - 120);
  const downRpm: number[] = new Array(n + 1).fill(0);
  for (let g = 1; g < n; g++) {
    let best = eng.limiter - 120;
    for (let rpm = eng.limiter - 120; rpm > eng.limiter * 0.6; rpm -= 50) {
      const next = (rpm * ratios[g]) / ratios[g - 1];
      if (thrustAt(rpmPts, tqPts, ratios[g], next) >= thrustAt(rpmPts, tqPts, ratios[g - 1], rpm)) best = rpm;
      else break;
    }
    upRpm[g] = best;
  }
  for (let g = 2; g <= n; g++) downRpm[g] = (0.84 * upRpm[g - 1] * ratios[g - 1]) / ratios[g - 2];

  const massRef = spec.mass + spec.fuel;
  // First gear is for getting away. Where it can push harder than the driven tyres can hold (every rear-drive car
  // here), a driver takes hairpins in second: the automatic box does the same and only drops to first near walking pace.
  const drivenShare = spec.frontDrive >= 1 ? spec.frontWeight : spec.frontDrive <= 0 ? 1 - spec.frontWeight : 1;
  const firstThrust = (Math.max(...eng.curve.map((p) => p[1])) * ratios[0]) / R;
  let crawlDown2 = downRpm[2] ?? 0;
  if (n >= 2 && firstThrust > 1.25 * spec.tyre.mu * massRef * GRAVITY * drivenShare) {
    const crawl = 24 / 3.6;
    crawlDown2 = Math.min(crawlDown2, ((crawl / R) * ratios[1] * 30) / Math.PI);
  }
  const peakTqRpm = rpmPts[tqPts.indexOf(Math.max(...tqPts))];

  return {
    spec,
    R,
    wheelbase: L,
    frontAxleZ,
    rearAxleZ,
    frontTrackHalf: spec.frontTrackHalf,
    wl: [
      [spec.frontTrackHalf, R, frontAxleZ],
      [-spec.frontTrackHalf, R, frontAxleZ],
      [spec.rearTrackHalf, R, rearAxleZ],
      [-spec.rearTrackHalf, R, rearAxleZ],
    ],
    comHeight: spec.cgHeight,
    comZ: (spec.frontWeight - 0.5) * L,
    rideHeight: spec.rideHeight,
    halfLength: spec.length / 2,
    halfWidth: spec.width / 2,
    box: { w: spec.width, h: spec.height, l: spec.length },
    inertiaScale: spec.inertiaScale,
    floor: [
      [spec.width * 0.4, spec.length * 0.42, 0],
      [-spec.width * 0.4, spec.length * 0.42, 1],
      [spec.width * 0.4, -spec.length * 0.42, 2],
      [-spec.width * 0.4, -spec.length * 0.42, 3],
    ],
    gears: n,
    ratios,
    rpmPts,
    tqPts,
    upRpm,
    downRpm,
    crawlDown2,
    frontDrive: spec.frontDrive,
    rearDrive: 1 - spec.frontDrive,
    slide: spec.slide ?? 1,
    ...feelOf(spec),
    diffLockF: spec.diffLockF,
    diffLockR: spec.diffLockR,
    centreLock: spec.frontDrive > 0 && spec.frontDrive < 1 ? 220 : 0,

    SUSP: {
      springF: spec.susp.springF,
      springR: spec.susp.springR,
      progressive: 60,
      bumpF: spec.susp.bumpF,
      reboundF: spec.susp.reboundF,
      bumpR: spec.susp.bumpR,
      reboundR: spec.susp.reboundR,
      arbF: spec.susp.arbF,
      arbR: spec.susp.arbR,
      bumpStopTravel: 0.085,
      bumpStopK: 500_000,
      maxDroop: 0.11,
      maxTravel: 0.16,
      frontShare: spec.frontWeight,
      bottomingClearance: 0.012,
      plankK: 400_000,
      plankC: 9_000,
    },
    TYRE: {
      muPeak: spec.tyre.mu,
      muAxle: [spec.tyre.muFront, spec.tyre.muFront, spec.tyre.muRear, spec.tyre.muRear],
      // Tyres are sized for the car: peak friction is quoted at the car's own static wheel load.
      loadRef: (massRef * GRAVITY) / 4,
      loadSens: 0.2,
      kappaPeak: 0.11,
      tanAlphaPeak: Math.tan(spec.tyre.peakSlipDeg * DEG2RAD),
      vLow: 2.5,
      inertiaF: 0.95 + spec.frontTyreWidth * 0.8,
      inertiaR: 0.95 + spec.rearTyreWidth * 0.8,
      // Surface-temperature model: responds within a corner or two, so a long slide costs grip right away.
      // (slip power is summed over the substeps, hence the factor of two in these two constants)
      heatPerJoule: 1 / 22_000,
      rollHeat: 1.4e-5,
      coolBase: 0.03,
      coolSpeed: 0.0006,
      wearPerJoule: 2.6e-8,
      startTemp: 74,
    },
    AERO: { cl: spec.aero.cl, frontShare: spec.aero.frontShare, cd: spec.aero.cd, dragHeight: 0.18, bottomingDrag: 600 },
    BRAKES: { torqueF: spec.brakes.torqueF, torqueR: spec.brakes.torqueR, absTarget: -0.12, absRelease: -0.2, handbrake: spec.brakes.torqueR * 2.2 },
    ENGINE: {
      idle: eng.idle,
      limiter: eng.limiter,
      shiftTime: box.shiftTime,
      revMatch: box.revMatch,
      autoHold: Math.max(0.3, box.shiftTime + 0.12),
      inertia: eng.inertia,
      drivelineEff: DRIVELINE_EFF[spec.layout],
      engineBrakeBase: eng.brakeBase,
      engineBrakePerRpm: eng.brakePerRpm,
      fuelRate: eng.fuelRate,
      // Slip the clutch a little below peak torque (and, for turbo engines, where the boost is already up).
      launchRpm: Math.max(eng.turbo ? eng.turbo.spoolFull + 300 : 0, Math.min(peakTqRpm * 0.8, eng.limiter * 0.7)),
      revUpRate: 1250 / eng.inertia,
      revDownRate: 600 / eng.inertia,
      downshiftMaxRpm: eng.limiter - 60,
      turbo: eng.turbo ? { ...eng.turbo } : null,
    },
    STEER: {
      lockRest: spec.steerLock,
      lockHighSpeed: 0.16,
      lockFixed: 0.44,
      slipLock: Math.atan(Math.tan(spec.tyre.peakSlipDeg * DEG2RAD) * 1.7),
      tanPeak: Math.tan(spec.tyre.peakSlipDeg * DEG2RAD),
      rate: 2.6,
      alignRate: 8,
      ackermann: 0.3,
      counterSteerGain: 0.7,
      counterSteerDeadband: 0.14,
    },
    // What the automatic foot plans with: the steady cornering the car reaches on a skidpad (≈0.82 μ), less a margin.
    ASSIST: { latG: spec.tyre.mu * 0.8, brakeG: spec.tyre.mu * 0.9 },
  };
};

/** Slipstream (drag reduction behind a car) and dirty air (front downforce lost following through corners). */
export const WAKE = {
  range: 52,
  /** Drag reduction right on the bumper. */
  max: 0.34,
  /** Wake half-width at the bumper and how much it widens per metre behind. */
  halfWidth: 1.15,
  spread: 0.028,
  dirtyAirTime: 1.0,
  dirtyAirMax: 0.3,
} as const;

export const COLLISION = {
  restitutionCar: 0.15,
  frictionCar: 0.5,
  restitutionWall: 0.1,
  frictionWall: 0.45,
  eventImpulse: 400,
  pairCooldown: 0.4,
  /** Δv (m/s) below which no damage is taken and Δv at which a part is destroyed. */
  // Damage is switched off for now: on a walled mountain road every touch would start a spiral of lost grip.
  damageMinDv: 999,
  damageFullDv: 1200,
} as const;

export const MISC = {
  resetGhostSeconds: 2,
  bottomingEventInterval: 0.5,
  lapLineWindow: 60,
  kerbHeight: 0.018,
  kerbAmplitude: 0.012,
  kerbWavelength: 0.8,
  gravelSink: 0.035,
  /** Forward-only cars reset themselves after this long stuck or pointing the wrong way (s). */
  stuckSeconds: 2.6,
} as const;
