/**
 * Per-car simulation: input processing & driver aids, powertrain, suspension, tyres, aero, integration and bookkeeping.
 * Split into three phases called by VehiclePhysics: prepareCar (once per step), substepCar (SUBSTEPS × per step),
 * finishCar (once per step). No allocations in any of them. Every number a car uses comes from its CarTune.
 */
import * as THREE from 'three';
import { CAR, DRS, GRAVITY, TYRE_DATA } from '../core/constants';
import { events } from '../core/events';
import { TAU, clamp, clamp01, lerp, smoothstep } from '../core/math';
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
import { MISC, type CarTune } from './tuning';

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

/**
 * The feel model (Assists.arcade): every number here is something the player feels directly.
 * Angles in rad, accelerations in g.
 */
export const ARC = {
  /** Angle of the nose to the direction of travel at the end of the steering zone. */
  steerAngle: 0.1,
  /** How hard the nose is driven to the asked angle (1/s²) and how firmly it is damped (1/s). Higher = snappier. */
  kb: 110,
  kd: 16.5,
  /** How fast the asked angle may grow and shrink (rad/s): the swing of the tail. */
  easeOut: 2.6,
  easeBack: 3.6,
  yawMax: 30,
  /** Sideways acceleration at the end of the steering zone, and the extra a full slide adds. */
  grip: 2.2,
  gripDrift: 0.35,
  /** Deceleration a full-angle slide costs. */
  scrub: 0.03,
  /** Extra push (g) while the angle is inside the sweet zone: sliding well is the fastest way round. */
  sweetPush: 0.22,
  /** Extra acceleration (g) at a standstill on full throttle, fading to nothing at topSpeed (m/s). */
  thrust: 0.5,
  topSpeed: 90,
  /** Share of the corner the pilot brakes for (1 = arrives at exactly the speed the model can turn). */
  entry: 0.84,
  /** The sweet zone of slide angle, as shares of the car's full angle: the push charges fastest inside it. */
  sweetLo: 0.45,
  sweetHi: 0.9,
};

const KICK = true;
/** Gains of the drift pilot (Assists.driftPilot). Angles in rad. */
export const PILOT = {
  /** Share of the travel that is plain steering, and the curve of the slide zone beyond it. */
  gripZone: 0.55,
  curve: 1.15,
  /** Hands: front slip command per rad of attitude error, and per rad/s of tail speed. */
  kp: 5.5,
  kd: 0.55,
  /** Extra steering lock (x the car's own). */
  lockGain: 1.3,
  /** Handbrake: attitude error that calls for a pull, tail speed below which it is still needed, gap between pulls (s). */
  kickErr: 0.2,
  kickRate: 0.5,
  kickGap: 0.4,
  /** Yaw help: rad/s² per rad of error, per rad/s of tail speed, and its ceiling. */
  ka: 26,
  kad: 5,
  aMax: 7,
  /** Throttle starts to ease this far past the asked angle. */
  footMargin: 0.07,
  /** Tightening: input beyond which the pilot sheds speed, brake at full input, and the speed (m/s) it will not go below. */
  tightFrom: 0.88,
  tightBrake: 0.25,
  tightFloor: 12,
  /** Exit push: seconds of slide for a full charge, and its acceleration (m/s²). */
  /** Drift grip and edge help at full strength (m/s²). */
  gripAcc: 7,
  edgeAcc: 6,
  boostCharge: 1.0,
  boostAcc: 7,
  /** Share of (lateral g × tan slide) that is rear-tyre scrub. */
  compShare: 0.5,
};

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
  const steerIn = clamp(input.steer, -1, 1);
  const align = clamp01(assists.selfAlign ?? 0);
  const vel = st.velocity;
  const angVel = st.angularVelocity;
  const yawRate = angVel.x * car.up.x + angVel.y * car.up.y + angVel.z * car.up.z;
  const vLatCom = vel.x * car.left.x + vel.y * car.left.y + vel.z * car.left.z;
  const vLong = vel.x * car.fwd.x + vel.y * car.fwd.y + vel.z * car.fwd.z;
  /** Slide angle at the rear axle (rad): how far the tail is hanging out (+ = tail out to the right, nose turning left). */
  const betaRearSigned = Math.atan2(-(vLatCom + yawRate * (T.rearAxleZ - T.comZ)), Math.max(Math.abs(vLong), 3));
  const betaRear = Math.abs(betaRearSigned);
  // How fast the slide is growing (rad/s), lightly filtered: the foot and the hands react to where the tail is going.
  const betaRate = (betaRear - car.betaPrev) / dt;
  car.betaPrev = betaRear;
  car.betaRate += (betaRate - car.betaRate) * Math.min(1, dt * 12);
  const betaAhead = betaRear + 0.22 * Math.max(0, car.betaRate);
  let lock: number;
  let target: number;
  let rate = S.rate;
  /* ── drift pilot: the input is an attitude, not a wheel angle ── */
  const pilot = !!assists.driftPilot && !car.frozen && racing;
  const pilotFade = smoothstep(4, 11, speedAbs);
  const arcade = !!assists.driftPilot && !car.frozen && racing && !!assists.arcade;
  car.arcBlend = arcade ? pilotFade : 0;
  car.arcRoll = 0;
  if (!arcade) car.arcSlide = 0;
  let pilotTarget = 0;
  if (pilot) {
    // Two zones. Up to PILOT.gripZone of the travel is steering: the ask stays inside what the tyres grip, so the
    // car changes line quickly without sliding. Beyond it is the slide, from the edge of grip up to the full angle.
    const ax = Math.abs(steerIn);
    const grip = arcade ? ARC.steerAngle : Math.atan(S.tanPeak) * 0.8;
    const full = Math.max(grip + 0.05, (assists.driftMax ?? 0.7) * T.slide);
    const z = PILOT.gripZone;
    if (arcade) {
      // One smooth curve, no corner in it: gentle near the middle (steering), steepening into the slide. PILOT.gripZone
      // is where the ask reaches the edge of the steering range; the curve and its slope are continuous through it.
      const k = clamp(ARC.steerAngle / (full * Math.max(z, 0.1)), 0.05, 0.9);
      const want = Math.sign(steerIn) * full * (k * ax + (1 - k) * ax * ax * ax);
      // The tail swings to it rather than snapping: a rate limit, quicker to gather the car up than to throw it.
      const d = want - car.pilotEase;
      const back = Math.abs(want) < Math.abs(car.pilotEase);
      const lim = (back ? ARC.easeBack : ARC.easeOut) * T.arcTurn * dt;
      car.pilotEase += clamp(d, -lim, lim);
      pilotTarget = car.pilotEase;
    } else {
      pilotTarget = Math.sign(steerIn) * (ax <= z ? (ax / z) * grip : grip + Math.pow((ax - z) / (1 - z), PILOT.curve) * (full - grip));
    }
    const rs = (betaRearSigned - car.betaSPrev) / dt;
    car.betaSRate += (rs - car.betaSRate) * Math.min(1, dt * 14);
  } else {
    car.betaSRate = 0;
    car.pilotEase = 0;
  }
  car.betaSPrev = betaRearSigned;
  car.pilotTarget = pilotTarget;
  if (align > 0) {
    // Caster: with light hands the front wheels follow the direction the front axle is actually travelling, so the
    // steering input commands a front slip angle (how hard the nose is pulled sideways) rather than a wheel angle.
    // A sliding car counter-steers by itself; the driver adds or removes angle on top.
    const vLat = vLatCom + yawRate * (T.frontAxleZ - T.comZ);
    const k = align * smoothstep(3, 10, speedAbs);
    const beta = Math.atan2(vLat, Math.max(Math.abs(vLong), 2.5));
    lock = lerp(S.lockRest, Math.atan(S.tanPeak * (assists.steerReach ?? 1.7)) * (1 + 0.6 * (1 - align)), smoothstep(3, 10, speedAbs));
    let cmd = steerIn;
    const guard = assists.spinGuard ?? 0;
    if (pilot) {
      // The hands: front slip angle = what a steady slide at the asked angle needs, plus a correction for where the
      // tail is now and how fast it is moving. Positive = pull the nose further in, negative = counter-steer.
      const slipLock = Math.atan(S.tanPeak * (assists.steerReach ?? 1.7));
      const e = pilotTarget - betaRearSigned;
      const hands = clamp((pilotTarget / slipLock) * 0.7, -0.8, 0.8) + e * PILOT.kp - car.betaSRate * PILOT.kd;
      cmd = lerp(steerIn, clamp(hands, -1.15, 1.15), pilotFade);
    } else if (guard > 0 && cmd * betaRearSigned > 0) cmd *= 1 - clamp01((betaAhead - guard) / 0.22);
    target = cmd * lock + k * beta;
    rate = lerp(S.rate, S.alignRate, k);
  } else if (assists.steeringAssist) {
    lock = lerp(S.lockRest, S.lockHighSpeed, smoothstep(0, 230 / 3.6, speedAbs));
    target = steerIn * lock;
    if (speedAbs > 8) {
      const rearSlip = 0.5 * (st.wheels[2].slipAngle + st.wheels[3].slipAngle);
      const excess = Math.abs(rearSlip) - S.counterSteerDeadband;
      if (excess > 0) target += clamp(Math.sign(rearSlip) * excess * S.counterSteerGain, -0.12, 0.12);
    }
  } else {
    lock = S.lockFixed;
    target = steerIn * lock;
  }
  car.steerLock = lock;
  const dmg = st.damage.suspension;
  target += 0.03 * (dmg[0] + dmg[2] - dmg[1] - dmg[3]) * clamp01(speedAbs / 20);
  // (The pilot's car has the extra steering lock a drift car is built with.)
  const lockMax = S.lockRest * (pilot ? PILOT.lockGain : 1);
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

  /* ── flick handbrake: throwing the steering hard and fast yanks the rear brakes for a moment ── */
  const dIn = (steerIn - car.steerInPrev) / dt;
  car.steerInPrev = steerIn;
  car.steerRate += (dIn - car.steerRate) * Math.min(1, dt * 30);
  if (car.handbrakeCooldown > 0) car.handbrakeCooldown -= dt;
  if (car.handbrakeTimer > 0) car.handbrakeTimer -= dt;
  if (assists.flickHandbrake && car.handbrakeCooldown <= 0 && !car.frozen && speedAbs > 11 && Math.abs(steerIn) > 0.72 && car.steerRate * Math.sign(steerIn) > (assists.flickRate ?? 3.5)) {
    car.handbrakeTimer = 0.36;
    car.handbrakeCooldown = 1.1;
  }
  car.assistYawAcc = 0;
  car.compAccel = 0;
  car.helpAx = 0;
  car.helpAz = 0;
  // (The push waits while the player is still turning hard: it is spent on the straight, not into the outside wall.)
  const pushHeld = !assists.arcade && Math.abs(steerIn) > 0.32;
  if (car.boostTimer > 0 && !pushHeld) car.boostTimer -= dt;
  eng.driftCharge = car.driftCharge / PILOT.boostCharge;
  eng.exitBoost = car.boostTimer > 0 && !pushHeld ? car.boostLevel * Math.min(1, car.boostTimer / 0.3) : 0;
  if (arcade && speedAbs > 3) {
    // ── the feel model ──
    const bC = Math.atan2(-vLatCom, Math.max(Math.abs(vLong), 3));
    const ab = Math.abs(bC);
    const full = Math.max(ARC.steerAngle + 0.05, (assists.driftMax ?? 0.7) * T.slide);
    const dr = smoothstep(ARC.steerAngle, full, ab);
    // 1. The nose goes where the thumb asks.
    if (car.anyContact) car.assistYawAcc = clamp((pilotTarget - bC) * ARC.kb * T.arcTurn - car.betaSRate * ARC.kd, -ARC.yawMax, ARC.yawMax) * car.arcBlend;
    // 2. The direction of travel swings round after the nose: sideways acceleration that grows with the angle.
    const inv = 1 / Math.max(speedAbs, 1);
    const onRoad = st.track.wheelsOff < 3;
    const aLat = Math.sign(bC) * 9.81 * ARC.grip * T.arcGrip * (onRoad ? 1 : 0.55) * Math.tanh((ab / ARC.steerAngle) * 1.15) * (1 + ARC.gripDrift * dr) * car.arcBlend * (car.anyContact ? 1 : 0);
    car.helpAx += aLat * vel.z * inv;
    car.helpAz += -aLat * vel.x * inv;
    // The body leans as if cornering at no more than ~0.8 g: the model turns harder than that, but the real load
    // transfer of such a corner would lift the inside wheels and the brakes and diff would then spin the car.
    car.arcRoll = car.mass * clamp(aLat, -7.5, 7.5) * T.comHeight * Math.cos(bC) * 0.8;
    // 3. A slide costs speed, by a set amount.
    car.compAccel -= 9.81 * ARC.scrub * dr * dr * car.arcBlend;
    car.arcSlide = dr;
    const fz = ab / full;
    if (fz >= ARC.sweetLo && fz <= ARC.sweetHi && onRoad && car.anyContact) car.compAccel += 9.81 * ARC.sweetPush * car.arcBlend;
    // 4. The car pulls harder than its engine alone would (the engine is still what you hear).
    if (car.anyContact && onRoad && eng.throttle > 0.2 && !eng.autoBrake) car.compAccel += 9.81 * ARC.thrust * T.arcThrust * eng.throttle * Math.max(0, 1 - speedAbs / (ARC.topSpeed * T.arcTop)) * car.arcBlend;
    car.latAccFilt += (Math.abs(aLat) - car.latAccFilt) * Math.min(1, dt * 10);
  }
  if (pilot && speedAbs > 8) {
    const e = pilotTarget - betaRearSigned;
    const dir = Math.sign(pilotTarget);
    const peak = Math.atan(S.tanPeak);
    // Asked for a slide the tyres will not give by steering alone: a short pull on the handbrake breaks the rear loose.
    const wantSlide = Math.abs(pilotTarget) > peak * 1.25;
    if (!arcade && wantSlide && e * dir > PILOT.kickErr && car.betaSRate * dir < PILOT.kickRate && car.handbrakeCooldown <= 0 && st.track.wheelsOff < 3) {
      const dur = clamp(0.06 + e * dir * 0.4, 0.1, 0.24);
      car.handbrakeTimer = dur;
      car.handbrakeCooldown = dur + PILOT.kickGap;
    }
    // The invisible hand (see Assists.yawAssist): only once the car is being asked to slide or already is.
    const ya = assists.yawAssist ?? 0;
    if (!arcade && ya > 0 && car.anyContact) {
      const gate = smoothstep(peak * 0.8, peak * 1.5, Math.max(Math.abs(pilotTarget), betaRear));
      car.assistYawAcc = clamp(e * PILOT.ka - car.betaSRate * PILOT.kad, -PILOT.aMax, PILOT.aMax) * ya * gate * pilotFade;
    }
    // Half the speed a slide costs is given back (see Assists.slideComp): the scrub of the rear tyres along the
    // direction of travel is their cornering force times the tangent of the slide angle.
    const comp = assists.slideComp ?? 0;
    const aw = car.accelW;
    const inv = 1 / Math.max(speedAbs, 1);
    // Leftward acceleration in the frame of the velocity.
    const aLat = (aw.x * (vel.z * inv) - aw.z * (vel.x * inv)) * 1;
    if (!arcade) car.latAccFilt += (Math.abs(aLat) - car.latAccFilt) * Math.min(1, dt * 10);
    if (!arcade && comp > 0 && car.anyContact) car.compAccel += comp * PILOT.compShare * car.latAccFilt * Math.tan(Math.min(betaRear, 0.95)) * smoothstep(peak * 0.9, peak * 1.6, betaRear);
    // Two helpers that keep a slide on the road (both are slider-controlled and off at 0).
    // 1. Drift grip: sideways acceleration, across the direction of travel, towards the side the nose points.
    //    The direction of travel then follows the nose the way the player expects, instead of the car sailing on.
    const dg = assists.driftGrip ?? 0;
    if (!arcade && dg > 0 && car.anyContact && st.track.wheelsOff < 3) {
      const a = dg * PILOT.gripAcc * Math.sin(clamp(betaRearSigned, -1, 1)) * smoothstep(peak * 0.9, peak * 1.8, betaRear);
      car.helpAx += a * vel.z * inv;
      car.helpAz += -a * vel.x * inv;
    }
    // 2. Edge help: in the outer part of the road and still moving outwards, a pull back towards the middle.
    const eh = assists.edgeHelp ?? 0;
    if (eh > 0 && car.anyContact) {
      const sm = track.sample(st.track.s, _sample);
      const half = sm.width * 0.5;
      const lat = st.track.lateral;
      const out = (vel.x * sm.left.x + vel.z * sm.left.z) * Math.sign(lat);
      const near = smoothstep(0.45, 0.95, Math.abs(lat) / half);
      if (near > 0 && out > -1) {
        const a = -Math.sign(lat) * eh * PILOT.edgeAcc * near * clamp01((out + 1) / 4);
        car.helpAx += a * sm.left.x;
        car.helpAz += a * sm.left.z;
      }
    }
    // A slide winds up a push that comes out as the car straightens: the corner costs speed, the exit gives it back.
    const push = assists.exitBoost ?? 0;
    if (push > 0) {
      const onRoad = st.track.wheelsOff < 3;
      // The better the slide (more angle, more speed), the faster it charges.
      if (arcade) {
        // Feel model: the push charges fast inside the sweet zone of angle, slowly outside it.
        const full = Math.max(ARC.steerAngle + 0.05, (assists.driftMax ?? 0.7) * T.slide);
        const f = betaRear / full;
        if (f > 0.3 && onRoad) car.driftCharge = Math.min(PILOT.boostCharge, car.driftCharge + dt * (f >= ARC.sweetLo && f <= ARC.sweetHi ? 1.5 : 0.45));
        else if (car.driftCharge > 0.2 && f < 0.3 && onRoad) {
          // Out of the slide: the push goes in at once, and on top of whatever is left of the last one.
          car.boostLevel = Math.min(1.4, clamp01(car.driftCharge / PILOT.boostCharge) * push + (car.boostTimer > 0 ? 0.35 * car.boostLevel : 0));
          car.boostTimer = 0.7 + 0.9 * Math.min(1, car.boostLevel);
          car.driftCharge = 0;
        } else if (f <= 0.3) car.driftCharge = Math.max(0, car.driftCharge - dt * 0.6);
      } else if (betaRear > peak * 1.6 && onRoad) car.driftCharge = Math.min(PILOT.boostCharge, car.driftCharge + dt * (0.55 + 0.9 * clamp01(betaRear / 0.6) * clamp01(speedAbs / 22)));
      else if (car.driftCharge > 0.2 && betaRear < peak * 1.25 && Math.abs(steerIn) < 0.5 && onRoad) {
        car.boostLevel = clamp01(car.driftCharge / PILOT.boostCharge) * push;
        car.boostTimer = 0.7 + 0.9 * car.boostLevel;
        car.driftCharge = 0;
      } else car.driftCharge = Math.max(0, car.driftCharge - dt * 0.6);
      if (car.boostTimer > 0 && !pushHeld && car.anyContact && onRoad) car.compAccel += PILOT.boostAcc * car.boostLevel * Math.min(1, car.boostTimer / 0.3);
    }
  }
  // The lever itself, for those who have a key or a button for it.
  if (input.handbrake && !car.frozen) car.handbrakeTimer = Math.max(car.handbrakeTimer, 0.1);
  const handbrake = car.handbrakeTimer > 0 && !car.frozen ? 1 : 0;

  /* ── pedals & aids ── */
  const autoThr = !!assists.autoThrottle;
  let throttle = clamp01(input.throttle);
  let brake = clamp01(input.brake);
  let autoBrake = false;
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
  if (input.pitLimiter && !car.frozen) {
    const lim = CAR.pitSpeedLimit;
    const v = st.speed;
    if (v > lim - 0.2) {
      throttle = 0;
      if (v > lim + 0.3) brake = Math.max(brake, Math.min(0.35, (v - lim) * 0.25));
    } else {
      throttle = Math.min(throttle, clamp((lim - v) * 1.0, 0.15, 1));
    }
  }
  if (assists.brakingAssist && racing && !car.frozen && st.track.forwardSpeed > 9) {
    // Looks down the road and brakes for the slowest corner in reach, using what this car can actually do; once at
    // that speed the foot holds it there instead of charging the corner.
    const v = st.track.forwardSpeed;
    // Downhill, part of the tyres' grip is already spent holding the car back.
    const aB = Math.max(3, (T.ASSIST.brakeG + Math.min(0, track.sample(st.track.s, _sample).grade) * 1.5) * GRAVITY);
    const heat = assists.entryHeat ?? 1;
    let vAllow = 1e9;
    // Planned on the radius of the road itself, not of an ideal line: whatever line the thumb takes inside the
    // road is then at least as wide as what the foot braked for.
    // The braking is done a car length and a half early, in a straight line; what is left of it fades as the
    // steering goes on (trail braking), so the front tyres are free to turn the car in.
    const early = pilot ? 11 : 7;
    for (let dd = 0; dd <= 157.5; dd += 7.5) {
      const vc = track.cornerSpeed(st.track.s + dd, arcade ? ARC.grip * T.arcGrip * ARC.entry : T.ASSIST.latG) * heat;
      const va = Math.sqrt(vc * vc + 2 * aB * Math.max(0, dd - early));
      if (va < vAllow) vAllow = va;
    }
    if (pilot) {
      // One smooth pedal instead of a switch: full throttle with room in hand, easing off as the limit comes up,
      // and brake pressure that grows from nothing once over it. No threshold to chatter across.
      const over = v - vAllow;
      throttle = Math.min(throttle, clamp01(0.15 - (over + 0.6) * 0.5));
      const b = clamp01((over - 0.2) * 0.45) * (1 - 0.6 * Math.abs(steerIn));
      if (b > 0.02) {
        brake = Math.max(brake, b);
        throttle = 0;
        autoBrake = true;
      }
    } else if (v > vAllow + 0.3) {
      brake = Math.max(brake, clamp((v - vAllow) * 0.45, 0.12, 1) * (1 - 0.6 * Math.abs(steerIn)));
      throttle = 0;
      autoBrake = true;
    } else {
      throttle = Math.min(throttle, clamp01((vAllow - v) * 0.6 + 0.12));
    }
    // Off the road the foot eases up: full power on grass only digs holes.
    if (st.track.wheelsOff >= 2) throttle = Math.min(throttle, 0.5);
  }
  if (autoThr && !arcade && (assists.driftAngle ?? 0) > 0 && !car.frozen && speedAbs > 6) {
    // The automatic foot is a driver's foot: flat while the car can take it, feathered as the tail swings past the
    // angle it is asked to hold. Only the rear-drive share is eased; front-drive torque pulls a slide straight.
    // Hold the steering into the corner and the foot lets the tail hang out; let go and it gathers the car up.
    const b0 = pilot ? Math.abs(pilotTarget) + PILOT.footMargin : lerp(0.1, assists.driftAngle as number, clamp01(Math.abs(steerIn) * 1.5));
    const ease = clamp01((betaAhead - b0) / 0.2);
    throttle = Math.min(throttle, 1 - ease * (1 - 0.06) * Math.sqrt(T.rearDrive));
  }
  if (pilot && !arcade && speedAbs > 6) {
    // Asking for more than the tyres can turn at this speed means "tighter": past the middle of the travel the
    // pilot comes off the throttle and then leans on the brakes, so pulling further always turns the car harder.
    const ask = Math.abs(steerIn);
    const dump = smoothstep(PILOT.tightFrom, 1, ask);
    const crawl = 1 - smoothstep(PILOT.tightFloor, PILOT.tightFloor + 5, speedAbs);
    throttle = Math.min(throttle, Math.max(1 - dump * 1.1, crawl));
    const b = PILOT.tightBrake * dump * dump * smoothstep(PILOT.tightFloor + 1, PILOT.tightFloor + 7, speedAbs);
    if (b > 0.03) {
      brake = Math.max(brake, b);
      throttle = 0;
      autoBrake = true;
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
  if (forwardOnly && gear < 1) {
    newGear = 1;
  } else if (assists.shiftBrake && !auto) {
    // Sequential box with a queue: the driver asks for a gear; a downshift that would over-rev waits, and the car
    // brakes at the limit until the revs fit. Asking for the gear early is the braking point.
    if (input.gearUp) car.targetGear = Math.min(nG, car.targetGear + 1);
    if (input.gearDown) car.targetGear = Math.max(1, car.targetGear - 1);
    const tg = car.targetGear;
    if (tg < gear) {
      const rpmWheel = Math.max(rpmRoad, rpm);
      const rpmInTarget = (rpmWheel * T.ratios[tg - 1]) / T.ratios[gear - 1];
      if (rpmInTarget > E.downshiftMaxRpm) {
        brake = Math.max(brake, 1 - 0.55 * Math.abs(steerIn));
        throttle = 0;
        autoBrake = true;
      }
      if (car.shiftTimer <= 0 && (rpmWheel * T.ratios[gear - 2]) / T.ratios[gear - 1] <= E.downshiftMaxRpm) newGear = gear - 1;
    } else if (tg > gear && car.shiftTimer <= 0) {
      newGear = gear + 1;
    }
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
      if (KICK && sliding && !car.arcKicked && gear > 1 && (rpmRoad * T.ratios[gear - 2]) / T.ratios[gear - 1] <= E.limiter * 0.96) {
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
  if (!assists.shiftBrake || auto) car.targetGear = Math.max(1, eng.gear);

  /* ── automatic pedals: a foot takes time to travel ── */
  if (autoThr) {
    if (car.frozen) {
      // Held on the grid: sit at launch revs instead of on the limiter.
      throttle = clamp01((E.launchRpm - E.idle) / (E.limiter + 400 - E.idle));
      car.autoThrottleLevel = throttle;
      car.autoBrakeLevel = 0;
    } else {
      car.autoBrakeLevel += clamp(brake - car.autoBrakeLevel, -12 * dt, 9 * dt);
      const thrTarget = car.autoBrakeLevel > 0.04 || handbrake > 0 ? 0 : throttle;
      car.autoThrottleLevel += clamp(thrTarget - car.autoThrottleLevel, -14 * dt, 5.5 * dt);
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

  /* ── DRS (only ever available if a circuit defines zones) ── */
  const drs = st.drs;
  let open = drs.open;
  if (!drs.available || brake > 0.2) open = false;
  else if (input.drs || assists.drsAssist) open = true;
  if (open !== drs.open) {
    drs.open = open;
    events.emit('car:drs', { carId: st.id, open });
  }
  st.ers.mode = input.ersMode;
  st.ers.deploying = false;
  st.ers.harvesting = false;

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
  const tdF = T.diffLockF * (om[0] - om[1]);
  const tdR = T.diffLockR * (om[2] - om[3]);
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
  // Height / normal interpolated straight from the stored samples (track.sample() is call-heavy).
  const samples = track.samples;
  const count = samples.length;
  const kf = _proj.s / track.spacing;
  const kFloor = Math.floor(kf);
  const u = kf - kFloor;
  const a = samples[kFloor % count];
  const b = samples[(kFloor + 1) % count];
  let gy = a.position.y + (b.position.y - a.position.y) * u;
  const kerb = surf === 'kerb';
  if (kerb) gy += MISC.kerbHeight + MISC.kerbAmplitude * Math.sin(_proj.s * (TAU / MISC.kerbWavelength));
  else if (surf === 'gravel') gy -= MISC.gravelSink;
  car.groundY[i] = gy;
  const an = a.normal;
  const bn = b.normal;
  const gn = car.groundNormal[i];
  const gx = an.x + (bn.x - an.x) * u;
  const gyn = an.y + (bn.y - an.y) * u;
  const gz = an.z + (bn.z - an.z) * u;
  const gl = 1 / (Math.sqrt(gx * gx + gyn * gyn + gz * gz) || 1);
  gn.x = gx * gl;
  gn.y = gyn * gl;
  gn.z = gz * gl;
  wheelGrip(car, i);
  car.wheelRoll[i] = SURFACE_ROLL[surf] + 0.004 * wet;
  car.wheelRollV[i] = SURFACE_ROLL_V[surf];
  car.wheelWearMult[i] = SURFACE_WEAR[surf];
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
    SURFACE_GRIP[car.wheelSurface[i]] *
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
  // Under the feel model the tyres only drive and brake: their side force is replaced by the model's.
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
  const dfRear = aeroBase * (1 - AERO.frontShare) * (1 - 0.8 * dmg.rearWing) * (st.drs.open ? DRS.downforceLossFactor : 1);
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
    const drag = AERO.cd * v2 * (st.drs.open ? DRS.dragReductionFactor : 1) * (1 - car.slipstream) * (1 + 0.25 * dmg.frontWing) + bottoming * AERO.bottomingDrag;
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

  /* ── the pilot's helpers ── */
  if (car.assistYawAcc !== 0) car.torque.addScaledVector(car.up, car.assistYawAcc / car.invInertia.y);
  if (car.compAccel !== 0 && st.speedAbs > 1) car.force.addScaledVector(v, (car.mass * car.compAccel) / st.speedAbs);
  if (car.arcRoll !== 0) car.torque.addScaledVector(car.fwd, car.arcRoll);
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
  w.copy(_wl).applyQuaternion(q).multiplyScalar(1 - 0.25 * h);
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
