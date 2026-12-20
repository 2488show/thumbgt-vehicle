/**
 * Internal per-car simulation state. Everything that is not part of the shared CarState contract lives here.
 * All buffers are preallocated in the constructor so the hot loop never allocates.
 */
import * as THREE from 'three';
import type { Assists, CarState, DriverDef, SurfaceType, TeamDef } from '../core/types';
import { MISC, type CarTune, type DiffType } from './tuning';

export class PhysCar {
  readonly state: CarState;
  readonly team: TeamDef;
  readonly driver: DriverDef;
  readonly assists: Assists;
  readonly tune: CarTune;

  mass = 1300;
  invMass = 1 / 1300;
  /** Diagonal inertia tensor in the car frame and its inverse. */
  readonly inertia = new THREE.Vector3();
  readonly invInertia = new THREE.Vector3();
  /** Centre of mass (world). CarState.position is derived from it every step. */
  readonly com = new THREE.Vector3();
  readonly force = new THREE.Vector3();
  readonly torque = new THREE.Vector3();
  readonly prevVel = new THREE.Vector3();
  /** Linear acceleration of the body over the last substep (world, m/s²): where the ground under each wheel is heading. */
  readonly accelW = new THREE.Vector3();
  /** Body axes (world), refreshed at the start of every substep. */
  readonly fwd = new THREE.Vector3(0, 0, 1);
  readonly left = new THREE.Vector3(1, 0, 0);
  readonly up = new THREE.Vector3(0, 1, 0);

  readonly preload = new Float64Array(4);
  readonly travel = new Float64Array(4);
  readonly travelPrev = new Float64Array(4);
  readonly travelRate = new Float64Array(4);
  readonly groundY = new Float64Array(4);
  readonly groundNormal: [THREE.Vector3, THREE.Vector3, THREE.Vector3, THREE.Vector3];
  readonly wheelS = new Float64Array(4);
  readonly wheelLat = new Float64Array(4);
  readonly wheelSurface: SurfaceType[] = ['asphalt', 'asphalt', 'asphalt', 'asphalt'];
  readonly wheelOmega = new Float64Array(4);
  readonly wheelSteer = new Float64Array(4);
  readonly wheelMu = new Float64Array(4);
  readonly wheelRoll = new Float64Array(4);
  readonly wheelRollV = new Float64Array(4);
  readonly wheelWearMult = new Float64Array(4);
  readonly slipPower = new Float64Array(4);
  readonly driveTorque = new Float64Array(4);
  readonly brakeTorque = new Float64Array(4);
  readonly absFactor = new Float64Array(4);
  /** Engine inertia seen at each wheel through the driveline (0 for undriven wheels or an open clutch). */
  readonly reflected = new Float64Array(4);
  /** Tyre forces of the last substep in the wheel frame (N): longitudinal (+ = drive) and lateral (+ = left). */
  readonly tyreFx = new Float64Array(4);
  readonly tyreFy = new Float64Array(4);
  readonly lockedPrev: [boolean, boolean, boolean, boolean] = [false, false, false, false];

  /** 角速度阻尼（1/s），默认 MISC.angularDamping = 0.25；非物理，见 tuning.ts 的说明。每辆车单独可调。 */
  angularDamping: number = MISC.angularDamping;
  /** 前/后轴差速器类型（默认粘性限滑 = 现状）。tune 是同型号共用的，所以类型放在车上。 */
  diffTypeF: DiffType = 'viscous';
  diffTypeR: DiffType = 'viscous';

  /** Road-wheel steering angle after rate limiting (rad, + = left) and the current lock. */
  steer = 0;
  steerLock = 0.3;
  shiftTimer = 0;
  autoShiftTimer = 0;
  /** True from the moment a shift starts until the clutch bites again. */
  clutchOpen = false;
  /** Gear the engine was in before the shift in progress (to tell an upshift from a downshift). */
  shiftFromGear = 1;
  tcFactor = 1;
  tcMode: 'off' | 'front' | 'medium' | 'full' = 'off';
  /** True while launch control limits first-gear torque to what the driven tyres can carry. */
  launchCap = false;
  brakeHold = 0;
  reverseLatch = false;
  /** Gear the gearbox is heading for (sequential shifts are queued). */
  targetGear = 1;
  /** Smoothed automatic pedals (0..1). */
  autoBrakeLevel = 0;
  autoThrottleLevel = 0;
  /** 0..1 turbo boost. */
  boost = 0;
  /** Seconds of handbrake left (the lever, for keyboards). */
  handbrakeTimer = 0;
  /** Feel model: body slip angle last step and its filtered rate (rad, rad/s), and the slide angle asked for. */
  betaSPrev = 0;
  betaSRate = 0;
  pilotTarget = 0;
  /** Along-velocity acceleration (m/s²) the feel model adds this step (slide scrub, sweet-zone push, exit push). */
  compAccel = 0;
  latAccFilt = 0;
  /** Feel model: how much of it is in charge (0 = tyres, 1 = model). */
  arcBlend = 0;
  /** Feel model this step (see Feel.ts): side acceleration asked for (m/s², + = left of the velocity), yaw moment
   * asked for (N·m), the per-wheel ceiling it is planned against (m/s² per unit of load share), and what the four
   * contact patches actually delivered (m/s²). */
  feelLat = 0;
  feelTau = 0;
  feelCap = 0;
  feelLatAch = 0;
  /** Filtered share of side force the driven axle(s) could not deliver (0..1). */
  feelShort = 0;
  /** Side-force capacity of each wheel this substep (N) and each contact point relative to the CoM (world, x y z). */
  readonly feelWheelCap = new Float64Array(4);
  readonly contactR = new Float64Array(12);
  /** Feel model: 0..1 how far into a slide the car is, and whether the pilot has kicked down a gear for it. */
  arcSlide = 0;
  /** The asked angle after easing: a thumb can jump, a car's tail swings. */
  pilotEase = 0;
  arcKicked = false;
  /** World-space acceleration (m/s²) of the edge save this step. */
  helpAx = 0;
  helpAz = 0;
  /** Seconds of slide stored, and the push being paid out. */
  driftCharge = 0;
  /**
   * 0..1: how much speed in hand before the slowest corner ahead (from the automatic brake, feelPedals). 1 = plenty,
   * 0 = at or over what that corner allows. The slide's push and the exit push are scaled by it, so neither can
   * carry the car past what the next corner allows.
   */
  feelRoom = 1;
  /** 拇指模式的刹车计划：前方弯需要的匀减速度占最大刹车的比例（feelPedals；0 = 不用刹）。 */
  brakePlan = 0;
  boostTimer = 0;
  boostLevel = 0;
  /**
   * 攒下的能量（格，0..STORE.max，可以是小数；1 格 = 一次满充能的漂移）。漂移结束时 driftCharge 转存进来，
   * 车进加速带（track.boostAt）时一次放完。storeIdle：距上次存入多少秒（久不用才慢慢漏掉）。
   */
  boostStore = 0;
  storeIdle = 0;
  /** 还能放能的秒数：在加速带上时满，离开后倒数（STORE.grace）。 */
  stripGrace = 0;
  stripUsed = false;
  /** 飞跃：四轮离地累计秒数；着地后正在评级（等另一根轴着地）、评级窗口里过了多久、前后轴着地时刻（-1 = 还没着地）、
   * 第一下着地时的离地秒数、俯仰/侧倾（相对地面，rad）、车头与行进方向夹角（rad）。 */
  airT = 0;
  landPend = false;
  landT = 0;
  landF = -1;
  landR = -1;
  landAir = 0;
  landPitch = 0;
  landRoll = 0;
  landYaw = 0;
  /** Seconds spent stuck / facing the wrong way (forward-only cars reset themselves). */
  stuckTimer = 0;
  /** Backing out of a barrier: seconds left, seconds pinned so far, and tries since last moving properly. */
  backTimer = 0;
  pinT = 0;
  backTries = 0;
  wantReset = false;
  /** Seconds of remaining ghosting after a reset (no car-car contact). */
  ghostTimer = 0;
  /** Retired and stopped: permanently ghosted and frozen. */
  parked = false;
  frozen = false;
  slipstream = 0;
  dirtyAir = 0;
  bottomingCooldown = 0;
  hintS = 0;
  prevS = 0;
  /** Per-step scalars parked here so the per-wheel helpers take no double arguments (avoids HeapNumber boxing). */
  stepH = 0;
  upY = 1;
  wet = 0;
  optimalTemp = 80;
  /** Local track frame from the last exact centre projection (see CarSim frameCoords). */
  frameValid = false;
  frameX = 0;
  frameZ = 0;
  frameS = 0;
  frameLat = 0;
  frameK = 0;
  frameTx = 0;
  frameTz = 1;
  frameLx = 1;
  frameLz = 0;
  wheelspinPrev = false;
  airbornePrev = false;
  offtrackPrev = false;
  limiterPrev = false;
  failed = false;
  aeroFactor = 1;
  powerFactor = 1;
  throttleEff = 0;
  /** The driver's (or the automatic foot's) throttle before traction control. */
  throttleDemand = 0;
  handbrake = 0;
  minClearance = 1;
  kerbWheels = 0;
  aquaF = 1;
  compoundGrip = 1;
  heatMult = 1;
  wearMult = 1;
  fuelEmpty = false;
  anyContact = true;
  accelSmooth = new THREE.Vector3();

  constructor(state: CarState, team: TeamDef, driver: DriverDef, assists: Assists, tune: CarTune) {
    this.state = state;
    this.team = team;
    this.driver = driver;
    this.assists = { ...assists };
    this.tune = tune;
    this.groundNormal = [new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 1, 0)];
    this.absFactor.fill(1);
    this.wheelMu.fill(tune.TYRE.muPeak);
    this.wheelRoll.fill(0.012);
    this.wheelWearMult.fill(1);
    this.setMass(state.fuel);
  }

  setMass(fuel: number): void {
    const m = this.tune.spec.mass + Math.max(0, fuel);
    this.mass = m;
    this.invMass = 1 / m;
    const { w, h, l } = this.tune.box;
    const k = (m / 12) * this.tune.inertiaScale;
    this.inertia.set(k * (h * h + l * l), k * (w * w + l * l), k * (w * w + h * h));
    this.invInertia.set(1 / this.inertia.x, 1 / this.inertia.y, 1 / this.inertia.z);
  }

  /** Accumulate a world-space force applied at COM-relative offset r. */
  applyForce(f: THREE.Vector3, r: THREE.Vector3): void {
    this.force.add(f);
    this.torque.x += r.y * f.z - r.z * f.y;
    this.torque.y += r.z * f.x - r.x * f.z;
    this.torque.z += r.x * f.y - r.y * f.x;
  }
}
