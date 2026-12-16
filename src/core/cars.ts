/**
 * Car specifications. Every car on the grid is described by one CarSpec; physics, AI, audio, visuals and UI all read
 * the same numbers, so "what the car does" is always explained by "what the car is".
 *
 * Units: SI (m, kg, N, N·m, rad) unless a field says otherwise. Names and makers are fictional.
 */

export type DriveLayout = 'FF' | 'FR' | '4WD' | 'MR';
export type BodyStyle = 'hatch' | 'notch' | 'coupe' | 'fastback' | 'sedan' | 'wedge';
export type EngineConfig = 'I4' | 'F4' | 'V6' | 'V8' | 'R2';
export type GearboxType = 'H' | 'SEQ' | 'DCT';

export interface TurboSpec {
  /** rpm where the turbine starts to make boost and where it reaches full boost (at full throttle). */
  spoolStart: number;
  spoolFull: number;
  /** Time constants (s) for boost building and collapsing. */
  lagUp: number;
  lagDown: number;
  /** Fraction of the full-boost torque the engine makes with no boost at all. */
  offBoost: number;
}

export interface EngineSound {
  /** Relative level of the exhaust fundamental vs the intake/induction layer (0..1). */
  exhaust: number;
  intake: number;
  /** High-rpm rasp / metallic edge (0..1). */
  rasp: number;
  /** Half-order rumble from unequal exhaust pulses (flat-four, cross-plane V8). 0 = perfectly even. */
  rumble: number;
  /** Turbo whistle level and whether a blow-off valve chirps on lift / shift. */
  turbo: number;
  blowOff: boolean;
  /** Low-pass corner of the exhaust at idle and at the limiter (Hz). */
  toneLow: number;
  toneHigh: number;
}

export interface EngineSpec {
  label: string;
  config: EngineConfig;
  /** Cylinders (for a rotary: combustion pulses per shaft revolution × 2, so a twin-rotor counts as 4). */
  cylinders: number;
  displacementL: number;
  aspiration: 'NA' | 'Turbo';
  idle: number;
  limiter: number;
  /** Crank + flywheel + clutch inertia (kg·m²). Light flywheels rev fast and make downshifts bite. */
  inertia: number;
  /** [rpm, N·m] at full throttle (and full boost for turbo engines). */
  curve: ReadonlyArray<readonly [number, number]>;
  /** Closed-throttle drag at the crank: base + perRpm × rpm (N·m). */
  brakeBase: number;
  brakePerRpm: number;
  turbo?: TurboSpec;
  /** kg/s of fuel at full throttle near the limiter. */
  fuelRate: number;
  sound: EngineSound;
}

export interface GearboxSpec {
  label: string;
  type: GearboxType;
  ratios: readonly number[];
  final: number;
  /** Torque interruption per shift (s). */
  shiftTime: number;
  /** 0..1: how well revs are matched on a downshift. Low values kick the driven wheels (shift-lock). */
  revMatch: number;
}

export interface CarSpec {
  id: string;
  name: string;
  /** Three-letter code for timing screens. */
  code: string;
  tagline: string;
  layout: DriveLayout;
  body: BodyStyle;
  year: number;

  length: number;
  width: number;
  height: number;
  wheelbase: number;
  frontTrackHalf: number;
  rearTrackHalf: number;
  wheelRadius: number;
  frontTyreWidth: number;
  rearTyreWidth: number;
  rideHeight: number;

  /** Kerb mass plus driver, without fuel. */
  mass: number;
  /** Fuel on board at the start of a sprint race (kg). */
  fuel: number;
  /** Static share of the weight on the front axle (0..1). */
  frontWeight: number;
  cgHeight: number;
  /** Multiplier on the box inertia: mid-engined cars carry their mass near the centre and rotate eagerly. */
  inertiaScale: number;

  /** Share of drive torque sent to the front axle: 0 = rear drive, 1 = front drive. */
  frontDrive: number;
  /** Viscous limited-slip coupling per axle (N·m per rad/s of left-right wheel speed difference). */
  diffLockF: number;
  diffLockR: number;

  engine: EngineSpec;
  gearbox: GearboxSpec;

  susp: {
    springF: number;
    springR: number;
    bumpF: number;
    reboundF: number;
    bumpR: number;
    reboundR: number;
    arbF: number;
    arbR: number;
    /** Compression from static to the bump stop (m). tuning.ts defaults to 0.085 (a track car) when absent. */
    bumpStopTravel?: number;
    /** Extension from static before the wheel hangs free (m); default 0.11. */
    maxDroop?: number;
    /** Total compression allowed, bump stop included (m); default 0.16. */
    maxTravel?: number;
  };
  tyre: {
    /** Peak friction coefficient at the reference load. */
    mu: number;
    muFront: number;
    muRear: number;
    /** Slip angle of peak lateral grip (degrees). Wider = more progressive, easier to hold a slide. */
    peakSlipDeg: number;
  };
  /** N per (m/s)²: drag, downforce and the front share of the downforce. */
  aero: { cd: number; cl: number; frontShare: number };
  /** Per-wheel brake torque limits (N·m). */
  brakes: { torqueF: number; torqueR: number };
  /** Maximum road-wheel steering angle (rad). */
  steerLock: number;
  /** How much angle the drift pilot will carry in this car, as a share of the full ask (drivetrain and balance decide). */
  slide?: number;
}

const I4_NA_16: EngineSpec = {
  label: '1.6 L 直四 自然吸气 赛用',
  config: 'I4',
  cylinders: 4,
  displacementL: 1.6,
  aspiration: 'NA',
  idle: 950,
  limiter: 8600,
  inertia: 0.085,
  curve: [
    [1000, 114],
    [2000, 130],
    [3000, 141],
    [4000, 150],
    [5000, 155],
    [5600, 161],
    [6000, 169],
    [7000, 175],
    [7500, 176],
    [8200, 174],
    [8600, 165],
    [9000, 130],
  ],
  brakeBase: 9,
  brakePerRpm: 0.0046,
  fuelRate: 0.0105,
  sound: { exhaust: 0.8, intake: 0.9, rasp: 0.75, rumble: 0.0, turbo: 0, blowOff: false, toneLow: 420, toneHigh: 5200 },
};

const I4_TURBO_20: EngineSpec = {
  label: '2.0 L 直四 涡轮增压 拉力规格',
  config: 'I4',
  cylinders: 4,
  displacementL: 2.0,
  aspiration: 'Turbo',
  idle: 900,
  limiter: 7400,
  inertia: 0.115,
  curve: [
    [1000, 216],
    [2000, 334],
    [3000, 432],
    [3600, 475],
    [4000, 482],
    [5000, 475],
    [5600, 461],
    [6400, 396],
    [7000, 338],
    [7400, 288],
    [7800, 216],
  ],
  brakeBase: 11,
  brakePerRpm: 0.0052,
  turbo: { spoolStart: 2300, spoolFull: 3700, lagUp: 0.55, lagDown: 0.28, offBoost: 0.5 },
  fuelRate: 0.0165,
  sound: { exhaust: 1.0, intake: 0.45, rasp: 0.45, rumble: 0.0, turbo: 0.9, blowOff: true, toneLow: 330, toneHigh: 3600 },
};

const F4_TURBO_20: EngineSpec = {
  label: '2.0 L 水平对置四缸 涡轮增压 拉力规格',
  config: 'F4',
  cylinders: 4,
  displacementL: 2.0,
  aspiration: 'Turbo',
  idle: 850,
  limiter: 7600,
  inertia: 0.125,
  curve: [
    [1000, 200],
    [2000, 312],
    [2800, 425],
    [3400, 500],
    [4000, 509],
    [5000, 488],
    [6000, 438],
    [6500, 402],
    [7000, 360],
    [7600, 300],
    [8000, 212],
  ],
  brakeBase: 12,
  brakePerRpm: 0.0055,
  turbo: { spoolStart: 2400, spoolFull: 3600, lagUp: 0.6, lagDown: 0.3, offBoost: 0.5 },
  fuelRate: 0.0185,
  sound: { exhaust: 1.0, intake: 0.4, rasp: 0.3, rumble: 0.85, turbo: 0.75, blowOff: true, toneLow: 280, toneHigh: 3000 },
};

const V6_NA_32: EngineSpec = {
  label: '3.2 L V6 自然吸气 赛用',
  config: 'V6',
  cylinders: 6,
  displacementL: 3.2,
  aspiration: 'NA',
  idle: 900,
  limiter: 8300,
  inertia: 0.125,
  curve: [
    [1000, 250],
    [2000, 286],
    [3000, 312],
    [4000, 333],
    [5000, 352],
    [5500, 362],
    [6500, 357],
    [7300, 345],
    [7800, 321],
    [8300, 276],
    [8700, 202],
  ],
  brakeBase: 14,
  brakePerRpm: 0.006,
  fuelRate: 0.019,
  sound: { exhaust: 0.9, intake: 1.0, rasp: 0.9, rumble: 0.1, turbo: 0, blowOff: false, toneLow: 380, toneHigh: 6000 },
};

const I4_NA_16_LIGHT: EngineSpec = {
  label: '1.6 L 直四 自然吸气 赛用',
  config: 'I4',
  cylinders: 4,
  displacementL: 1.6,
  aspiration: 'NA',
  idle: 950,
  limiter: 8000,
  inertia: 0.075,
  curve: [
    [1000, 110],
    [2000, 130],
    [3000, 145],
    [4000, 160],
    [5000, 172],
    [5600, 176],
    [6500, 174],
    [7400, 165],
    [8000, 148],
    [8400, 116],
  ],
  brakeBase: 9,
  brakePerRpm: 0.0045,
  fuelRate: 0.0088,
  sound: { exhaust: 0.7, intake: 1.0, rasp: 0.6, rumble: 0.0, turbo: 0, blowOff: false, toneLow: 450, toneHigh: 5600 },
};

const R2_TURBO_13: EngineSpec = {
  label: '1.3 L 双转子 涡轮增压 拉力规格',
  config: 'R2',
  cylinders: 4,
  displacementL: 1.3,
  aspiration: 'Turbo',
  idle: 1000,
  limiter: 8800,
  inertia: 0.07,
  curve: [
    [1000, 139],
    [2000, 185],
    [3000, 231],
    [4000, 289],
    [5000, 335],
    [5500, 346],
    [6500, 341],
    [7500, 312],
    [8200, 277],
    [8800, 231],
    [9200, 173],
  ],
  // A rotary has almost no engine braking: lifting barely slows it.
  brakeBase: 5,
  brakePerRpm: 0.002,
  turbo: { spoolStart: 3200, spoolFull: 4800, lagUp: 0.45, lagDown: 0.25, offBoost: 0.6 },
  fuelRate: 0.021,
  sound: { exhaust: 1.0, intake: 0.7, rasp: 1.0, rumble: 0.25, turbo: 0.6, blowOff: true, toneLow: 520, toneHigh: 7000 },
};

export const CAR_SPECS: CarSpec[] = [
  {
    id: 'shanque',
    name: '山雀 16',
    code: 'SQ',
    tagline: '轻、前驱、8600 转。没有扭矩，全靠带速过弯。',
    layout: 'FF',
    body: 'hatch',
    year: 1998,
    length: 3.92,
    width: 1.7,
    height: 1.36,
    wheelbase: 2.48,
    frontTrackHalf: 0.74,
    rearTrackHalf: 0.735,
    wheelRadius: 0.298,
    frontTyreWidth: 0.2,
    rearTyreWidth: 0.2,
    rideHeight: 0.2,
    mass: 1010,
    fuel: 22,
    frontWeight: 0.62,
    cgHeight: 0.47,
    inertiaScale: 0.84,
    frontDrive: 1,
    diffLockF: 26,
    diffLockR: 0,
    engine: I4_NA_16,
    gearbox: { label: '6 挡序列式', type: 'SEQ', ratios: [3.383, 2.5, 1.983, 1.643, 1.403, 1.211], final: 4.2, shiftTime: 0.12, revMatch: 0.6 },
    susp: { springF: 29_000, springR: 22_000, bumpF: 2170, reboundF: 2650, bumpR: 1430, reboundR: 1750, arbF: 15_000, arbR: 17_000, bumpStopTravel: 0.11, maxDroop: 0.13, maxTravel: 0.185 },
    tyre: { mu: 1.3, muFront: 1.0, muRear: 0.99, peakSlipDeg: 9 },
    aero: { cd: 0.386, cl: 0.02, frontShare: 0.4 },
    brakes: { torqueF: 1700, torqueR: 620 },
    steerLock: 0.58,
    slide: 0.74,
  },
  {
    id: 'zhiyuan',
    name: '纸鸢 16',
    code: 'ZY',
    tagline: '全场最轻、马力最小的后驱。抓地不高，角度随手就来。',
    layout: 'FR',
    body: 'notch',
    year: 1986,
    length: 4.2,
    width: 1.63,
    height: 1.33,
    wheelbase: 2.4,
    frontTrackHalf: 0.68,
    rearTrackHalf: 0.675,
    wheelRadius: 0.289,
    frontTyreWidth: 0.185,
    rearTyreWidth: 0.185,
    rideHeight: 0.2,
    mass: 940,
    fuel: 20,
    frontWeight: 0.53,
    cgHeight: 0.45,
    inertiaScale: 0.8,
    frontDrive: 0,
    diffLockF: 0,
    diffLockR: 90,
    engine: I4_NA_16_LIGHT,
    gearbox: { label: '5 挡手动 短齿比', type: 'H', ratios: [2.896, 2.068, 1.609, 1.316, 1.09], final: 4.3, shiftTime: 0.2, revMatch: 0.5 },
    susp: { springF: 24_000, springR: 22_000, bumpF: 1710, reboundF: 2090, bumpR: 1520, reboundR: 1860, arbF: 13_000, arbR: 7_000, bumpStopTravel: 0.11, maxDroop: 0.13, maxTravel: 0.185 },
    tyre: { mu: 1.25, muFront: 1.0, muRear: 1.0, peakSlipDeg: 10 },
    aero: { cd: 0.406, cl: 0.0, frontShare: 0.4 },
    brakes: { torqueF: 1500, torqueR: 650 },
    steerLock: 0.7,
    slide: 1.06,
  },
  {
    id: 'jifeng',
    name: '疾风 20T',
    code: 'JF',
    tagline: '后驱涡轮。迟滞之后是一脚踹，降挡不补油车尾就出去。',
    layout: 'FR',
    body: 'coupe',
    year: 1999,
    length: 4.45,
    width: 1.73,
    height: 1.29,
    wheelbase: 2.53,
    frontTrackHalf: 0.74,
    rearTrackHalf: 0.735,
    wheelRadius: 0.317,
    frontTyreWidth: 0.225,
    rearTyreWidth: 0.235,
    rideHeight: 0.2,
    mass: 1230,
    fuel: 26,
    frontWeight: 0.53,
    cgHeight: 0.46,
    inertiaScale: 0.82,
    frontDrive: 0,
    diffLockF: 0,
    diffLockR: 85,
    engine: I4_TURBO_20,
    gearbox: { label: '6 挡序列式', type: 'SEQ', ratios: [2.915, 2.157, 1.712, 1.438, 1.233, 1.078], final: 4.1, shiftTime: 0.1, revMatch: 0.4 },
    susp: { springF: 26_000, springR: 27_000, bumpF: 2060, reboundF: 2520, bumpR: 1970, reboundR: 2400, arbF: 18_000, arbR: 10_000, bumpStopTravel: 0.11, maxDroop: 0.13, maxTravel: 0.185 },
    tyre: { mu: 1.32, muFront: 1.0, muRear: 1.0, peakSlipDeg: 9 },
    aero: { cd: 0.365, cl: 0.06, frontShare: 0.4 },
    brakes: { torqueF: 1900, torqueR: 900 },
    steerLock: 0.68,
    slide: 1,
  },
  {
    id: 'fengniao',
    name: '蜂鸟 RE',
    code: 'FN',
    tagline: '双转子。8800 转才是它的声音，松油几乎没有拖拽，全靠刹车。',
    layout: 'FR',
    body: 'fastback',
    year: 1996,
    length: 4.29,
    width: 1.76,
    height: 1.23,
    wheelbase: 2.43,
    frontTrackHalf: 0.73,
    rearTrackHalf: 0.73,
    wheelRadius: 0.316,
    frontTyreWidth: 0.225,
    rearTyreWidth: 0.245,
    rideHeight: 0.2,
    mass: 1200,
    fuel: 26,
    frontWeight: 0.5,
    cgHeight: 0.43,
    inertiaScale: 0.74,
    frontDrive: 0,
    diffLockF: 0,
    diffLockR: 70,
    engine: R2_TURBO_13,
    gearbox: { label: '5 挡序列式', type: 'SEQ', ratios: [3.196, 2.324, 1.826, 1.487, 1.241], final: 4.1, shiftTime: 0.1, revMatch: 0.75 },
    susp: { springF: 27_000, springR: 28_000, bumpF: 2050, reboundF: 2510, bumpR: 2090, reboundR: 2560, arbF: 18_000, arbR: 10_000, bumpStopTravel: 0.11, maxDroop: 0.13, maxTravel: 0.185 },
    tyre: { mu: 1.36, muFront: 1.0, muRear: 1.02, peakSlipDeg: 8.5 },
    aero: { cd: 0.35, cl: 0.14, frontShare: 0.42 },
    brakes: { torqueF: 1950, torqueR: 950 },
    steerLock: 0.62,
    slide: 1.08,
  },
  {
    id: 'xuexian',
    name: '雪线 4T',
    code: 'XX',
    tagline: '四驱对置涡轮。起步和出弯谁都抢不过，重，推头。',
    layout: '4WD',
    body: 'sedan',
    year: 2004,
    length: 4.47,
    width: 1.74,
    height: 1.43,
    wheelbase: 2.54,
    frontTrackHalf: 0.745,
    rearTrackHalf: 0.75,
    wheelRadius: 0.327,
    frontTyreWidth: 0.235,
    rearTyreWidth: 0.235,
    rideHeight: 0.2,
    mass: 1300,
    fuel: 30,
    frontWeight: 0.59,
    cgHeight: 0.48,
    inertiaScale: 0.84,
    frontDrive: 0.41,
    diffLockF: 30,
    diffLockR: 60,
    engine: F4_TURBO_20,
    gearbox: { label: '6 挡序列式', type: 'SEQ', ratios: [3.253, 2.39, 1.904, 1.583, 1.354, 1.183], final: 4.0, shiftTime: 0.1, revMatch: 0.6 },
    susp: { springF: 32_000, springR: 28_000, bumpF: 2650, reboundF: 3240, bumpR: 2030, reboundR: 2480, arbF: 21_000, arbR: 13_000, bumpStopTravel: 0.11, maxDroop: 0.13, maxTravel: 0.185 },
    tyre: { mu: 1.32, muFront: 1.0, muRear: 1.0, peakSlipDeg: 8.5 },
    aero: { cd: 0.454, cl: 0.22, frontShare: 0.35 },
    brakes: { torqueF: 2350, torqueR: 1050 },
    steerLock: 0.56,
    slide: 0.86,
  },
  {
    id: 'chisun',
    name: '赤隼 V6',
    code: 'CS',
    tagline: '中置 V6。转向最利，抓地最高，越界也最不留情面。',
    layout: 'MR',
    body: 'wedge',
    year: 2002,
    length: 4.43,
    width: 1.81,
    height: 1.16,
    wheelbase: 2.53,
    frontTrackHalf: 0.755,
    rearTrackHalf: 0.765,
    wheelRadius: 0.322,
    frontTyreWidth: 0.215,
    rearTyreWidth: 0.255,
    rideHeight: 0.2,
    mass: 1180,
    fuel: 28,
    frontWeight: 0.42,
    cgHeight: 0.42,
    inertiaScale: 0.62,
    frontDrive: 0,
    diffLockF: 0,
    diffLockR: 55,
    engine: V6_NA_32,
    gearbox: { label: '6 挡序列式', type: 'SEQ', ratios: [3.229, 2.399, 1.908, 1.594, 1.369, 1.199], final: 4.0, shiftTime: 0.09, revMatch: 0.85 },
    susp: { springF: 24_000, springR: 32_000, bumpF: 1770, reboundF: 2160, bumpR: 2450, reboundR: 2990, arbF: 21_000, arbR: 11_000, bumpStopTravel: 0.11, maxDroop: 0.13, maxTravel: 0.185 },
    tyre: { mu: 1.4, muFront: 0.985, muRear: 1.04, peakSlipDeg: 8 },
    aero: { cd: 0.375, cl: 0.3, frontShare: 0.42 },
    brakes: { torqueF: 1800, torqueR: 1200 },
    steerLock: 0.54,
    slide: 0.94,
  },
];

export const CAR_SPEC_BY_ID: Record<string, CarSpec> = Object.fromEntries(CAR_SPECS.map((c) => [c.id, c]));

export const specOf = (carId: string | undefined): CarSpec => (carId && CAR_SPEC_BY_ID[carId]) || CAR_SPECS[0];

/** Overall ratio (engine rpm per wheel rpm) of gear 1..n. */
export const overallRatio = (spec: CarSpec, gear: number): number => spec.gearbox.ratios[Math.max(1, Math.min(spec.gearbox.ratios.length, gear)) - 1] * spec.gearbox.final;

/** Road speed (m/s) at a given rpm in gear 1..n. */
export const gearSpeed = (spec: CarSpec, gear: number, rpm: number): number => ((rpm * Math.PI) / 30 / overallRatio(spec, gear)) * spec.wheelRadius;

/** Full-throttle crank torque (N·m) at full boost. */
export const curveTorque = (spec: CarSpec, rpm: number): number => {
  const c = spec.engine.curve;
  if (rpm <= c[0][0]) return c[0][1];
  const n = c.length;
  if (rpm >= c[n - 1][0]) return c[n - 1][1];
  let i = 1;
  while (i < n - 1 && c[i][0] < rpm) i++;
  const u = (rpm - c[i - 1][0]) / (c[i][0] - c[i - 1][0]);
  return c[i - 1][1] + (c[i][1] - c[i - 1][1]) * u;
};

/** Peak power (kW) and the rpm it is made at. */
export const peakPower = (spec: CarSpec): { kw: number; rpm: number } => {
  let kw = 0;
  let at = spec.engine.idle;
  for (let rpm = spec.engine.idle; rpm <= spec.engine.limiter; rpm += 50) {
    const p = (curveTorque(spec, rpm) * rpm * Math.PI) / 30 / 1000;
    if (p > kw) {
      kw = p;
      at = rpm;
    }
  }
  return { kw, rpm: at };
};

/** Peak torque (N·m) and the rpm it is made at. */
export const peakTorque = (spec: CarSpec): { nm: number; rpm: number } => {
  let nm = 0;
  let at = spec.engine.idle;
  for (const [rpm, tq] of spec.engine.curve) {
    if (rpm <= spec.engine.limiter && tq > nm) {
      nm = tq;
      at = rpm;
    }
  }
  return { nm, rpm: at };
};
