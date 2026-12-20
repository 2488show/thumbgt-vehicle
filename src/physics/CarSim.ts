/**
 * Per-car simulation: input processing & driver aids, powertrain, suspension, tyres, aero, integration and bookkeeping.
 * Split into three phases called by VehiclePhysics: prepareCar (once per step), substepCar (SUBSTEPS × per step),
 * finishCar (once per step). No allocations in any of them. Every number a car uses comes from its CarTune.
 */
import * as THREE from 'three';
import { CAR, GRAVITY, TYRE_DATA } from '../core/constants';
import { events } from '../core/events';
import { TAU, clamp, clamp01, lerp, smoothstep, wrapAngle } from '../core/math';
import type { TrackProjection, TrackSample, TrackSpline } from '../core/track/TrackSpline';
import type { PhysCar } from './PhysCar';
import { RADS_TO_RPM, engineBrakeTorque, engineTorque, ratioFor } from './Powertrain';
import {
  SURFACE_GRIP,
  SURFACE_ROLL,
  SURFACE_ROLL_V,
  SURFACE_WEAR,
  aquaplaneFactor,
  compoundHeatMult,
  compoundWearMult,
  compoundWetGrip,
  isRacingSurface,
  magicFormula,
  tempFactor,
  wearFactor,
} from './Tyres';
import { MISC, type CarTune, type DiffType } from './tuning';
import { PILOT, STORE, bodySlip, feelApply, feelBlend, feelFoot, feelLanding, feelPedals, feelPrepare, feelSteer } from './Feel';

const _pedals = { throttle: 0, brake: 0, auto: false, hard: false };
/** 拇指模式自动踏板的脚速（每秒踏板行程）：渐进刹车时踩下、松开刹车和收油的最快速度。兜底满刹时用 9、12 和 14。 */
export const AUTO_FOOT = { brakeIn: 2.5, brakeOut: 5, liftOff: 4 };

export interface SimContext {
  track: TrackSpline;
  wetness: number;
  trackTemp: number;
  time: number;
  /** Race phase forces every car to stay frozen (formation / lights). */
  phaseFrozen: boolean;
  fuelFloor: number;
}

export const makeScratchSample = (): TrackSample => ({
  s: 0,
  position: new THREE.Vector3(),
  tangent: new THREE.Vector3(),
  left: new THREE.Vector3(),
  normal: new THREE.Vector3(),
  width: 0,
  curvature: 0,
  grade: 0,
  heading: 0,
  kerbL: false,
  kerbR: false,
  runoffL: 'grass',
  runoffR: 'grass',
  barrierL: 0,
  barrierR: 0,
  sector: 0,
  cpIndex: 0,
});

const _sample = makeScratchSample();
const _proj: TrackProjection = { s: 0, lateral: 0, distance: 0 };
const _o = new THREE.Vector3();
const _p = new THREE.Vector3();
const _r = new THREE.Vector3();
const _vp = new THREE.Vector3();
const _f = new THREE.Vector3();
const _a = new THREE.Vector3();
const _tl = new THREE.Vector3();
const _wl = new THREE.Vector3();
const _qi = new THREE.Quaternion();
const _fdir = new THREE.Vector3();

export { ARC, PILOT } from './Feel';

/**
 * Exact centre projection, cached as a local track frame (tangent/left/curvature at s). `track.project` allocates a
 * closure per call, so it is done once per car per step; wheels and body corners are then mapped through
 * `frameCoords`, a curvature-corrected linearisation that is accurate to a few cm within one car length.
 */
export function refreshFrame(car: PhysCar, track: TrackSpline, p: THREE.Vector3): void {
  const x = p.x;
  const z = p.z;
  track.project(x, z, car.hintS, _proj);
  track.sample(_proj.s, _sample);
  const tx = _sample.tangent.x;
  const tz = _sample.tangent.z;
  const inv = 1 / (Math.sqrt(tx * tx + tz * tz) || 1);
  car.frameX = x;
  car.frameZ = z;
  car.frameS = _proj.s;
  car.frameLat = _proj.lateral;
  car.frameK = _sample.curvature;
  car.frameTx = tx * inv;
  car.frameTz = tz * inv;
  car.frameLx = _sample.left.x;
  car.frameLz = _sample.left.z;
  car.hintS = _proj.s;
  car.frameValid = true;
}

export function frameCoords(car: PhysCar, track: TrackSpline, p: THREE.Vector3, out: TrackProjection): void {
  const dx = p.x - car.frameX;
  const dz = p.z - car.frameZ;
  const along = dx * car.frameTx + dz * car.frameTz;
  const across = dx * car.frameLx + dz * car.frameLz;
  const k = car.frameK;
  const lateral = car.frameLat + across - 0.5 * k * along * along;
  const scale = 1 - k * lateral;
  let s = car.frameS + along / (scale > 0.25 ? scale : 0.25);
  const L = track.length;
  if (s >= L) s -= L;
  else if (s < 0) s += L;
  out.s = s;
  out.lateral = lateral;
  out.distance = Math.abs(lateral);
}

export const updateAxes = (car: PhysCar): void => {
  const q = car.state.quaternion;
  car.fwd.set(0, 0, 1).applyQuaternion(q);
  car.left.set(1, 0, 0).applyQuaternion(q);
  car.up.set(0, 1, 0).applyQuaternion(q);
};

/** World position of the car origin (centre of wheelbase on the ground plane) from the centre of mass. */
export const originOf = (car: PhysCar, out: THREE.Vector3): THREE.Vector3 =>
  out.copy(car.com).addScaledVector(car.up, -car.tune.comHeight).addScaledVector(car.fwd, -car.tune.comZ);

const approachRpm = (t: CarTune, rpm: number, target: number, h: number): number =>
  target > rpm ? Math.min(target, rpm + t.ENGINE.revUpRate * h) : Math.max(target, rpm - t.ENGINE.revDownRate * h);

/** Engine spinning freely (neutral / held on the grid): rpm follows the throttle and bounces on the limiter. */
const freeRev = (car: PhysCar, h: number): void => {
  const E = car.tune.ENGINE;
  const eng = car.state.engine;
  const throttle = car.throttleEff;
  const target = E.idle + throttle * (E.limiter + 400 - E.idle);
  let rpm = approachRpm(car.tune, eng.rpm, target, h);
  let limiter = false;
  if (rpm > E.limiter) {
    rpm = E.limiter - 350;
    limiter = true;
  }
  eng.rpm = rpm;
  eng.limiter = limiter || (throttle > 0.5 && rpm > E.limiter - 400);
  eng.powerKw = 0;
  // Revving against no load (launch revs held on the line) spools the turbo most of the way, not all of it.
  updateBoost(car, rpm, Math.min(1, throttle * 2) * 0.75, h);
};

/** Turbo boost follows exhaust flow (rpm × throttle) with a lag; naturally aspirated engines stay at 0. */
const updateBoost = (car: PhysCar, rpm: number, throttle: number, h: number): number => {
  const tb = car.tune.ENGINE.turbo;
  if (!tb) return 1;
  const flow = clamp01((rpm - tb.spoolStart) / (tb.spoolFull - tb.spoolStart));
  const target = flow * throttle;
  const tau = target > car.boost ? tb.lagUp : tb.lagDown;
  car.boost += (target - car.boost) * Math.min(1, h / tau);
  return tb.offBoost + (1 - tb.offBoost) * car.boost;
};

/* ────────────────────────────────────────────────────────────────────────────────────────────
 * prepare: once per step
 * ──────────────────────────────────────────────────────────────────────────────────────────── */

export function prepareCar(car: PhysCar, ctx: SimContext, dt: number): void {
  const T = car.tune;
  const E = T.ENGINE;
  const S = T.STEER;
  const st = car.state;
  const input = st.input;
  const assists = car.assists;
  const track = ctx.track;
  const eng = st.engine;

  const wallTouch = st.collision.active && st.collision.withCar < 0;
  st.collision.active = false;
  st.collision.impulse = 0;
  if (car.ghostTimer > 0) car.ghostTimer = Math.max(0, car.ghostTimer - dt);
  if (car.bottomingCooldown > 0) car.bottomingCooldown -= dt;
  car.frozen = st.chassis.held || ctx.phaseFrozen || car.parked;
  car.setMass(st.fuel);
  updateAxes(car);

  const speedAbs = st.speedAbs;
  const racing = st.status === 'racing' || st.status === 'finished';

  /* ── steering ── */
  let steerIn = clamp(input.steer, -1, 1);
  const vel = st.velocity;
  const angVel = st.angularVelocity;
  const yawRate = angVel.x * car.up.x + angVel.y * car.up.y + angVel.z * car.up.z;
  const vLatCom = vel.x * car.left.x + vel.y * car.left.y + vel.z * car.left.z;
  const vLong = vel.x * car.fwd.x + vel.y * car.fwd.y + vel.z * car.fwd.z;
  /* ── backing out: no reverse gear for the player, so a car pinned nose-first against a barrier backs out by itself ── */
  // (Backs out for up to 4 s, until the nose points within 20° of the road.)
  if (car.backTimer > 0) {
    car.backTimer -= dt;
    const road = Math.atan2(car.fwd.x * car.frameTz - car.fwd.z * car.frameTx, car.fwd.x * car.frameTx + car.fwd.z * car.frameTz);
    if (Math.abs(road) < 0.35 && car.backTimer < 3.6) car.backTimer = 0;
  } else if (racing && !car.frozen && assists.forwardOnly && wallTouch && speedAbs < 1.5 && car.backTries < 2) {
    car.pinT += dt;
    if (car.pinT > 0.5) {
      car.backTimer = 4;
      car.backTries++;
      car.pinT = 0;
    }
  } else car.pinT = Math.max(0, car.pinT - dt);
  if (speedAbs > 8) car.backTries = 0;
  const backing = car.backTimer > 0;
  // 给界面读的“正在自动倒车脱困”（CarState 的类型不归物理包改，挂在 engine 上一个可选字段）：
  //   (car.engine as { backing?: boolean }).backing
  (eng as { backing?: boolean }).backing = backing;
  // Hands off and pointing the wrong way at low speed (swung round off a barrier, backed out still crooked): the
  // car turns itself back onto the road. Only below 12 m/s, only past 45° off the road, and only while the thumb is
  // nearly centred, so it never fights a player who is steering.
  if (assists.forwardOnly && racing && !car.frozen && !backing && speedAbs > 1 && speedAbs < 12 && Math.abs(steerIn) < 0.2) {
    const travel = Math.atan2(vel.x * car.frameTz - vel.z * car.frameTx, vel.x * car.frameTx + vel.z * car.frameTz);
    const off = smoothstep(0.6, 1.1, Math.abs(travel)) * (1 - smoothstep(9, 12, speedAbs)) * (1 - Math.abs(steerIn) / 0.2);
    if (off > 0) steerIn = clamp(steerIn + off * clamp(-travel * 1.5, -1, 1), -1, 1);
  }
  // 手感模型（拇指模式）：输入是想要的甩尾角，不是方向盘角度。
  const arcade = !!assists.arcade && !car.frozen && racing && !backing;
  // 辅助强度 assist（默认 1）：把手感模型的接管程度限制在 [0, assist]；0 时手感模型整个不介入（纯轮胎）。
  car.arcBlend = arcade ? Math.min(feelBlend(speedAbs), clamp01(assists.assist ?? 1)) : 0;
  let lock: number;
  let target: number;
  let rate = S.rate;
  if (arcade) {
    const want = feelSteer(car, steerIn, dt);
    // 前轮看起来的样子：跟着前轴的行进方向走（大角度时自然反打），再加上拇指要的那一点。
    // 轨迹由手感模型的力决定；前轮角度只影响前驱车驱动力的方向和画面。
    const k = smoothstep(3, 10, speedAbs);
    const vLatF = vLatCom + yawRate * (T.frontAxleZ - T.comZ);
    const betaF = Math.atan2(vLatF, Math.max(Math.abs(vLong), 2.5));
    lock = lerp(S.lockRest, S.slipLock, k);
    const hands = clamp((want / S.slipLock) * 0.7 + 3 * wrapAngle(want - bodySlip(car)) - car.betaSRate * 0.3, -1.15, 1.15);
    // Crawling (below the feel model's range, e.g. stopped against a barrier): the front wheels point at the road
    // ahead unless the thumb says otherwise, so a car let go of drives itself out along the road.
    const road = Math.atan2(car.fwd.x * car.frameTz - car.fwd.z * car.frameTx, car.fwd.x * car.frameTx + car.fwd.z * car.frameTz);
    const slow = clamp(steerIn + (1 - Math.abs(steerIn)) * clamp(-road * 2, -1, 1), -1, 1);
    target = lerp(slow, hands, k) * lock + k * clamp(betaF, -0.9, 0.9);
    rate = lerp(S.rate, S.alignRate, k);
  } else if (backing) {
    // Backing out: steer so that the nose swings towards the road (the other way from driving forwards).
    car.pilotEase = 0;
    car.pilotTarget = 0;
    const road = Math.atan2(car.fwd.x * car.frameTz - car.fwd.z * car.frameTx, car.fwd.x * car.frameTx + car.fwd.z * car.frameTz);
    lock = S.lockRest;
    target = clamp(road * 2, -1, 1) * lock;
  } else if (assists.steeringAssist) {
    car.pilotEase = 0;
    car.pilotTarget = 0;
    lock = lerp(S.lockRest, S.lockHighSpeed, smoothstep(0, 230 / 3.6, speedAbs));
    target = steerIn * lock;
    if (speedAbs > 8) {
      const rearSlip = 0.5 * (st.wheels[2].slipAngle + st.wheels[3].slipAngle);
      const excess = Math.abs(rearSlip) - S.counterSteerDeadband;
      if (excess > 0) target += clamp(Math.sign(rearSlip) * excess * S.counterSteerGain, -0.12, 0.12);
    }
  } else {
    car.pilotEase = 0;
    car.pilotTarget = 0;
    lock = S.lockFixed;
    target = steerIn * lock;
  }
  car.steerLock = lock;
  const dmg = st.damage.suspension;
  target += 0.03 * (dmg[0] + dmg[2] - dmg[1] - dmg[3]) * clamp01(speedAbs / 20);
  const lockMax = S.lockRest * (arcade ? 1.3 : 1);
  target = clamp(target, -lockMax, lockMax);
  const maxDelta = rate * dt;
  car.steer += clamp(target - car.steer, -maxDelta, maxDelta);
  eng.steer = clamp(car.steer / S.lockRest, -1.4, 1.4);
  const d = car.steer;
  if (Math.abs(d) > 1e-4) {
    const R = T.wheelbase / Math.tan(Math.abs(d));
    const tw = T.frontTrackHalf * 2;
    const inner = Math.atan(T.wheelbase / Math.max(0.5, R - tw / 2));
    const outer = Math.atan(T.wheelbase / (R + tw / 2));
    const ai = lerp(Math.abs(d), inner, S.ackermann);
    const ao = lerp(Math.abs(d), outer, S.ackermann);
    if (d > 0) {
      car.wheelSteer[0] = ai;
      car.wheelSteer[1] = ao;
    } else {
      car.wheelSteer[0] = -ao;
      car.wheelSteer[1] = -ai;
    }
  } else {
    car.wheelSteer[0] = d;
    car.wheelSteer[1] = d;
  }
  st.wheels[0].steerAngle = car.wheelSteer[0];
  st.wheels[1].steerAngle = car.wheelSteer[1];

  /* ── the feel model's forces for this step (see Feel.ts) ── */
  if (car.handbrakeTimer > 0) car.handbrakeTimer -= dt;
  car.compAccel = 0;
  car.helpAx = 0;
  car.helpAz = 0;
  car.feelLat = 0;
  car.feelTau = 0;
  if (car.boostTimer > 0) car.boostTimer -= dt;
  // 攒着的能量：STORE.hold 秒没有新存入以后慢慢漏。
  if (car.boostStore > 0) {
    car.storeIdle += dt;
    if (car.storeIdle > STORE.hold) car.boostStore = Math.max(0, car.boostStore - STORE.leak * dt);
  }
  eng.driftCharge = car.driftCharge / PILOT.boostCharge;
  eng.exitBoost = car.boostTimer > 0 ? car.boostLevel * Math.min(1, car.boostTimer / 0.3) : 0;
  if (arcade && car.arcBlend > 0) {
    feelPrepare(car, track.sample(st.track.s, _sample), dt, track.boostAt(st.track.s));
  } else {
    car.arcSlide = 0;
    car.betaSPrev = bodySlip(car);
    car.betaSRate = 0;
    car.latAccFilt = 0;
  }
  // The lever itself, for those who have a key or a button for it.
  if (input.handbrake && !car.frozen) car.handbrakeTimer = Math.max(car.handbrakeTimer, 0.1);
  const handbrake = car.handbrakeTimer > 0 && !car.frozen ? 1 : 0;

  /* ── pedals & aids ── */
  const autoThr = !!assists.autoThrottle;
  let throttle = clamp01(input.throttle);
  let brake = clamp01(input.brake);
  let autoBrake = false;
  // 拇指模式的渐进刹车：脚动得慢一些（收油、踩刹车都不一下到底）；只有兜底的“最后一刻满刹”才用快脚。
  let softPedals = false;
  if (autoThr) {
    // The right foot is automatic: flat unless the driver is on the brake.
    throttle = brake > 0.05 ? 0 : 1;
  }
  if (!racing) {
    throttle = 0;
    brake = speedAbs > 0.3 ? Math.max(brake, 0.25) : 1;
    if (speedAbs < 0.3 && !car.parked) {
      car.parked = true;
      car.frozen = true;
      st.velocity.set(0, 0, 0);
      st.angularVelocity.set(0, 0, 0);
    }
  }
  if (backing) {
    throttle = speedAbs < 2.5 ? 0.55 : 0;
    brake = speedAbs > 3.5 ? 0.4 : 0;
  }
  car.feelRoom = 1;
  car.brakePlan = 0;
  if (assists.brakingAssist && racing && !car.frozen && st.track.forwardSpeed > 9) {
    if (arcade) {
      // The feel model's foot: brakes for the slowest corner in reach on the line the car can actually drive.
      feelPedals(car, track, assists, throttle, brake, _pedals);
      throttle = Math.min(_pedals.throttle, feelFoot(car));
      brake = _pedals.brake;
      autoBrake = _pedals.auto;
      softPedals = !_pedals.hard;
    } else {
      // Plain braking assist for the tyre model (pedals preset).
      const v = st.track.forwardSpeed;
      const aB = Math.max(3, (T.ASSIST.brakeG + Math.min(0, track.sample(st.track.s, _sample).grade) * 1.5) * GRAVITY);
      let vAllow = 1e9;
      for (let dd = 0; dd <= 157.5; dd += 7.5) {
        const vc = track.cornerSpeed(st.track.s + dd, T.ASSIST.latG) * (assists.entryHeat ?? 1);
        const va = Math.sqrt(vc * vc + 2 * aB * Math.max(0, dd - 7));
        if (va < vAllow) vAllow = va;
      }
      if (v > vAllow + 0.3) {
        brake = Math.max(brake, clamp((v - vAllow) * 0.45, 0.12, 1));
        throttle = 0;
        autoBrake = true;
      } else {
        throttle = Math.min(throttle, clamp01((vAllow - v) * 0.6 + 0.12));
      }
      if (st.track.wheelsOff >= 2) throttle = Math.min(throttle, 0.5);
    }
  }
  /* ── gearbox ── */
  if (car.shiftTimer > 0) car.shiftTimer -= dt;
  if (car.autoShiftTimer > 0) car.autoShiftTimer -= dt;
  const nG = T.gears;
  const gear = eng.gear;
  const rpm = eng.rpm;
  // Shift decisions use the rpm implied by road speed so spinning or locked wheels don't trigger shifts.
  const rpmRoad = gear > 0 ? (speedAbs / T.R) * T.ratios[gear - 1] * RADS_TO_RPM : rpm;
  const auto = assists.autoGears;
  const forwardOnly = !!assists.forwardOnly;
  const stopped = speedAbs < 0.4;
  if (stopped && brake > 0.5 && throttle < 0.1 && !car.frozen) car.brakeHold += dt;
  else car.brakeHold = 0;
  if (brake < 0.3) car.reverseLatch = false;
  let newGear = gear;
  if (backing) {
    newGear = -1;
  } else if (forwardOnly && gear < 1) {
    newGear = 1;
  } else if (car.brakeHold > 0.8 && !car.reverseLatch && st.isPlayer && !forwardOnly) {
    // Brake-hold reverse is a player convenience only: an AI car braking behind a stopped car would otherwise toggle
    // into reverse after 0.8 s and back into the queue.
    car.reverseLatch = true;
    newGear = gear === -1 ? (auto ? 1 : 0) : -1;
  } else if (!auto) {
    if (input.gearUp && gear < nG && car.shiftTimer <= 0) newGear = gear + 1;
    else if (input.gearDown && car.shiftTimer <= 0) {
      if (gear > 1) {
        if ((rpmRoad * T.ratios[gear - 2]) / T.ratios[gear - 1] < E.limiter + 200) newGear = gear - 1;
      } else if (gear === 1 && !forwardOnly) newGear = 0;
      else if (gear === 0 && speedAbs < 1) newGear = -1;
    }
  } else {
    if (gear === 0 && throttle > 0.05) newGear = 1;
    else if (gear > 0 && car.shiftTimer <= 0 && car.autoShiftTimer <= 0) {
      const sliding = car.arcSlide > 0.3;
      if (!sliding) car.arcKicked = false;
      // Into a slide the pilot bangs it down a gear (once), and holds that gear to the limiter while the tail is out.
      if (sliding && !car.arcKicked && gear > 1 && (rpmRoad * T.ratios[gear - 2]) / T.ratios[gear - 1] <= E.limiter * 0.96) {
        newGear = gear - 1;
        car.arcKicked = true;
      } else if (rpmRoad > (sliding ? E.limiter * 0.985 : T.upRpm[gear]) && gear < nG && throttle > 0.05) newGear = gear + 1;
      else if (gear > 1 && rpmRoad < (gear === 2 && (car.tcMode === 'off' || car.tcMode === 'front') ? T.crawlDown2 : T.downRpm[gear])) newGear = gear - 1;
    }
  }
  if (newGear !== gear) {
    car.shiftFromGear = gear;
    eng.gear = newGear;
    car.shiftTimer = gear > 0 && newGear > 0 ? E.shiftTime : 0.1;
    car.clutchOpen = true;
    car.autoShiftTimer = E.autoHold;
    events.emit('car:gear', { carId: st.id, gear: newGear, up: newGear > gear });
  }
  car.targetGear = Math.max(1, eng.gear);

  /* ── automatic pedals: a foot takes time to travel ── */
  if (autoThr) {
    if (car.frozen) {
      // Held on the grid: sit at launch revs instead of on the limiter.
      throttle = clamp01((E.launchRpm - E.idle) / (E.limiter + 400 - E.idle));
      car.autoThrottleLevel = throttle;
      car.autoBrakeLevel = 0;
    } else {
      car.autoBrakeLevel += clamp(brake - car.autoBrakeLevel, -(softPedals ? AUTO_FOOT.brakeOut : 12) * dt, (softPedals ? AUTO_FOOT.brakeIn : 9) * dt);
      const thrTarget = car.autoBrakeLevel > 0.04 || handbrake > 0 ? 0 : throttle;
      car.autoThrottleLevel += clamp(thrTarget - car.autoThrottleLevel, -(softPedals ? AUTO_FOOT.liftOff : 14) * dt, 5.5 * dt);
      brake = car.autoBrakeLevel;
      throttle = car.autoThrottleLevel;
    }
  }
  if (handbrake > 0) throttle = 0;
  if (car.fuelEmpty || car.failed) throttle = 0;
  // Launch control: with automatic throttle the car meters first gear in a straight line so a standing start is not a
  // burnout (see computeDrive). Any steering, or any gear above first, and the full torque is back.
  car.launchCap = autoThr && eng.gear === 1 && Math.abs(steerIn) < 0.3 && speedAbs < 28;
  car.tcMode = assists.tractionControl;
  car.throttleDemand = throttle;
  if (car.tcMode !== 'off') throttle *= car.tcFactor;
  else car.tcFactor = 1;
  car.throttleEff = throttle;
  car.handbrake = handbrake;
  eng.throttle = throttle;
  eng.brake = brake;
  eng.autoBrake = autoBrake;
  eng.handbrake = handbrake > 0;
  eng.targetGear = car.targetGear;

  /* ── nobody has a reverse gear here: a car that cannot drive out of trouble is put back on the road ── */
  // (AI cars never use reverse either; they get a little longer, so that their own spin-turn recovery goes first.)
  if (racing && !car.frozen) {
    if (speedAbs < 1.2 || st.track.forwardSpeed < -2.5) car.stuckTimer += dt;
    else car.stuckTimer = 0;
    if (car.stuckTimer > (st.isPlayer ? MISC.stuckSeconds : MISC.stuckSeconds + 1.4)) {
      car.stuckTimer = 0;
      car.wantReset = true;
    }
  } else car.stuckTimer = 0;

  /* ── fuel & engine health ── */
  if (!car.frozen && throttle > 0) {
    st.fuel -= E.fuelRate * throttle * (0.3 + (0.7 * rpm) / E.limiter) * dt;
    if (st.fuel < ctx.fuelFloor) st.fuel = ctx.fuelFloor;
  }
  car.fuelEmpty = st.fuel <= 0;
  if (st.damage.total > 0.9 && eng.health > 0) {
    eng.health = Math.max(0, eng.health - 0.04 * dt);
    if (eng.health <= 0 && !car.failed) {
      car.failed = true;
      events.emit('car:engine-failure', { carId: st.id });
    }
  }

  /* ── ground under each wheel (using the pose at the start of the step) ── */
  const wet = ctx.wetness;
  const compound = st.tyres.compound;
  car.compoundGrip = compoundWetGrip(compound, wet);
  car.aquaF = aquaplaneFactor(compound, wet, speedAbs);
  car.heatMult = compoundHeatMult(compound, wet);
  car.wearMult = compoundWearMult(compound, wet);
  car.wet = wet;
  car.optimalTemp = TYRE_DATA[compound].optimalTemp;
  originOf(car, _o);
  if (!car.frameValid) refreshFrame(car, track, _o);
  let kerbWheels = 0;
  for (let i = 0; i < 4; i++) {
    if (wheelGround(car, i, track)) kerbWheels++;
  }
  car.kerbWheels = kerbWheels;
  car.minClearance = 1;
  car.slipPower.fill(0);
}

/* ────────────────────────────────────────────────────────────────────────────────────────────
 * substep
 * ──────────────────────────────────────────────────────────────────────────────────────────── */

/**
 * Engine, clutch, gearbox and differentials → a drive torque for each wheel.
 * The engine is locked to the driven wheels through the gear ratio (its inertia is reflected onto them) except while
 * the clutch is open for a shift or slipping for a launch. When the clutch bites again after a shift, any difference
 * between engine speed and road speed is exchanged as an angular-momentum kick on the driven wheels: an unmatched
 * downshift drags them (shift-lock), a hot upshift shoves them.
 */
const computeDrive = (car: PhysCar, h: number): void => {
  const T = car.tune;
  const E = T.ENGINE;
  const st = car.state;
  const eng = st.engine;
  const om = car.wheelOmega;
  const gear = eng.gear;
  const ratio = ratioFor(T, gear);
  // `throttle` is what reaches the wheels (after traction control, which cuts torque the way an ignition cut does);
  // `demand` is the driver's foot, which is what holds the launch revs and keeps the turbo lit.
  const throttle = car.throttleEff;
  const demand = car.throttleDemand;
  const fd = T.frontDrive;
  const rd = T.rearDrive;
  const wF = 0.5 * (om[0] + om[1]);
  const wR = 0.5 * (om[2] + om[3]);
  // Gearbox output speed: the centre differential averages the axles by their torque share.
  const wDrive = fd * wF + rd * wR;
  const IwF = T.TYRE.inertiaF;
  const IwR = T.TYRE.inertiaR;
  let tAxle = 0;
  let refl = 0;

  if (gear === 0) {
    freeRev(car, h);
  } else if (car.shiftTimer > 0 || car.handbrake > 0) {
    // Clutch open: no drive, the engine free-revs. On a downshift the driver blips towards the revs the lower gear
    // needs (how well depends on the gearbox / driver: revMatch); on an upshift the revs simply fall.
    car.clutchOpen = true;
    const rpmNeed = Math.max(E.idle, wDrive * ratio * RADS_TO_RPM);
    const down = gear < car.shiftFromGear;
    // (With the handbrake on, the driver holds the revs so the clutch kicks the wheels back to life on release.)
    const targetRpm = car.handbrake > 0 ? eng.rpm : down ? lerp(Math.min(eng.rpm, rpmNeed), rpmNeed, E.revMatch) : rpmNeed;
    eng.rpm = approachRpm(T, eng.rpm, targetRpm, h);
    eng.limiter = false;
    eng.powerKw = 0;
    updateBoost(car, eng.rpm, 0, h);
  } else {
    if (car.clutchOpen) {
      // Clutch bites: exchange angular momentum between the engine and the driven wheels.
      car.clutchOpen = false;
      const mismatch = eng.rpm / RADS_TO_RPM - wDrive * ratio;
      const invJs = (fd * fd) / (2 * IwF) + (rd * rd) / (2 * IwR);
      const P = (0.8 * mismatch) / (ratio * invJs + 1 / (ratio * E.inertia));
      const dF = (fd * P) / (2 * IwF);
      const dR = (rd * P) / (2 * IwR);
      om[0] += dF;
      om[1] += dF;
      om[2] += dR;
      om[3] += dR;
    }
    const wD = fd * 0.5 * (om[0] + om[1]) + rd * 0.5 * (om[2] + om[3]);
    const rpmWheels = wD * ratio * RADS_TO_RPM;
    // Clutch slip: full launch revs in first, just enough to avoid a stall in the other gears (a high gear at low
    // speed bogs, as it should).
    const slipRpm = gear === 1 ? E.idle + demand * (E.launchRpm - E.idle) : E.idle * 1.15;
    let rpm: number;
    let slipping = false;
    if (rpmWheels < slipRpm) {
      slipping = true;
      rpm = approachRpm(T, eng.rpm, Math.max(slipRpm, rpmWheels), h);
    } else {
      rpm = rpmWheels;
    }
    // Soft limiter: torque fades out over the last 120 rpm and the engine drags above it.
    const cut = clamp01((E.limiter + 40 - rpm) / 120);
    const boostF = updateBoost(car, rpm, Math.max(throttle, 0.7 * demand), h);
    const health = car.failed ? 0 : 1;
    const ebScale = clamp01(rpmWheels / E.idle);
    const drive = throttle * cut;
    const tEng = drive * engineTorque(T, rpm) * boostF * car.powerFactor * health - (1 - demand * cut) * engineBrakeTorque(T, rpm) * ebScale;
    tAxle = tEng * ratio * E.drivelineEff;
    if (car.launchCap && tAxle > 0) {
      // The automatic foot feeds in only what the driven tyres can put down right now (their load × grip), the way
      // a good driver rides the edge of wheelspin off the line.
      const W = st.wheels;
      const TY = T.TYRE;
      const capOf = (i: number): number => car.wheelMu[i] * Math.pow(TY.loadRef / Math.max(W[i].load, 300), TY.loadSens) * W[i].load;
      const capF = (capOf(0) + capOf(1)) * T.R;
      const capR = (capOf(2) + capOf(3)) * T.R;
      const cap = 0.95 * (fd > 0 && rd > 0 ? capF + capR : fd > 0 ? capF : capR);
      if (tAxle > cap) tAxle = cap;
    }
    refl = slipping ? 0 : E.inertia * ratio * ratio;
    eng.rpm = rpm;
    eng.limiter = demand > 0.5 && rpm > E.limiter - 110;
    eng.powerKw = Math.max(0, tAxle * wD) / 1000;
  }

  const tF = tAxle * fd;
  const tR = tAxle * rd;
  // 差速器类型：viscous = 现状（扭矩 ∝ 轮速差）；open = 左右扭矩相等；locked = 强耦合到左右同转速。
  // 锁止的耦合系数取 0.45·Iw/h：显式积分下每子步把轮速差消掉约 90%，既几乎同转速又不会振荡（K ≥ Iw/h 会发散）。
  const diffK = (type: DiffType, k: number, inertia: number): number =>
    type === 'open' ? 0 : type === 'locked' ? (0.45 * inertia) / h : k;
  const tdF = diffK(car.diffTypeF, T.diffLockF, T.TYRE.inertiaF) * (om[0] - om[1]);
  const tdR = diffK(car.diffTypeR, T.diffLockR, T.TYRE.inertiaR) * (om[2] - om[3]);
  // (The handbrake opens the centre coupling, as a rally car's does, so locked rears do not drag the fronts.)
  const tc = car.handbrake > 0 ? 0 : T.centreLock * (0.5 * (om[0] + om[1]) - 0.5 * (om[2] + om[3]));
  car.driveTorque[0] = 0.5 * tF - tdF - 0.5 * tc;
  car.driveTorque[1] = 0.5 * tF + tdF - 0.5 * tc;
  car.driveTorque[2] = 0.5 * tR - tdR + 0.5 * tc;
  car.driveTorque[3] = 0.5 * tR + tdR + 0.5 * tc;
  car.reflected[0] = car.reflected[1] = 0.5 * fd * refl;
  car.reflected[2] = car.reflected[3] = 0.5 * rd * refl;
};

/** Ground height / normal / surface and the resulting grip factors under one wheel. Returns true on a kerb. */
function wheelGround(car: PhysCar, i: number, track: TrackSpline): boolean {
  const st = car.state;
  const wet = car.wet;
  const wl = car.tune.wl[i];
  _p.copy(_o).addScaledVector(car.left, wl[0]).addScaledVector(car.fwd, wl[2]);
  frameCoords(car, track, _p, _proj);
  car.wheelS[i] = _proj.s;
  car.wheelLat[i] = _proj.lateral;
  const surf = track.surfaceAt(_proj.s, _proj.lateral);
  car.wheelSurface[i] = surf;
  const w = st.wheels[i];
  w.surface = surf;
  // Height from the road itself (TrackSpline.heightAt: crests, jumps and camber of the stage), normal from the
  // stored samples; where the road also leans across (heightAt varies with lateral), the normal follows that too.
  const samples = track.samples;
  const count = samples.length;
  const kf = _proj.s / track.spacing;
  const kFloor = Math.floor(kf);
  const u = kf - kFloor;
  const a = samples[kFloor % count];
  const b = samples[(kFloor + 1) % count];
  let gy = track.heightAt(_proj.s, _proj.lateral);
  const kerb = surf === 'kerb';
  if (kerb) gy += MISC.kerbHeight + MISC.kerbAmplitude * Math.sin(_proj.s * (TAU / MISC.kerbWavelength));
  else if (surf === 'gravel') gy -= MISC.gravelSink;
  car.groundY[i] = gy;
  const an = a.normal;
  const bn = b.normal;
  const gn = car.groundNormal[i];
  let gx = an.x + (bn.x - an.x) * u;
  let gyn = an.y + (bn.y - an.y) * u;
  let gz = an.z + (bn.z - an.z) * u;
  const hl = track.heightAt(_proj.s, _proj.lateral + 0.4);
  const hr = track.heightAt(_proj.s, _proj.lateral - 0.4);
  if (Math.abs(hl - hr) > 1e-4) {
    const hf = track.heightAt(_proj.s + 0.5, _proj.lateral);
    const hb = track.heightAt(_proj.s - 0.5, _proj.lateral);
    const ss = (hf - hb) / 1.0;
    const sl = (hl - hr) / 0.8;
    gx = -ss * car.frameTx - sl * car.frameLx;
    gz = -ss * car.frameTz - sl * car.frameLz;
    gyn = 1;
  }
  const gl = 1 / (Math.sqrt(gx * gx + gyn * gyn + gz * gz) || 1);
  gn.x = gx * gl;
  gn.y = gyn * gl;
  gn.z = gz * gl;
  wheelGrip(car, i);
  car.wheelRoll[i] = (SURFACE_ROLL[surf] ?? 0.03) + 0.004 * wet;
  car.wheelRollV[i] = SURFACE_ROLL_V[surf] ?? 0;
  car.wheelWearMult[i] = SURFACE_WEAR[surf] ?? 1;
  return kerb;
}

/** Peak friction coefficient for one wheel (compound × wet × temp × wear × surface × damage). */
function wheelGrip(car: PhysCar, i: number): void {
  const st = car.state;
  const w = st.wheels[i];
  const TY = car.tune.TYRE;
  car.wheelMu[i] =
    TY.muPeak *
    TY.muAxle[i] *
    car.compoundGrip *
    car.aquaF *
    tempFactor(w.temp, car.optimalTemp) *
    wearFactor(w.wear) *
    (SURFACE_GRIP[car.wheelSurface[i]] ?? 0.7) *
    (1 - 0.35 * st.damage.suspension[i]);
}

/**
 * Suspension + tyre for one wheel. Written with scalar maths on purpose: Three.js method chains are not inlined
 * inside a function this size and every non-inlined call taking/returning a double allocates a HeapNumber.
 * Expects `_o` = chassis origin and car axes up to date. Returns true if the wheel is in contact.
 */
function wheelSubstep(car: PhysCar, i: number): boolean {
  const T = car.tune;
  const SUSP = T.SUSP;
  const TYRE = T.TYRE;
  const st = car.state;
  const h = car.stepH;
  const upY = car.upY;
  const wheel = st.wheels[i];
  const v = st.velocity;
  const w = st.angularVelocity;
  const com = car.com;
  const fwd = car.fwd;
  const left = car.left;
  const up = car.up;
  const R = T.R;
  const wl = T.wl[i];
  const front = i < 2;
  const n = car.groundNormal[i];
  const nx = n.x;
  const ny = n.y;
  const nz = n.z;
  const lx = wl[0];
  const lz = wl[2];
  // Hard-point at rest, then the wheel centre after travel t along the body up axis.
  const hx = _o.x + left.x * lx + fwd.x * lz;
  const hy = _o.y + left.y * lx + fwd.y * lz;
  const hz = _o.z + left.z * lx + fwd.z * lz;
  let t = (car.groundY[i] - hy) / upY;
  let contact = true;
  if (t < -SUSP.maxDroop) {
    t = -SUSP.maxDroop;
    contact = false;
  } else if (t > SUSP.maxTravel) t = SUSP.maxTravel;
  const rx = hx + up.x * t - com.x;
  const ry = hy + up.y * t - com.y;
  const rz = hz + up.z * t - com.z;
  // Contact-patch velocity v + w × r.
  const vpx = v.x + w.y * rz - w.z * ry;
  const vpy = v.y + w.z * rx - w.x * rz;
  const vpz = v.z + w.x * ry - w.y * rx;
  const nDotV = vpx * nx + vpy * ny + vpz * nz;
  const tRate = contact ? -nDotV / (Math.max(0.5, ny) * upY) : 0;
  car.travelRate[i] = tRate;
  car.travel[i] = t;
  car.contactR[i * 3] = rx;
  car.contactR[i * 3 + 1] = ry;
  car.contactR[i * 3 + 2] = rz;

  let fX = 0;
  let fY = 0;
  let fZ = 0;
  let load = 0;
  if (contact) {
    const k = front ? SUSP.springF : SUSP.springR;
    const c = tRate > 0 ? (front ? SUSP.bumpF : SUSP.bumpR) : front ? SUSP.reboundF : SUSP.reboundR;
    let f = k * t * (1 + SUSP.progressive * t * t) + car.preload[i] + c * tRate;
    f += (front ? SUSP.arbF : SUSP.arbR) * (t - car.travelPrev[i ^ 1]);
    if (t > SUSP.bumpStopTravel) f += SUSP.bumpStopK * (t - SUSP.bumpStopTravel);
    if (f < 0) f = 0;
    load = f;
    fX = up.x * f;
    fY = up.y * f;
    fZ = up.z * f;
  }

  // Wheel heading projected into the ground plane, and its lateral axis.
  const steer = car.wheelSteer[i];
  const cs = Math.cos(steer);
  const sn = Math.sin(steer);
  let fwx = fwd.x * cs + left.x * sn;
  let fwy = fwd.y * cs + left.y * sn;
  let fwz = fwd.z * cs + left.z * sn;
  const fwn = fwx * nx + fwy * ny + fwz * nz;
  fwx -= nx * fwn;
  fwy -= ny * fwn;
  fwz -= nz * fwn;
  const fwl = 1 / (Math.sqrt(fwx * fwx + fwy * fwy + fwz * fwz) || 1);
  fwx *= fwl;
  fwy *= fwl;
  fwz *= fwl;
  const lwx = ny * fwz - nz * fwy;
  const lwy = nz * fwx - nx * fwz;
  const lwz = nx * fwy - ny * fwx;
  const vgx = vpx - nx * nDotV;
  const vgy = vpy - ny * nDotV;
  const vgz = vpz - nz * nDotV;
  const vx = vgx * fwx + vgy * fwy + vgz * fwz;
  const vy = vgx * lwx + vgy * lwy + vgz * lwz;
  const omega = car.wheelOmega[i];
  const vRef = Math.max(Math.abs(vx), TYRE.vLow);
  const kappa = (omega * R - vx) / vRef;
  const sx = kappa / TYRE.kappaPeak;
  const sy = vy / (vRef * TYRE.tanAlphaPeak);
  const s = Math.sqrt(sx * sx + sy * sy);
  // Under the feel model the tyres only drive and brake: their side force is replaced by the model's, which
  // feelApply puts down through these same contact patches.
  const keepLat = 1 - car.arcBlend;
  const sF = car.arcBlend > 0 ? Math.sqrt(sx * sx + sy * sy * keepLat * keepLat) : s;
  let fx = 0;
  let fy = 0;
  let mu = 0;
  let Kx = 0;
  if (contact && load > 1) {
    mu = car.wheelMu[i] * Math.pow(TYRE.loadRef / Math.max(load, 300), TYRE.loadSens);
    const mf = magicFormula(sF);
    const fMag = mu * load * mf;
    const sc = sF > 1e-4 ? sF : 1e-4;
    const cx = sx / sc;
    if (sF > 1e-6) {
      fx = fMag * cx;
      fy = ((-fMag * sy) / sF) * keepLat * keepLat;
    }
    // Secant longitudinal stiffness Fx/κ of the combined-slip curve: equal to the tyre's true stiffness at small slip
    // and falling away as it saturates. The wheel-speed update below is implicit in this stiffness, which keeps
    // crawling speeds stable without holding a wheel back once it is asked for more than the tyre can give.
    Kx = (mu * load * mf) / (sc * TYRE.kappaPeak);
    fX += fwx * fx + lwx * fy;
    fY += fwy * fx + lwy * fy;
    fZ += fwz * fx + lwz * fy;
    const vgLen = Math.sqrt(vgx * vgx + vgy * vgy + vgz * vgz);
    if (vgLen > 0.3) {
      const crr = (-(car.wheelRoll[i] + car.wheelRollV[i] * vgLen) * load) / vgLen;
      fX += vgx * crr;
      fY += vgy * crr;
      fZ += vgz * crr;
    }
  }
  if (contact) {
    const F = car.force;
    const Tq = car.torque;
    F.x += fX;
    F.y += fY;
    F.z += fZ;
    Tq.x += ry * fZ - rz * fY;
    Tq.y += rz * fX - rx * fZ;
    Tq.z += rx * fY - ry * fX;
  }

  // Wheel spin: implicit in the linearised tyre stiffness so low speeds stay stable.
  const Iw = (front ? TYRE.inertiaF : TYRE.inertiaR) + car.reflected[i];
  // The road under the wheel is itself accelerating with the car. Solving for the slip at the END of the step needs
  // that term too; without it every wheel trails the road by one step's worth of speed, which the stiff low-speed
  // tyre turns into hundreds of newtons of phantom drag under acceleration (and phantom thrust under braking).
  const aw = car.accelW;
  const aRoad = aw.x * fwx + aw.y * fwy + aw.z * fwz;
  const hl = (h * Kx * R * R) / (Iw * vRef);
  const denom = 1 + hl;
  let omega1 = omega + ((h * (car.driveTorque[i] - fx * R)) / Iw + ((aRoad * h) / R) * hl) / denom;
  const tb = car.brakeTorque[i];
  if (tb > 0) {
    // The brake torque is part of the same implicit balance (otherwise the tyre has to produce `denom`× the brake
    // force to hold the wheel, which locks it far too early at low speed).
    const dw = (tb * h) / Iw / denom;
    if (Math.abs(omega1) <= dw) omega1 = 0;
    else omega1 -= (omega1 > 0 ? 1 : -1) * dw;
  }
  car.wheelOmega[i] = omega1;
  car.tyreFx[i] = fx;
  car.tyreFy[i] = fy;
  car.slipPower[i] += Math.abs(fx * (omega * R - vx)) + Math.abs(fy * vy);

  wheel.slipRatio = kappa;
  wheel.slipAngle = Math.atan2(vy, Math.abs(vx) + 0.05);
  wheel.slip = contact ? s : 0;
  wheel.load = load;
  wheel.contact = contact;
  wheel.locked = contact && Math.abs(omega1) < 0.5 && Math.abs(vx) > 3 && (st.engine.brake > 0.05 || car.handbrake > 0);
  wheel.spinning = contact && (front ? T.frontDrive > 0 : T.rearDrive > 0) && kappa > 0.25 && car.throttleEff > 0.1;
  return contact;
}

/** Downforce, drag and floor contact. Separate function so its vector calls stay within V8's inlining budget. */
function aeroAndFloor(car: PhysCar): void {
  const T = car.tune;
  const AERO = T.AERO;
  const SUSP = T.SUSP;
  const st = car.state;
  const v = st.velocity;
  const w = st.angularVelocity;
  const com = car.com;
  const fwd = car.fwd;
  const left = car.left;
  const up = car.up;
  const v2 = v.lengthSq();
  const dmg = st.damage;
  const aeroBase = AERO.cl * v2 * car.aeroFactor * (1 - 0.3 * dmg.floor);
  const dfFront = aeroBase * AERO.frontShare * (1 - 0.8 * dmg.frontWing) * (1 - car.dirtyAir);
  const dfRear = aeroBase * (1 - AERO.frontShare) * (1 - 0.8 * dmg.rearWing);
  if (v2 > 1) {
    _p.copy(_o).addScaledVector(fwd, T.frontAxleZ);
    _r.subVectors(_p, com);
    _f.copy(up).multiplyScalar(-dfFront);
    car.applyForce(_f, _r);
    _p.copy(_o).addScaledVector(fwd, T.rearAxleZ);
    _r.subVectors(_p, com);
    _f.copy(up).multiplyScalar(-dfRear);
    car.applyForce(_f, _r);

    const bottoming = st.chassis.bottoming;
    const drag = AERO.cd * v2 * (1 - car.slipstream) * (1 + 0.25 * dmg.frontWing) + bottoming * AERO.bottomingDrag;
    const vLen = Math.sqrt(v2);
    _f.copy(v).multiplyScalar(-drag / vLen);
    _r.copy(up).multiplyScalar(AERO.dragHeight);
    car.applyForce(_f, _r);
  }

  /* ── floor ── */
  let minClear = 1;
  for (let c = 0; c < 4; c++) {
    const fc = T.floor[c];
    _p.copy(_o).addScaledVector(left, fc[0]).addScaledVector(fwd, fc[1]).addScaledVector(up, T.rideHeight);
    const clearance = _p.y - car.groundY[fc[2]];
    if (clearance < minClear) minClear = clearance;
    if (clearance < 0 && car.anyContact) {
      _r.subVectors(_p, com);
      _vp.crossVectors(w, _r).add(v);
      const fPlank = -SUSP.plankK * clearance + SUSP.plankC * Math.max(0, -_vp.y);
      _f.set(0, fPlank, 0);
      car.applyForce(_f, _r);
    }
  }
  if (minClear < car.minClearance) car.minClearance = minClear;
}

export function substepCar(car: PhysCar, h: number): void {
  const T = car.tune;
  const B = T.BRAKES;
  const st = car.state;
  const q = st.quaternion;
  const v = st.velocity;
  const w = st.angularVelocity;
  const com = car.com;
  const wheels = st.wheels;
  const brake = st.engine.brake;
  const throttle = car.throttleEff;

  updateAxes(car);
  car.upY = Math.max(0.35, car.up.y);
  car.stepH = h;
  originOf(car, _o);
  car.force.set(0, -car.mass * GRAVITY, 0);
  car.torque.set(0, 0, 0);

  computeDrive(car, h);

  /* ── aids that modulate wheel torques (use last substep's slip) ── */
  const absOn = (car.assists.abs || st.engine.autoBrake) && brake > 0.05 && st.speedAbs > 2;
  for (let i = 0; i < 4; i++) {
    if (absOn) {
      if (wheels[i].slipRatio < B.absRelease) car.absFactor[i] = Math.max(0.05, car.absFactor[i] - 14 * h);
      else car.absFactor[i] = Math.min(1, car.absFactor[i] + 5 * h);
    } else car.absFactor[i] = 1;
    car.brakeTorque[i] = brake * (i < 2 ? B.torqueF : B.torqueR) * car.absFactor[i] + (i >= 2 ? car.handbrake * B.handbrake : 0);
  }
  const tc = car.tcMode;
  if (tc !== 'off') {
    const threshold = tc === 'full' ? 0.1 : 0.13;
    let slip = 0;
    if (T.frontDrive > 0) slip = Math.max(wheels[0].slipRatio, wheels[1].slipRatio);
    // ('front' still catches the rear wheels at a crawl or off the road, where spinning them only digs the car in.)
    if (T.rearDrive > 0 && (tc !== 'front' || st.speedAbs < 7 || st.track.wheelsOff >= 2)) slip = Math.max(slip, wheels[2].slipRatio, wheels[3].slipRatio);
    // Floor at 0.25 so a car buried in gravel can still dig itself out.
    const target = slip > threshold && throttle > 0.05 ? clamp(1 - (slip - threshold) / 0.12, 0.2, 1) : 1;
    car.tcFactor += clamp(target - car.tcFactor, -30 * h, 5 * h);
  }

  /* ── the feel model's push along the direction of travel, and the edge save ── */
  if (car.compAccel !== 0 && st.speedAbs > 1) car.force.addScaledVector(v, (car.mass * car.compAccel) / st.speedAbs);
  if (car.helpAx !== 0 || car.helpAz !== 0) {
    car.force.x += car.mass * car.helpAx;
    car.force.z += car.mass * car.helpAz;
  }

  /* ── wheels: suspension + tyres ── */
  let anyContact = false;
  car.travelPrev.set(car.travel);
  for (let i = 0; i < 4; i++) {
    if (wheelSubstep(car, i)) anyContact = true;
  }
  car.anyContact = anyContact;
  // The feel model's side force and yaw moment, put down through the four contact patches.
  if (car.arcBlend > 0) feelApply(car);

  aeroAndFloor(car);

  /* ── integrate ── */
  car.accelW.copy(car.force).multiplyScalar(car.invMass);
  v.addScaledVector(car.force, car.invMass * h);
  _qi.copy(q).conjugate();
  _tl.copy(car.torque).applyQuaternion(_qi);
  _wl.copy(w).applyQuaternion(_qi);
  const invI = car.invInertia;
  _wl.x += _tl.x * invI.x * h;
  _wl.y += _tl.y * invI.y * h;
  _wl.z += _tl.z * invI.z * h;
  w.copy(_wl).applyQuaternion(q).multiplyScalar(1 - car.angularDamping * h);
  com.addScaledVector(v, h);
  const hx = w.x * h * 0.5;
  const hy = w.y * h * 0.5;
  const hz = w.z * h * 0.5;
  const qx = q.x;
  const qy = q.y;
  const qz = q.z;
  const qw = q.w;
  q.set(qx + (hx * qw + hy * qz - hz * qy), qy + (-hx * qz + hy * qw + hz * qx), qz + (hx * qy - hy * qx + hz * qw), qw + (-hx * qx - hy * qy - hz * qz));
  q.normalize();

  // Emergency: fell through the world.
  const gMin = Math.min(car.groundY[0], car.groundY[1], car.groundY[2], car.groundY[3]);
  if (com.y < gMin - 0.6) {
    com.y = gMin + T.comHeight;
    if (v.y < 0) v.y = 0;
  }
}

/* ────────────────────────────────────────────────────────────────────────────────────────────
 * finish: once per step
 * ──────────────────────────────────────────────────────────────────────────────────────────── */

export function finishCar(car: PhysCar, ctx: SimContext, dt: number): void {
  const T = car.tune;
  const TYRE = T.TYRE;
  const SUSP = T.SUSP;
  const st = car.state;
  const track = ctx.track;
  const v = st.velocity;
  const eng = st.engine;

  if (car.frozen) {
    v.set(0, 0, 0);
    st.angularVelocity.set(0, 0, 0);
    freeRev(car, dt);
    car.anyContact = true;
    car.minClearance = 1;
    car.kerbWheels = 0;
  }

  updateAxes(car);
  originOf(car, _o);
  st.position.copy(_o);
  st.speed = v.dot(car.fwd);
  st.speedAbs = v.length();
  eng.boost = car.boost;
  st.aero.slipstream = car.slipstream;
  st.aero.dirtyAir = car.dirtyAir;

  _a.subVectors(v, car.prevVel).multiplyScalar(1 / dt);
  car.prevVel.copy(v);
  _qi.copy(st.quaternion).conjugate();
  _a.applyQuaternion(_qi);
  car.accelSmooth.lerp(_a, 0.35);
  st.localAccel.copy(car.accelSmooth);

  /* ── track bookkeeping ── */
  const tr = st.track;
  refreshFrame(car, track, _o);
  const s = car.frameS;
  const L = track.length;
  const prevS = car.prevS;
  tr.s = s;
  tr.lateral = car.frameLat;
  car.prevS = s;
  tr.sector = track.sectorOf(s);
  tr.surface = track.surfaceAt(s, tr.lateral);
  tr.inPitLane = track.isInPitLane(s, tr.lateral);
  track.forwardAt(s, _fdir);
  tr.forwardSpeed = v.dot(_fdir);
  const win = MISC.lapLineWindow;
  if (prevS > L - win && s < win && tr.forwardSpeed > 0) {
    tr.lap++;
    st.tyres.age++;
  } else if (prevS < win && s > L - win && tr.forwardSpeed < 0 && tr.lap > 0) {
    tr.lap--;
  }
  tr.progress = tr.lap * L + s;
  let off = 0;
  for (let i = 0; i < 4; i++) if (!isRacingSurface(car.wheelSurface[i])) off++;
  tr.wheelsOff = off;
  const offNow = off === 4 && !car.frozen;
  if (offNow && !car.offtrackPrev) events.emit('car:offtrack', { carId: st.id, surface: tr.surface, wheelsOff: off });
  else if (!offNow && car.offtrackPrev) events.emit('car:ontrack', { carId: st.id });
  car.offtrackPrev = offNow;

  /* ── wheels ── */
  const trackTemp = ctx.trackTemp;
  const compound = st.tyres.compound;
  const data = TYRE_DATA[compound];
  const cool = (TYRE.coolBase + TYRE.coolSpeed * st.speedAbs) * (1 + ctx.wetness);
  let wearSum = 0;
  let tempFSum = 0;
  let wearFSum = 0;
  let spinning = false;
  for (let i = 0; i < 4; i++) {
    const w = st.wheels[i];
    const wl = T.wl[i];
    w.worldPos.copy(_o).addScaledVector(car.left, wl[0]).addScaledVector(car.fwd, wl[2]).addScaledVector(car.up, T.R + car.travel[i]);
    w.suspensionTravel = car.travel[i];
    w.spinRate = car.wheelOmega[i];
    w.spinAngle += car.wheelOmega[i] * dt;
    if (w.spinAngle > 1e5 || w.spinAngle < -1e5) w.spinAngle %= TAU;
    if (car.frozen) {
      w.load = car.preload[i];
      w.contact = true;
      w.slip = 0;
      w.slipRatio = 0;
      w.slipAngle = 0;
      w.locked = false;
      w.spinning = false;
    } else {
      const heat = car.slipPower[i] * TYRE.heatPerJoule * car.heatMult + w.load * st.speedAbs * TYRE.rollHeat;
      w.temp += (heat - (w.temp - trackTemp) * cool) * dt;
      w.wear = Math.min(1, w.wear + car.slipPower[i] * TYRE.wearPerJoule * data.wearRate * car.wearMult * car.wheelWearMult[i] * dt);
    }
    if (w.locked !== car.lockedPrev[i]) {
      car.lockedPrev[i] = w.locked;
      events.emit('car:lockup', { carId: st.id, wheel: i, active: w.locked });
    }
    if (w.spinning) spinning = true;
    wearSum += w.wear;
    tempFSum += tempFactor(w.temp, data.optimalTemp);
    wearFSum += wearFactor(w.wear);
  }
  st.tyres.wear = wearSum * 0.25;
  st.tyres.gripFactor = data.grip * tempFSum * 0.25 * wearFSum * 0.25;

  /* ── chassis flags & edge events ── */
  feelLanding(car, dt);
  (eng as { boostStore?: number }).boostStore = car.boostStore;
  const ch = st.chassis;
  const airborne = !car.anyContact;
  if (airborne !== car.airbornePrev) {
    car.airbornePrev = airborne;
    events.emit('car:airborne', { carId: st.id, airborne });
  }
  ch.airborne = airborne;
  ch.kerbRumble = car.kerbWheels > 0 ? clamp01(car.kerbWheels / 2) * clamp01(st.speedAbs / 40) : 0;
  const bottoming = car.frozen ? 0 : clamp01((SUSP.bottomingClearance - car.minClearance) / SUSP.bottomingClearance) * clamp01(st.speedAbs / 30);
  ch.bottoming = bottoming;
  if (bottoming > 0.25 && car.bottomingCooldown <= 0) {
    car.bottomingCooldown = MISC.bottomingEventInterval;
    events.emit('car:bottoming', { carId: st.id, intensity: bottoming });
  }
  if (spinning !== car.wheelspinPrev) {
    car.wheelspinPrev = spinning;
    events.emit('car:wheelspin', { carId: st.id, active: spinning });
  }
  if (eng.limiter !== car.limiterPrev) {
    car.limiterPrev = eng.limiter;
    events.emit('car:limiter', { carId: st.id, active: eng.limiter });
  }
}
