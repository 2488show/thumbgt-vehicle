/**
 * Global constants shared by every module. Owned by Lead. Read-only for module agents.
 *
 * WORLD CONVENTIONS (memorise these):
 *  - Y is up. The world is built on the XZ plane. Units: metres, seconds, m/s, kg, N, radians.
 *  - Track centreline is a closed 3D spline travelled in the direction of racing (see core/track/TrackSpline.ts).
 *    `s` = arc-length distance along the centreline from the start/finish line, in [0, trackLength).
 *    `lateral` = signed offset from the centreline; POSITIVE = LEFT of the direction of travel.
 *    For a unit tangent T on the XZ plane the left vector is  L = (T.z, 0, -T.x).
 *  - Car LOCAL frame: +Z forward, +X left, +Y up. Car origin = centre of the wheelbase, on the ground contact
 *    plane at static ride height (so the chassis sits slightly above the origin, wheels centres at y = WHEEL_RADIUS).
 *    A car with identity quaternion faces +Z. yaw = Math.atan2(forward.x, forward.z).
 *  - Wheel indices: 0 = FL, 1 = FR, 2 = RL, 3 = RR.
 */

export const PHYSICS_DT = 1 / 120; // fixed physics step
export const MAX_PHYSICS_STEPS_PER_FRAME = 18;

export const GRAVITY = 9.81;

/**
 * 路面摩擦系数（相对干柏油）。轮胎纵向抓地和手感模型的转弯能力都乘它。归工作包甲（手感核心）。
 * 参考：柏油 1.0、压实砂石 0.68、泥 0.52、压实雪道（拉力钉胎）0.5、冰 0.3。键是 SurfaceType；表里没有的路面类型按 0.7 算。
 * 'gravel' 现在既是路边的砂石缓冲区也可当砂石路面用；'dirt'、'mud'、'snow'、'ice' 留给起伏试验路。
 */
export const SURFACE_FRICTION: Record<string, number> = {
  asphalt: 1.0,
  pit: 1.0,
  kerb: 0.95,
  runoff: 0.88,
  gravel: 0.68,
  dirt: 0.68,
  mud: 0.52,
  grass: 0.5,
  wall: 0.5,
  snow: 0.5,
  ice: 0.3,
};

export const surfaceFriction = (surface: string): number => SURFACE_FRICTION[surface] ?? 0.7;

/** Fixed-size grid. 20 cars: 10 teams x 2 drivers. */
export const GRID_SIZE = 20;

/**
 * Generic road-car dimensions (metres). Per-car numbers live in core/cars.ts (CarSpec); these are the fallbacks used by
 * modules that only need a typical size (cameras, particle emitters, AI spacing).
 */
export const CAR = {
  length: 4.3,
  width: 1.75,
  wheelbase: 2.52,
  /** Z of front/rear axle in car-local space (origin at centre of wheelbase). */
  frontAxleZ: 1.26,
  rearAxleZ: -1.26,
  /** Lateral (X) position of wheel centres. */
  frontTrackHalf: 0.745,
  rearTrackHalf: 0.745,
  wheelRadius: 0.315,
  frontTyreWidth: 0.22,
  rearTyreWidth: 0.235,
  /** Static ride height of the floor above ground. */
  rideHeight: 0.125,
  /** Height of the centre of gravity above ground. */
  cgHeight: 0.5,
  /** Typical mass without fuel (kg, includes driver). */
  dryMass: 1340,
  maxFuel: 30,
  /** Pit lane speed limit (m/s) = 60 km/h. */
  pitSpeedLimit: 60 / 3.6,
  /** Fallback gearbox / rev range; real values come from the car's spec via CarState.engine. */
  gears: 6,
  maxRpm: 8000,
  idleRpm: 900,
} as const;

/** Wheel local positions (x, y, z) at rest, index order FL, FR, RL, RR. */
export const WHEEL_LOCAL_POSITIONS: ReadonlyArray<readonly [number, number, number]> = [
  [CAR.frontTrackHalf, CAR.wheelRadius, CAR.frontAxleZ],
  [-CAR.frontTrackHalf, CAR.wheelRadius, CAR.frontAxleZ],
  [CAR.rearTrackHalf, CAR.wheelRadius, CAR.rearAxleZ],
  [-CAR.rearTrackHalf, CAR.wheelRadius, CAR.rearAxleZ],
];

/** Track geometry defaults (metres). Per-circuit definitions may override widths. */
export const TRACK = {
  defaultWidth: 13, // full asphalt width
  kerbWidth: 1.6,
  /** Default distance from track edge (outer edge of kerb) to barrier by theme. */
  runoffWidth: { street: 2.5, permanent: 14, desert: 18, forest: 10, coastal: 8, touge: 2.6, 'autumn-dirt': 2.6, 'alpine-snow': 2.6 } as Record<string, number>,
  /** Lateral distance of the pit lane centreline from the track centreline. */
  pitLaneOffset: 16,
  pitLaneWidth: 9,
  /** Spacing between pit boxes along the pit lane. */
  pitBoxSpacing: 8.5,
  /** Grid slot spacing (longitudinal, per row of 2) and lateral offset. */
  gridRowSpacing: 8,
  gridLateralOffset: 3.2,
  /** Spline is sampled every N metres for lookups. */
  sampleSpacing: 1.0,
} as const;

/** DRS activation rules. */
export const DRS = {
  /** Gap (seconds) to the car ahead at the detection line required to enable DRS. */
  detectionGap: 1.0,
  /** DRS is enabled for everyone after this many racing laps have started. */
  enabledFromLap: 3,
  dragReductionFactor: 0.82, // multiplier on drag while open
  downforceLossFactor: 0.88, // multiplier on rear downforce while open
} as const;

export const TYRE_COMPOUNDS = ['soft', 'medium', 'hard', 'intermediate', 'wet'] as const;
export type TyreCompound = (typeof TYRE_COMPOUNDS)[number];

/** Road tyre compounds (the keys are kept from the original data model: soft / medium / hard are the three dry choices). */
export const TYRE_DATA: Record<TyreCompound, { label: string; short: string; color: string; grip: number; wearRate: number; optimalTemp: number; wetGrip: number }> = {
  soft: { label: '半热熔', short: 'R', color: '#ff5a3c', grip: 1.06, wearRate: 1.7, optimalTemp: 88, wetGrip: 0.42 },
  medium: { label: '运动胎', short: 'S', color: '#ffd600', grip: 1.0, wearRate: 1.0, optimalTemp: 80, wetGrip: 0.5 },
  hard: { label: '街胎', short: 'T', color: '#f2f2f2', grip: 0.93, wearRate: 0.55, optimalTemp: 72, wetGrip: 0.6 },
  intermediate: { label: '半雨胎', short: 'I', color: '#3ad83a', grip: 0.88, wearRate: 0.9, optimalTemp: 62, wetGrip: 0.9 },
  wet: { label: '雨胎', short: 'W', color: '#2f7cff', grip: 0.82, wearRate: 0.8, optimalTemp: 52, wetGrip: 1.0 },
};

export const QUALITY_LEVELS = ['low', 'medium', 'high', 'ultra'] as const;
export type QualityLevel = (typeof QUALITY_LEVELS)[number];

export const POINTS_TABLE = [25, 18, 15, 12, 10, 8, 6, 4, 2, 1] as const;
export const FASTEST_LAP_POINT = 1;

export const SESSION_LIMITS = {
  practiceMinutes: 10,
  qualifyingMinutes: 8,
  /** Race laps are configurable in the UI; these are the bounds. */
  minRaceLaps: 3,
  maxRaceLaps: 70,
  defaultRaceLaps: 10,
} as const;

/** Timing thresholds used by RaceDirector and UI. */
export const TIMING = {
  pitStopBaseSeconds: 2.3,
  pitStopVarianceSeconds: 0.9,
  trackLimitsWheelsOff: 4, // all four wheels beyond the white line = off track
  trackLimitsStrikesBeforePenalty: 3,
  timePenaltySeconds: 5,
  lightsIntervalSeconds: 1.0,
  lightsHoldMin: 0.6,
  lightsHoldMax: 2.6,
} as const;
