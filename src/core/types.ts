/**
 * THE CONTRACT. Every module talks to every other module ONLY through the types in this file,
 * the `TrackSpline` class in core/track/TrackSpline.ts, the data in core/teams.ts, and the event bus in core/events.ts.
 *
 * Owned by Lead. Module agents: read-only. If you truly need a new field, add it to YOUR module's internal
 * state, or (last resort) add an OPTIONAL field here with a comment and tell the lead in your final report.
 *
 * See core/constants.ts for world conventions (Y-up, +Z forward car frame, positive lateral = left, wheel order FL FR RL RR).
 */
import type * as THREE from 'three';
import type { TyreCompound, QualityLevel } from './constants';
import type { TrackSpline } from './track/TrackSpline';

/* ────────────────────────────────────────────────────────────────────────────────────────────
 * Static data: teams, drivers, circuits
 * ──────────────────────────────────────────────────────────────────────────────────────────── */

export type LiveryStyle = 'solid' | 'split' | 'stripes' | 'gradient' | 'carbon' | 'chevron';

export interface TeamDef {
  id: string;
  name: string;
  /** 3-4 letter short code used in timing tower. */
  shortName: string;
  country: string;
  /** Hex colours (#rrggbb). */
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
  liveryStyle: LiveryStyle;
  engineSupplier: string;
  /** 0..1 relative performance factors. 1 = best on the grid. Physics scales power / downforce by these. */
  performance: { power: number; aero: number; reliability: number; pitCrew: number };
  /** Index into the pit lane boxes (0 = first box after pit entry). */
  pitBoxIndex: number;
  /** The car this entry drives: id of a CarSpec in core/cars.ts. */
  carId: string;
}

export interface DriverDef {
  id: string;
  name: string;
  /** 3-letter TLA (e.g. "VER"). */
  code: string;
  number: number;
  teamId: string;
  /** ISO-3166 alpha-2 country code. */
  country: string;
  /** Helmet colours: [base, secondary, accent]. */
  helmet: [string, string, string];
  /** 0..1 skills used by AI (and physics for tiny per-driver variance). */
  skill: { pace: number; consistency: number; aggression: number; racecraft: number; wet: number; defending: number };
  bio: string;
}

export type SurfaceType = 'asphalt' | 'kerb' | 'grass' | 'gravel' | 'runoff' | 'pit' | 'wall' | 'dirt' | 'mud' | 'snow' | 'ice';
/** Scenery biome of a stretch of a long multi-biome road (塞拉隆达). */
export type HighwayBiome = 'forest' | 'cliff' | 'meadow' | 'snow';
export type TrackTheme = 'permanent' | 'street' | 'desert' | 'forest' | 'coastal' | 'touge' | 'autumn-dirt' | 'snow';
/** Loose road kinds a rally stage can lay over its centreline. */
export type LooseSurface = 'dirt' | 'mud' | 'snow' | 'ice';
export type WeatherPreset = 'dry' | 'light-rain' | 'heavy-rain' | 'dynamic';

export interface TrackControlPoint {
  x: number;
  /** Elevation (metres). */
  y: number;
  z: number;
  /** Full asphalt width at this point (metres). Defaults to def.defaultWidth. Interpolated between points. */
  width?: number;
  /** Kerbs present on the left / right for the segment starting at this point. */
  kerbL?: boolean;
  kerbR?: boolean;
  /** Run-off surface beyond the kerb/edge for the segment starting at this point. Default from theme. */
  runoffL?: Exclude<SurfaceType, 'asphalt' | 'kerb' | 'pit' | 'wall'>;
  runoffR?: Exclude<SurfaceType, 'asphalt' | 'kerb' | 'pit' | 'wall'>;
  /** Distance from centreline to the barrier on each side (metres). Default from theme run-off width. */
  barrierL?: number;
  barrierR?: number;
  /** What stands beyond the verge on each side for the segment starting here (scenery only; physics ignores it). */
  sideL?: 'cliff' | 'rail' | 'trees' | 'open' | 'wall' | 'field';
  sideR?: 'cliff' | 'rail' | 'trees' | 'open' | 'wall' | 'field';
  /** Scenic biome for multi-biome long roads (scenery only; the road surface comes from looseZones). */
  biome?: HighwayBiome;
}

export interface TrackCorner {
  /** Control point index where the corner apex roughly is. */
  cp: number;
  name?: string;
}

export interface DrsZoneDef {
  detectionCp: number;
  startCp: number;
  endCp: number;
}

export interface TrackDefinition {
  id: string;
  name: string;
  /** e.g. "Silverbrook Grand Prix". */
  grandPrixName: string;
  country: string;
  location: string;
  /** Closed loop in direction of travel. Control point 0 is the start/finish line. Aim for 25-60 points. */
  controlPoints: TrackControlPoint[];
  defaultWidth: number;
  /** Control point indices where sector 1 and sector 2 END. Sector 3 ends at the S/F line. */
  sectorEndCps: [number, number];
  pitLane: {
    /** Control point where pit entry begins (should be on a straight approaching the S/F line). */
    entryCp: number;
    /** Control point where pit exit rejoins (shortly after the S/F line). */
    exitCp: number;
    /** Which side of the track the pit lane is on: +1 = left of travel, -1 = right. */
    side: 1 | -1;
  };
  drsZones: DrsZoneDef[];
  corners: TrackCorner[];
  /** Pole position side: +1 = left, -1 = right. */
  poleSide: 1 | -1;
  /** Default race distance in laps. */
  defaultLaps: number;
  /** Reference lap time (seconds) a top AI driver should achieve at 100% difficulty. */
  referenceLapTime: number;
  environment: {
    theme: TrackTheme;
    /** Hours 0-24, e.g. 14 = 2pm, 19.5 = sunset, 21 = night race. */
    timeOfDay: number;
    weather: WeatherPreset;
    /** Free-form hint for the renderer/track builder (e.g. "mediterranean harbour", "high desert dusk"). */
    vibe: string;
  };
  /** Short description shown in track select. */
  description: string;
  /** No pit lane on this course (the pitLane fields are then only placeholders). */
  noPit?: boolean;
  /** Flat ground: no rock cuts or drops beside the road, hills only in the distance. */
  flat?: boolean;
  /** Where the layout comes from (shown in the menu). */
  credit?: string;
  /** [戊] Spline sample spacing (m); finer than the default where the road has short bumps. */
  sampleSpacing?: number;
  /** [戊] Bumps, jumps and washboard laid on top of the control-point heights. */
  relief?: ReliefFeature[];
  /** [戊] Stretches of loose road (gravel), whole width or one side only. */
  looseZones?: LooseZone[];
  /**
   * Hand-placed boost strips (加速带), on top of the ones TrackSpline finds by itself on long straights. Driving into
   * one releases the drift charge stored over the corners before it.
   */
  boostZones?: { cp: number; at: number; len: number }[];
  /** A long road: streamed scenery in chunks, heading-up radar instead of the whole-course map. */
  longRoad?: boolean;
  /** Named places along the road (mountain passes, villages), at control points. */
  landmarks?: { cp: number; name: string; elevM?: number; biome?: HighwayBiome }[];
}

/** [戊] A feature in the road surface, placed at control point `cp` plus `at` metres, `len` metres long. */
export interface ReliefFeature {
  kind: 'hump' | 'kicker' | 'washboard' | 'crossfall' | 'sidebump';
  cp: number;
  at: number;
  len: number;
  /** Height (m). For crossfall: rise per metre to the left (+ = left side higher). */
  amp: number;
  /** sidebump: +1 left half of the road, −1 right half. washboard: wavelength (m). */
  side?: number;
}

/** [戊] Loose road from control point `cp` plus `at` metres, `len` metres long. side 0 = full width, ±1 = that half. */
export interface LooseZone {
  cp: number;
  at: number;
  len: number;
  side: 0 | 1 | -1;
  /** What the loose road is (default 'dirt'). Where zones overlap the one listed last wins (an ice patch inside snow). */
  surface?: LooseSurface;
}

/* ────────────────────────────────────────────────────────────────────────────────────────────
 * Session configuration & results
 * ──────────────────────────────────────────────────────────────────────────────────────────── */

export type GameMode = 'quick-race' | 'grand-prix' | 'time-trial' | 'endless';
export type SessionType = 'practice' | 'qualifying' | 'race';
export type GridOrderRule = 'performance' | 'random' | 'reverse' | 'qualifying';
/** 'front': only ease off for spinning FRONT driven wheels (keeps the steering alive, leaves rear wheelspin to the driver). */
export type TractionControlLevel = 'off' | 'front' | 'medium' | 'full';
export type RacingLineAssist = 'off' | 'corners' | 'full';

export interface Assists {
  tractionControl: TractionControlLevel;
  abs: boolean;
  autoGears: boolean;
  /** Speed-sensitive steering & counter-steer help. */
  steeringAssist: boolean;
  /** Auto-brake into corners (heavy). */
  brakingAssist: boolean;
  racingLine: RacingLineAssist;
  /** The throttle is held wide open by the car; the driver never touches a pedal. */
  autoThrottle?: boolean;
  /** No neutral and no reverse: the car only ever drives forward (reset instead of backing up). */
  forwardOnly?: boolean;
  /** With the braking assist: corner entry speed as a multiple of the grip-limited speed (1 = tidy, above 1 = arrives hot and slides). */
  entryHeat?: number;
  /**
   * The driver's hands and feet are automatic. The steering input is no longer a wheel position: it is the attitude
   * the player wants, as a rear slide angle from 0 (straight) to ±driftMax. A controller steers, counter-steers,
   * feathers the throttle and pulls the handbrake to put the car there and hold it.
   */
  driftPilot?: boolean;
  /** Rear slide angle (rad) asked for by a full input. */
  driftMax?: number;
  /** 0..1: a slide stores a push that is released when the car straightens, so the speed comes back quickly. */
  exitBoost?: number;
  /** 0..1: near the edge of the road and still heading out, a pull back towards the middle. */
  edgeHelp?: number;
  /**
   * Feel model. The path of the car is no longer the outcome of tyre forces: the nose follows the thumb, the
   * direction of travel follows the nose, and a slide costs a set amount of speed (see ARC in CarSim). Engine,
   * gearbox, suspension and body motion are still simulated; they are what the player sees and hears.
   */
  arcade?: boolean;
  /**
   * 辅助强度上限 0..1（默认 1 = 现状）。手感模型接管程度 arcBlend 被限制在 [0, assist] 之内：
   * 0 = 侧向力完全由轮胎给，手感模型的附加力（feelLat/feelTau/compAccel/helpAx 等）全为 0；1 = 不限制。
   * 只在 arcade 打开时有意义（不开 arcade 时 arcBlend 本来就是 0）。
   */
  assist?: number;
}

export interface SessionConfig {
  mode: GameMode;
  sessionType: SessionType;
  circuitId: string;
  /** Race laps (ignored for practice/qualifying which are time-limited). */
  laps: number;
  playerDriverId: string;
  /** 0..1 (0 = rookie, 1 = alien). */
  aiDifficulty: number;
  /** Number of AI cars (0..19). 19 = full grid. */
  aiCount: number;
  weather: WeatherPreset;
  /** Hours, or -1 to use the circuit default. */
  timeOfDay: number;
  assists: Assists;
  startingCompound: TyreCompound;
  gridOrder: GridOrderRule;
  /** Explicit grid (car driverIds in P1..Pn order) — used when gridOrder === 'qualifying'. */
  gridDriverIds?: string[];
  /** Enable random mechanical failures / crashes for AI. */
  randomEvents: boolean;
  /** 'street': no DRS, pit stops, flags, safety car or penalties. */
  rules?: 'street';
}

export type EntryStatus = 'racing' | 'finished' | 'retired' | 'dnf' | 'dsq';

export interface ResultRow {
  position: number;
  carId: number;
  driverId: string;
  teamId: string;
  status: EntryStatus;
  laps: number;
  /** Total race time / best lap for qualifying (seconds). */
  time: number;
  gap: number;
  lapsBehind: number;
  bestLap: number;
  pitStops: number;
  penaltySeconds: number;
  points: number;
  fastestLap: boolean;
  /** Positions gained (+) or lost (-) vs the grid. */
  positionChange: number;
}

export interface SessionResults {
  sessionType: SessionType;
  circuitId: string;
  classification: ResultRow[];
  fastestLap: { carId: number; driverId: string; time: number } | null;
  playerCarId: number;
  /** Player finishing position (1-based). */
  playerPosition: number;
  /** Grid order for the following race (driverIds in P1..Pn order) — set after qualifying. */
  gridDriverIds: string[];
}

/* ────────────────────────────────────────────────────────────────────────────────────────────
 * Live simulation state: cars (owned + mutated in place by physics), race (owned by race director)
 * ──────────────────────────────────────────────────────────────────────────────────────────── */

/**
 * Per-step driver commands. Produced by InputSystem (player) and AIDrivers (AI), consumed by physics.
 * Booleans marked EDGE are pulses that must be true for exactly one physics step.
 */
export interface DriverInput {
  /** -1..1. POSITIVE = steer LEFT (consistent with +lateral = left and +yaw rate = turning left). */
  steer: number;
  /** 0..1 */
  throttle: number;
  /** 0..1 */
  brake: number;
  /** EDGE: shift up / down this step. Ignored when Assists.autoGears is on. */
  gearUp: boolean;
  gearDown: boolean;
  /** EDGE: player asks to be reset onto the track. */
  reset: boolean;
  /** Hold: handbrake (rear brakes on, clutch out). */
  handbrake?: boolean;
}

export interface WheelState {
  /** World position of the wheel centre (physics writes every step). */
  worldPos: THREE.Vector3;
  /** Suspension compression in metres from rest (+ = compressed). Range roughly -0.03 .. 0.08. */
  suspensionTravel: number;
  /** Accumulated rotation about the axle (radians). Visuals apply directly. */
  spinAngle: number;
  /** Angular speed (rad/s). */
  spinRate: number;
  /** Steering angle (radians, + = left) — non-zero only for wheels 0 and 1. */
  steerAngle: number;
  /** Longitudinal slip ratio (-1..1+) and lateral slip angle (radians). */
  slipRatio: number;
  slipAngle: number;
  /** Combined slip magnitude 0..1+ (1 ≈ peak grip, >1 sliding). Drive smoke / squeal from this. */
  slip: number;
  /** Vertical load (N). 0 when airborne. */
  load: number;
  contact: boolean;
  surface: SurfaceType;
  /** °C */
  temp: number;
  /** 0 = new, 1 = destroyed. */
  wear: number;
  locked: boolean;
  spinning: boolean;
}

export interface CarState {
  id: number;
  driverId: string;
  teamId: string;
  isPlayer: boolean;
  /** Pose: origin at centre of wheelbase on the ground plane; local +Z forward. */
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  velocity: THREE.Vector3;
  angularVelocity: THREE.Vector3;
  /** Forward speed (m/s, signed) and absolute speed. */
  speed: number;
  speedAbs: number;
  /** Acceleration in car-local frame (m/s²): x lateral (+left), y vertical, z longitudinal. For g-force UI, camera shake, audio. */
  localAccel: THREE.Vector3;
  wheels: [WheelState, WheelState, WheelState, WheelState];
  engine: {
    rpm: number;
    /** 0 = neutral, 1..8 forward, -1 reverse. */
    gear: number;
    throttle: number;
    brake: number;
    steer: number;
    /** True while bouncing off the rev limiter. */
    limiter: boolean;
    /** kW being delivered right now. */
    powerKw: number;
    /** 0..1 engine health. */
    health: number;
    /** Rev range and gear count of this car (static, from its CarSpec). */
    idleRpm: number;
    maxRpm: number;
    gears: number;
    /** 0..1 turbo boost (always 0 for naturally aspirated engines). */
    boost: number;
    /** Gear the driver has asked for; differs from `gear` while a downshift waits for the revs to fit. */
    targetGear: number;
    /** True while the car brakes by itself to make a queued downshift (or a corner, with the braking assist) possible. */
    autoBrake: boolean;
    /** True while the handbrake is on. */
    handbrake: boolean;
    /** 0..1 while the push out of a finished slide is on (see Assists.exitBoost). */
    exitBoost?: number;
    /** 0..1: how full the push is while a slide is charging it. */
    driftCharge?: number;
  };
  /** Air the car is running in: 0..1 drag reduction from a car ahead and 0..1 front downforce loss. */
  aero: { slipstream: number; dirtyAir: number };
  /** Id of the CarSpec this car is built from. */
  specId: string;
  /** kg of fuel remaining. */
  fuel: number;
  tyres: {
    compound: TyreCompound;
    /** Laps on this set. */
    age: number;
    /** 0..1 average wear. */
    wear: number;
    /** Effective grip multiplier (temperature × wear × compound). */
    gripFactor: number;
  };
  damage: {
    /** 0 = pristine .. 1 = destroyed. */
    frontWing: number;
    rearWing: number;
    floor: number;
    suspension: [number, number, number, number];
    total: number;
  };
  track: {
    /** Arc length along the centreline [0, length). */
    s: number;
    /** Signed lateral offset (+ left). */
    lateral: number;
    /** Laps started (0 on the grid; increments each time the S/F line is crossed forward). */
    lap: number;
    /** Total progress in metres = lap * length + s (monotonic while driving forward). */
    progress: number;
    /** 0, 1 or 2. */
    sector: number;
    /** Surface under the car centre. */
    surface: SurfaceType;
    /** Number of wheels beyond the track edge (asphalt+kerb). 4 = off track. */
    wheelsOff: number;
    /** True when travelling in the pit lane corridor. */
    inPitLane: boolean;
    /** Signed speed along the track direction (m/s). Negative = going backwards. */
    forwardSpeed: number;
  };
  /** Physics flags. */
  chassis: {
    /** 0..1 floor scraping intensity this step (sparks!). */
    bottoming: number;
    airborne: boolean;
    /** Frozen in place (grid, pit stop, replay). */
    held: boolean;
    /** 0..1 kerb vibration intensity. */
    kerbRumble: number;
  };
  /** Set by physics when it detects a collision this step (cleared next step). */
  collision: { active: boolean; impulse: number; withCar: number; point: THREE.Vector3; normal: THREE.Vector3 };
  status: EntryStatus;
  gridPosition: number;
  /** Current effective input (after assists). */
  input: DriverInput;
}

export type RacePhase =
  | 'idle'
  | 'formation' // car settled at the start, camera in place
  | 'lights' // the countdown
  | 'green' // just released, first seconds
  | 'racing'
  | 'finished' // a car has crossed the finish
  | 'complete'; // everyone done

export interface RaceEntry {
  carId: number;
  driverId: string;
  teamId: string;
  position: number;
  gridPosition: number;
  lap: number;
  lapsCompleted: number;
  status: EntryStatus;
  gapToLeader: number;
  lastLap: number;
  bestLap: number;
  /** Live time of the run in progress. */
  currentLapTime: number;
  lapTimes: number[];
  /** Total time at the finish (seconds). */
  finishTime: number;
  /** Split times of the run in progress, cumulative from the start (0 = not reached yet). The last one is the finish. */
  splits: number[];
  /** The previous complete run's splits. */
  lastSplits: number[];
  /** Each split of the run in progress against the reference run (− = quicker), NaN without one. */
  splitDelta: number[];
  /** Metres into the run in progress. */
  runDistance: number;
  /** Live gap to the reference run at this distance (− = quicker), NaN without one. */
  liveDelta: number;
}

export interface WeatherState {
  /** 0..1 intensity of falling rain. */
  rain: number;
  /** 0..1 track wetness (lags rain). */
  wetness: number;
  /** 0..1 cloud cover. */
  cloud: number;
  /** 0..1 fog/haze. */
  fog: number;
  airTempC: number;
  trackTempC: number;
  /** m/s and radians (direction wind blows toward, XZ plane, 0 = +Z). */
  windSpeed: number;
  windDir: number;
}

export interface EnvironmentState {
  /** Hours 0-24 (fractional). Advances slowly during a session. */
  timeOfDay: number;
  weather: WeatherState;
}

export interface RaceState {
  sessionType: SessionType;
  phase: RacePhase;
  /** Seconds since the start (frozen during the countdown). */
  time: number;
  /** Countdown step 1..5 while counting, 0 otherwise. */
  lightsOn: number;
  totalLaps: number;
  leaderLap: number;
  /** Sorted by position. Stable objects (mutated in place). */
  entries: RaceEntry[];
  /** entryByCar[carId] → same objects as in entries. */
  entryByCar: RaceEntry[];
  /** Number of timing splits on a run (the last is the finish). */
  splitCount: number;
  results: SessionResults | null;
}

export interface RacingLinePoint {
  s: number;
  lateral: number;
  /** Target speed (m/s). */
  speed: number;
  /** True in braking zones. */
  braking: boolean;
  /** Signed curvature of the line here (1/m, + = left). */
  kappa: number;
}

export type WorldMode = 'live' | 'replay';

/** The single shared world object created by main.ts. Everything reads it. Physics/RaceDirector mutate their parts. */
export interface World {
  mode: WorldMode;
  config: SessionConfig;
  trackDef: TrackDefinition;
  track: TrackSpline;
  /** Stable array of stable objects, index === carId. During replay, main swaps this for replay frames. */
  cars: CarState[];
  race: RaceState;
  env: EnvironmentState;
  playerCarId: number;
  /** Total simulated time (s). */
  time: number;
  /** Real (wall) time elapsed (s), unaffected by pause. */
  realTime: number;
  paused: boolean;
  /** Provided by AIDrivers after session creation. Null until then. */
  racingLine: RacingLinePoint[] | null;
  teams: TeamDef[];
  drivers: DriverDef[];
  /** Lookups. */
  teamById: Record<string, TeamDef>;
  driverById: Record<string, DriverDef>;
}

/* ────────────────────────────────────────────────────────────────────────────────────────────
 * Module interfaces
 * ──────────────────────────────────────────────────────────────────────────────────────────── */

export interface RenderStats {
  fps: number;
  frameMs: number;
  drawCalls: number;
  triangles: number;
  quality: QualityLevel;
}

export interface CarEntryConfig {
  carId: number;
  driverId: string;
  teamId: string;
  isPlayer: boolean;
  compound: TyreCompound;
  gridPosition: number;
}

export interface ICarService {
  holdCar(carId: number, held: boolean): void;
  /** Place car stationary on the centreline at `s` (defaults to nearest point ahead) facing forward. */
  resetCar(carId: number, s?: number): void;
  /** Retire a car: it will coast to a stop and be removed from contact (ghosted) after a few seconds. */
  retireCar(carId: number): void;
  /** Teleport a car to a grid slot (index 0 = pole). */
  placeOnGridSlot(carId: number, slot: number): void;
}

/** src/physics — Agent 4 */
export interface IVehiclePhysics extends ICarService {
  /** Create CarState objects for the session (stable references, index === carId). */
  createSession(world: Pick<World, 'trackDef' | 'track' | 'teams' | 'drivers' | 'teamById' | 'driverById' | 'config'>, entries: CarEntryConfig[]): CarState[];
  setInput(carId: number, input: DriverInput): void;
  setAssists(carId: number, assists: Assists): void;
  /** Advance all cars by dt (fixed PHYSICS_DT). Reads world.env.weather for grip, world.race.phase for DRS rules. */
  step(world: World, dt: number): void;
  dispose(): void;
}

/** src/ai — Agent 5 */
export interface IAIDrivers {
  /** Compute racing line & per-driver models for the session. Returns the racing line for world.racingLine. */
  createSession(world: World, aiCarIds: number[]): RacingLinePoint[];
  /** Called each physics step before physics.step(). Must fill an input for every AI car. */
  update(world: World, dt: number): void;
  getInput(carId: number): DriverInput;
  /**
   * Drive ANY car (including the player's) for one step on demand. Used for the pit-lane assist (mode 'pit-lane': follow the
   * pit lane path at the limiter speed, stop in the team's box, wait while RaceEntry.pitPhase === 'stopped', exit and rejoin)
   * and as a generic autopilot (mode 'race'). Must keep its own per-car scratch state keyed by carId.
   */
  computeInput(carId: number, world: World, dt: number, mode: 'race' | 'pit-lane'): DriverInput;
  setDifficulty(d: number): void;
  dispose(): void;
}

/** src/race — Agent 6 */
export interface IRaceDirector {
  /** Create the RaceState (stable) for a session. `cars` is the service to hold/serve/reset cars. */
  createSession(world: Omit<World, 'race'>, cars: ICarService): RaceState;
  /** Called each physics step after physics.step(). Timing, splits, positions. */
  update(world: World, dt: number): void;
  /** Classify everyone as they stand and end the session. */
  endSession(): void;
  /** Start the countdown (formation → lights → green). Timed sessions only; called when the player is ready. */
  startProcedure(): void;
  dispose(): void;
}

export type CameraMode = 'chase' | 'chase-far' | 'cockpit' | 'tcam' | 'nose' | 'tv' | 'helicopter';
export type CinematicKind = 'menu-orbit' | 'grid-flyover' | 'podium' | 'replay-director' | null;
