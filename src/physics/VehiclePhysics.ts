/**
 * Vehicle dynamics for up to 20 cars — Agent 4. Implements IVehiclePhysics (and therefore ICarService).
 * Fixed-step (PHYSICS_DT) with SUBSTEPS internal substeps; zero allocations in step().
 */
import * as THREE from 'three';
import { GRAVITY, GRID_SIZE, type TyreCompound } from '../core/constants';
import { specOf } from '../core/cars';
import { events } from '../core/events';
import type { TrackProjection, TrackSpline } from '../core/track/TrackSpline';
import type { Assists, CarEntryConfig, CarState, DriverInput, IVehiclePhysics, World } from '../core/types';
import { copyInput, createEmptyCarState } from '../core/world';
import { finishCar, makeScratchSample, originOf, prepareCar, substepCar, updateAxes, type SimContext } from './CarSim';
import { resolveCarPair, resolveWalls } from './Collisions';
import { PhysCar } from './PhysCar';
import { MISC, SUBSTEPS, WAKE, buildTune, type CarTune } from './tuning';

type SessionWorld = Pick<World, 'trackDef' | 'track' | 'teams' | 'drivers' | 'teamById' | 'driverById' | 'config'>;

const DEFAULT_ASSISTS: Assists = {
  tractionControl: 'off',
  abs: false,
  autoGears: true,
  steeringAssist: false,
  brakingAssist: false,
  racingLine: 'off',
  pitAssist: false,
  ersAssist: true,
  drsAssist: true,
};

const _sample = makeScratchSample();
const _proj: TrackProjection = { s: 0, lateral: 0, distance: 0 };
const _up = new THREE.Vector3(0, 1, 0);
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _pt = new THREE.Vector3();
const _nm = new THREE.Vector3();

export class VehiclePhysics implements IVehiclePhysics {
  private cars: PhysCar[] = [];
  private states: CarState[] = [];
  private world: SessionWorld | null = null;
  private track: TrackSpline | null = null;
  private ctx: SimContext | null = null;
  private readonly pairCooldown = new Float64Array(GRID_SIZE * GRID_SIZE);
  private time = 0;
  private readonly tunes = new Map<string, CarTune>();

  /* ─────────────────────────────── session ─────────────────────────────── */

  createSession(world: SessionWorld, entries: CarEntryConfig[]): CarState[] {
    this.world = world;
    this.track = world.track;
    this.time = 0;
    this.pairCooldown.fill(-1e9);
    this.ctx = {
      track: world.track,
      wetness: 0,
      trackTemp: 38,
      time: 0,
      phaseFrozen: false,
      fuelFloor: world.config.laps > 70 ? 0 : 0.5,
    };
    const isRace = world.config.sessionType === 'race';
    this.cars = [];
    this.states = [];
    for (const e of entries) {
      const st = createEmptyCarState(e.carId, e.driverId, e.teamId, e.isPlayer, e.compound);
      st.gridPosition = e.gridPosition;
      const team = world.teamById[e.teamId] ?? world.teams[0];
      const driver = world.driverById[e.driverId] ?? world.drivers[0];
      const spec = specOf(team.carId);
      let tune = this.tunes.get(spec.id);
      if (!tune) {
        tune = buildTune(spec);
        this.tunes.set(spec.id, tune);
      }
      st.specId = spec.id;
      st.fuel = isRace ? spec.fuel : spec.fuel * 0.6;
      st.engine.idleRpm = tune.ENGINE.idle;
      st.engine.maxRpm = tune.ENGINE.limiter;
      st.engine.gears = tune.gears;
      st.engine.rpm = tune.ENGINE.idle;
      for (const w of st.wheels) w.temp = tune.TYRE.startTemp;
      const car = new PhysCar(st, team, driver, DEFAULT_ASSISTS, tune);
      const weight = car.mass * GRAVITY;
      for (let i = 0; i < 4; i++) car.preload[i] = weight * (i < 2 ? tune.SUSP.frontShare : 1 - tune.SUSP.frontShare) * 0.5;
      this.cars[e.carId] = car;
      this.states[e.carId] = st;
      this.placeAt(car, world.track.wrapS(-20 - 8 * e.carId), 0, true);
    }
    return this.states;
  }

  setInput(carId: number, input: DriverInput): void {
    const c = this.cars[carId];
    if (c) copyInput(input, c.state.input);
  }

  setAssists(carId: number, assists: Assists): void {
    const c = this.cars[carId];
    if (c) Object.assign(c.assists, assists);
  }

  dispose(): void {
    this.cars = [];
    this.states = [];
    this.world = null;
    this.track = null;
    this.ctx = null;
  }

  /* ─────────────────────────────── step ─────────────────────────────── */

  step(world: World, dt: number): void {
    const ctx = this.ctx;
    const track = this.track;
    if (!ctx || !track) return;
    const cars = this.cars;
    const n = cars.length;
    this.time += dt;
    ctx.time = this.time;
    ctx.wetness = world.env.weather.wetness;
    ctx.trackTemp = world.env.weather.trackTempC;
    const phase = world.race ? world.race.phase : 'idle';
    ctx.phaseFrozen = phase === 'formation' || phase === 'lights';

    for (let i = 0; i < n; i++) {
      const car = cars[i];
      if (!car) continue;
      if (ctx.phaseFrozen && !car.state.chassis.held) car.state.chassis.held = true;
      if (car.state.input.reset || car.wantReset) {
        car.wantReset = false;
        this.resetCar(i);
      }
    }

    this.computeNeighbours();

    for (let i = 0; i < n; i++) {
      const car = cars[i];
      if (car) prepareCar(car, ctx, dt);
    }
    const h = dt / SUBSTEPS;
    for (let sub = 0; sub < SUBSTEPS; sub++) {
      for (let i = 0; i < n; i++) {
        const car = cars[i];
        if (car && !car.frozen) substepCar(car, h);
      }
    }
    for (let i = 0; i < n; i++) {
      const car = cars[i];
      if (car && !car.frozen) resolveWalls(car, track);
    }
    for (let i = 0; i < n; i++) {
      const a = cars[i];
      if (!a || a.parked || a.ghostTimer > 0) continue;
      for (let j = i + 1; j < n; j++) {
        const b = cars[j];
        if (!b || b.parked || b.ghostTimer > 0) continue;
        const impulse = resolveCarPair(a, b);
        if (impulse > 400) this.emitCollision(a, b, impulse);
      }
    }
    for (let i = 0; i < n; i++) {
      const car = cars[i];
      if (car) finishCar(car, ctx, dt);
    }
  }

  private emitCollision(a: PhysCar, b: PhysCar, impulse: number): void {
    const key = a.state.id * GRID_SIZE + b.state.id;
    if (key < 0 || key >= this.pairCooldown.length) return;
    if (this.time - this.pairCooldown[key] < 0.4) return;
    this.pairCooldown[key] = this.time;
    const ca = a.state.collision;
    const cb = b.state.collision;
    events.emit('car:collision', { carId: a.state.id, withCar: b.state.id, impulse, point: ca.point.clone(), normal: ca.normal.clone() });
    events.emit('car:collision', { carId: b.state.id, withCar: a.state.id, impulse, point: cb.point.clone(), normal: cb.normal.clone() });
  }

  /**
   * Slipstream and dirty air. A car punches a hole in the air that trails behind it along its own direction of
   * travel, widening and filling back in with distance. Sitting in that hole cuts drag (and the air the wings and
   * radiator see); following through a corner in it costs front downforce.
   */
  private computeNeighbours(): void {
    const cars = this.cars;
    const track = this.track!;
    const n = cars.length;
    for (let i = 0; i < n; i++) {
      const car = cars[i];
      if (!car) continue;
      updateAxes(car);
    }
    const range = WAKE.range;
    for (let i = 0; i < n; i++) {
      const car = cars[i];
      if (!car) continue;
      car.slipstream = 0;
      car.dirtyAir = 0;
      const st = car.state;
      const speed = st.speed;
      if (car.frozen || speed < 12) continue;
      const curv = Math.abs(track.sample(st.track.s, _sample).curvature);
      const cornering = curv > 0.003 ? Math.min(1, curv / 0.012) : 0;
      const gapDist = speed * WAKE.dirtyAirTime;
      let slip = 0;
      let dirty = 0;
      for (let j = 0; j < n; j++) {
        if (j === i) continue;
        const other = cars[j];
        if (!other || other.parked || other.ghostTimer > 0) continue;
        const ov = other.state.velocity;
        const oSpeed = Math.sqrt(ov.x * ov.x + ov.z * ov.z);
        if (oSpeed < 12) continue;
        // Position of this car in the wake frame of the other: `behind` along the other's direction of travel.
        const dx = car.com.x - other.com.x;
        const dz = car.com.z - other.com.z;
        if (dx * dx + dz * dz > range * range) continue;
        const ux = ov.x / oSpeed;
        const uz = ov.z / oSpeed;
        const behind = -(dx * ux + dz * uz) - other.tune.halfLength - car.tune.halfLength;
        if (behind < -1 || behind > range) continue;
        const d = Math.max(0, behind);
        const across = Math.abs(dx * -uz + dz * ux);
        const half = WAKE.halfWidth + WAKE.spread * d;
        const overlap = Math.exp(-(across * across) / (half * half));
        // A wake only helps a car that is travelling with it, and a faster hole is a deeper hole.
        const withIt = Math.max(0, (car.fwd.x * ux + car.fwd.z * uz));
        const depth = Math.exp(-d / (range * 0.42)) * overlap * withIt * Math.min(1, oSpeed / 30);
        if (depth > slip) slip = depth;
        if (cornering > 0) {
          const ds = track.deltaS(st.track.s, other.state.track.s);
          if (ds > 0 && ds < gapDist && Math.abs(other.state.track.lateral - st.track.lateral) < 5) {
            const f = (1 - ds / gapDist) * cornering;
            if (f > dirty) dirty = f;
          }
        }
      }
      car.slipstream = slip * WAKE.max;
      car.dirtyAir = dirty * WAKE.dirtyAirMax;
    }
  }

  /* ─────────────────────────────── ICarService ─────────────────────────────── */

  holdCar(carId: number, held: boolean): void {
    const c = this.cars[carId];
    if (!c) return;
    c.state.chassis.held = held;
    if (held) {
      c.state.velocity.set(0, 0, 0);
      c.state.angularVelocity.set(0, 0, 0);
      c.prevVel.set(0, 0, 0);
    }
  }

  serviceCar(carId: number, opts: { compound?: TyreCompound; repair?: boolean }): void {
    const c = this.cars[carId];
    if (!c) return;
    const st = c.state;
    if (opts.compound) {
      st.tyres.compound = opts.compound;
      st.tyres.age = 0;
      st.tyres.wear = 0;
      st.tyres.gripFactor = 1;
      for (const w of st.wheels) {
        w.wear = 0;
        w.temp = c.tune.TYRE.startTemp;
      }
    }
    if (opts.repair) {
      const d = st.damage;
      d.frontWing = 0;
      d.rearWing = 0;
      d.floor = 0;
      d.suspension[0] = d.suspension[1] = d.suspension[2] = d.suspension[3] = 0;
      d.total = 0;
      st.engine.health = 1;
      c.failed = false;
    }
    if (this.world && this.world.config.sessionType !== 'race') st.fuel = Math.max(st.fuel, c.tune.spec.fuel * 0.6);
  }

  resetCar(carId: number, s?: number): void {
    const c = this.cars[carId];
    const track = this.track;
    if (!c || !track) return;
    let at = s;
    if (at === undefined) {
      track.project(c.state.position.x, c.state.position.z, c.hintS, _proj);
      at = track.wrapS(_proj.s + 6);
    }
    this.placeAt(c, track.wrapS(at), 0, false);
    c.state.engine.gear = 1;
    c.targetGear = 1;
    c.ghostTimer = MISC.resetGhostSeconds;
    events.emit('car:reset', { carId });
  }

  retireCar(carId: number): void {
    const c = this.cars[carId];
    if (!c) return;
    c.state.status = 'retired';
    c.state.drs.open = false;
  }

  placeOnGridSlot(carId: number, slot: number): void {
    const c = this.cars[carId];
    const track = this.track;
    if (!c || !track) return;
    const g = track.gridSlot(slot);
    this.placePose(c, g.position, g.quaternion, g.s, g.lateral, true);
    c.state.engine.gear = 1;
    c.targetGear = 1;
  }

  placeInPitBox(carId: number, boxIndex: number): void {
    const c = this.cars[carId];
    const track = this.track;
    if (!c || !track) return;
    const g = track.pitBox(boxIndex);
    this.placePose(c, g.position, g.quaternion, g.s, g.lateral, true);
    c.state.engine.gear = 1;
  }

  setDrsAvailable(carId: number, available: boolean): void {
    const c = this.cars[carId];
    if (c) c.state.drs.available = available;
  }

  /* ─────────────────────────────── placement ─────────────────────────────── */

  private placeAt(car: PhysCar, s: number, lateral: number, resetLap: boolean): void {
    const track = this.track!;
    track.sample(s, _sample);
    _pos.copy(_sample.position).addScaledVector(_sample.left, lateral);
    _quat.setFromAxisAngle(_up, _sample.heading);
    this.placePose(car, _pos, _quat, s, lateral, resetLap);
  }

  private placePose(car: PhysCar, position: THREE.Vector3, quaternion: THREE.Quaternion, s: number, lateral: number, resetLap: boolean): void {
    const track = this.track!;
    const st = car.state;
    st.position.copy(position);
    st.quaternion.copy(quaternion);
    updateAxes(car);
    car.com.copy(position).addScaledVector(car.up, car.tune.comHeight).addScaledVector(car.fwd, car.tune.comZ);
    st.velocity.set(0, 0, 0);
    st.angularVelocity.set(0, 0, 0);
    car.prevVel.set(0, 0, 0);
    car.accelW.set(0, 0, 0);
    car.accelSmooth.set(0, 0, 0);
    st.localAccel.set(0, 0, 0);
    st.speed = 0;
    st.speedAbs = 0;
    car.travel.fill(0);
    car.travelRate.fill(0);
    car.wheelOmega.fill(0);
    car.wheelSteer.fill(0);
    car.slipPower.fill(0);
    car.absFactor.fill(1);
    car.steer = 0;
    car.shiftTimer = 0;
    car.clutchOpen = false;
    car.tcFactor = 1;
    car.brakeHold = 0;
    car.boost = 0;
    car.autoBrakeLevel = 0;
    car.autoThrottleLevel = 0;
    car.handbrakeTimer = 0;
    car.handbrake = 0;
    car.stuckTimer = 0;
    car.backTimer = 0;
    car.pinT = 0;
    car.backTries = 0;
    car.steerInPrev = 0;
    car.steerRate = 0;
    car.betaPrev = 0;
    car.betaRate = 0;
    car.boostTimer = 0;
    car.boostLevel = 0;
    car.driftCharge = 0;
    car.arcSlide = 0;
    car.arcKicked = false;
    car.pilotEase = 0;
    car.betaSRate = 0;
    car.reflected.fill(0);
    car.minClearance = 1;
    car.kerbWheels = 0;
    car.anyContact = true;
    car.parked = false;
    car.hintS = s;
    car.prevS = s;
    car.frameValid = false;
    const tr = st.track;
    tr.s = s;
    tr.lateral = lateral;
    if (resetLap) tr.lap = 0;
    tr.progress = tr.lap * track.length + s;
    tr.sector = track.sectorOf(s);
    tr.surface = track.surfaceAt(s, lateral);
    tr.inPitLane = track.isInPitLane(s, lateral);
    tr.forwardSpeed = 0;
    tr.wheelsOff = 0;
    st.drs.open = false;
    st.chassis.airborne = false;
    st.chassis.bottoming = 0;
    st.chassis.kerbRumble = 0;
    st.collision.active = false;
    st.collision.impulse = 0;
    st.engine.rpm = car.tune.ENGINE.idle;
    st.engine.limiter = false;
    st.engine.powerKw = 0;
    originOf(car, _pt);
    for (let i = 0; i < 4; i++) {
      const w = st.wheels[i];
      const wl = car.tune.wl[i];
      w.worldPos.copy(_pt).addScaledVector(car.left, wl[0]).addScaledVector(car.fwd, wl[2]).addScaledVector(car.up, car.tune.R);
      w.suspensionTravel = 0;
      w.spinRate = 0;
      w.steerAngle = 0;
      w.slipRatio = 0;
      w.slipAngle = 0;
      w.slip = 0;
      w.load = car.preload[i];
      w.contact = true;
      w.locked = false;
      w.spinning = false;
      car.wheelS[i] = s;
      car.wheelLat[i] = lateral + wl[0];
      car.wheelSurface[i] = track.surfaceAt(s, lateral + wl[0]);
      w.surface = car.wheelSurface[i];
      car.groundY[i] = position.y;
      car.groundNormal[i].copy(_nm.set(0, 1, 0));
    }
  }
}