/**
 * Dev-only numerical checks for the road cars (not imported by the game):
 *   npx vite build --ssr src/physics/roadtests.ts --outDir /tmp/rt && node /tmp/rt/roadtests.js [section ...]
 * Sections: spec, accel, brake, pad, wake, shift, drift, thumb (default: all).
 */
import * as THREE from 'three';
import { GRAVITY, PHYSICS_DT } from '../core/constants';
import { CAR_SPECS, gearSpeed, peakPower, peakTorque, type CarSpec } from '../core/cars';
import { buildControlPoints } from '../core/circuits';
import { CONTROL_PRESETS } from '../core/controls';
import { clamp, clamp01, wrapAngle } from '../core/math';
import { DRIVERS, DRIVER_BY_ID, TEAMS, TEAM_BY_ID } from '../core/teams';
import { TrackSpline } from '../core/track/TrackSpline';
import type { Assists, CarEntryConfig, CarState, DriverInput, RaceState, SessionConfig, TrackDefinition, World } from '../core/types';
import { carYaw, createDefaultInput, createEnvironment } from '../core/world';
import { VehiclePhysics } from './VehiclePhysics';
import { buildTune } from './tuning';

const args = (globalThis as { process?: { argv: string[] } }).process?.argv.slice(2) ?? [];
const want = (name: string): boolean => args.length === 0 || args.includes(name);
const log = (s: string): void => console.log(s);

type RawPoint = [number, number, number] | [number, number, number, { width?: number; barrierL?: number; barrierR?: number }];

/** Two 2.4 km straights joined by 200 m radius semicircles, 150 m of asphalt across so there is room to slide. */
const padPoints = (): RawPoint[] => {
  const pts: RawPoint[] = [];
  const o = { barrierL: 110, barrierR: 110 };
  for (let z = 0; z <= 2300; z += 500) pts.push([0, 0, z, o]);
  for (let k = 1; k <= 5; k++) {
    const th = (Math.PI * k) / 6;
    pts.push([200 - 200 * Math.cos(th), 0, 2400 + 200 * Math.sin(th), o]);
  }
  for (let z = 2400; z >= -300; z -= 450) pts.push([400, 0, z, o]);
  for (let k = 1; k <= 5; k++) {
    const th = Math.PI + (Math.PI * k) / 6;
    pts.push([200 - 200 * Math.cos(th), 0, -300 + 200 * Math.sin(th), o]);
  }
  pts.push([0, 0, -300, o]);
  return pts;
};

export const PAD_DEF: TrackDefinition = {
  id: 'pad',
  name: 'Test Pad',
  grandPrixName: 'Test',
  country: 'XX',
  location: 'Nowhere',
  defaultWidth: 150,
  controlPoints: buildControlPoints(padPoints()),
  sectorEndCps: [8, 16],
  pitLane: { entryCp: 22, exitCp: 1, side: 1 },
  drsZones: [],
  corners: [{ cp: 8 }, { cp: 19 }],
  poleSide: 1,
  defaultLaps: 3,
  referenceLapTime: 100,
  environment: { theme: 'permanent', timeOfDay: 14, weather: 'dry', vibe: 'test' },
  description: 'test',
};

export const PEDALS: Assists = { tractionControl: 'off', abs: true, autoGears: true, steeringAssist: false, brakingAssist: false, racingLine: 'off', pitAssist: false, ersAssist: false, drsAssist: false };
// The two player modes are tested exactly as the game ships them.
export const TWO_FINGER: Assists = CONTROL_PRESETS.twoFinger;
export const THUMB: Assists = CONTROL_PRESETS.thumb;

interface Ses {
  world: World;
  physics: VehiclePhysics;
  cars: CarState[];
  inputs: DriverInput[];
  track: TrackSpline;
}

const trackCache = new Map<string, TrackSpline>();

/** A session with one car per spec id given (repeat ids for several of the same car). */
export const session = (def: TrackDefinition, specIds: string[], assists: Assists): Ses => {
  let track = trackCache.get(def.id);
  if (!track) {
    track = new TrackSpline(def);
    trackCache.set(def.id, track);
  }
  const config: SessionConfig = { mode: 'quick-race', sessionType: 'practice', circuitId: def.id, laps: 10, playerDriverId: DRIVERS[0].id, aiDifficulty: 0.8, aiCount: specIds.length - 1, weather: 'dry', timeOfDay: -1, assists, startingCompound: 'medium', gridOrder: 'performance', randomEvents: false };
  const used = new Set<string>();
  const entries: CarEntryConfig[] = specIds.map((id, i) => {
    const team = TEAMS.find((t) => t.carId === id) ?? TEAMS[0];
    const d = DRIVERS.find((x) => x.teamId === team.id && !used.has(x.id)) ?? DRIVERS.find((x) => x.teamId === team.id)!;
    used.add(d.id);
    return { carId: i, driverId: d.id, teamId: team.id, isPlayer: i === 0, compound: 'medium', gridPosition: i + 1 };
  });
  const physics = new VehiclePhysics();
  const cars = physics.createSession({ trackDef: def, track, teams: TEAMS, drivers: DRIVERS, teamById: TEAM_BY_ID, driverById: DRIVER_BY_ID, config }, entries);
  for (const c of cars) physics.setAssists(c.id, assists);
  const race = { sessionType: 'practice', phase: 'racing', time: 0, timeRemaining: -1, lightsOn: 0, totalLaps: 10, leaderLap: 0, entries: [], entryByCar: [], sectorFlags: ['green', 'green', 'green'], globalFlag: 'green', drsEnabled: false, fastestLap: null, messages: [], safetyCarSpeed: 0, results: null } as RaceState;
  const world: World = { mode: 'live', config, trackDef: def, track, cars, race, env: createEnvironment(14), playerCarId: 0, time: 0, realTime: 0, paused: false, racingLine: null, teams: TEAMS, drivers: DRIVERS, teamById: TEAM_BY_ID, driverById: DRIVER_BY_ID };
  return { world, physics, cars, inputs: cars.map(() => createDefaultInput()), track };
};

const stepAll = (s: Ses): void => {
  for (let i = 0; i < s.cars.length; i++) s.physics.setInput(i, s.inputs[i]);
  s.physics.step(s.world, PHYSICS_DT);
  for (const inp of s.inputs) {
    inp.gearUp = false;
    inp.gearDown = false;
  }
};

const _t = new THREE.Vector3();
/** Steer toward a point `la` metres ahead on the centreline (+ lateral offset). Returns a wheel angle in rad. */
const aimAt = (car: CarState, track: TrackSpline, lat: number, la = 0): number => {
  const v = Math.max(car.speed, 4);
  const look = la || 8 + 0.45 * v;
  track.trackToWorld(car.track.s + look, lat, _t);
  const err = wrapAngle(Math.atan2(_t.x - car.position.x, _t.z - car.position.z) - carYaw(car));
  return Math.atan((2 * 2.5 * Math.sin(err)) / look);
};

const kmh = (v: number): string => (v * 3.6).toFixed(0);
const f1 = (v: number): string => v.toFixed(1);
const f2 = (v: number): string => v.toFixed(2);
const sideslip = (car: CarState): number => {
  const yaw = carYaw(car);
  const fx = Math.sin(yaw);
  const fz = Math.cos(yaw);
  const vl = car.velocity.x * fz - car.velocity.z * fx;
  const vf = car.velocity.x * fx + car.velocity.z * fz;
  return Math.atan2(vl, Math.max(Math.abs(vf), 0.5));
};

const START = -250;
type Internals = { cars: unknown[]; placeAt: (car: unknown, s: number, lateral: number, resetLap: boolean) => void };
const place = (s: Ses, i: number, at: number, lateral = 0): void => {
  s.physics.resetCar(i, s.track.wrapS(at));
  if (lateral !== 0) {
    const ph = s.physics as unknown as Internals;
    ph.placeAt(ph.cars[i], s.track.wrapS(at), lateral, false);
    s.cars[i].engine.gear = 1;
  }
  for (let k = 0; k < 4; k++) s.cars[i].wheels[k].temp = 80;
};

/* ───────────────────────────── spec sheet ───────────────────────────── */
if (want('spec')) {
  log('=== SPEC ===');
  for (const spec of CAR_SPECS) {
    const t = buildTune(spec);
    const pp = peakPower(spec);
    const pt = peakTorque(spec);
    const m = spec.mass + spec.fuel;
    log(`${spec.name} [${spec.layout}] ${spec.engine.label}: ${pp.kw.toFixed(0)} kW (${(pp.kw * 1.36).toFixed(0)} PS) @${pp.rpm}, ${pt.nm} N·m @${pt.rpm}, ${m} kg, ${(m / (pp.kw * 1.36)).toFixed(2)} kg/PS, front ${(spec.frontWeight * 100).toFixed(0)}%`);
    log(`   gears @limiter km/h: ${t.ratios.map((_, g) => kmh(gearSpeed(spec, g + 1, spec.engine.limiter))).join(' / ')}   upshift rpm: ${t.upRpm.slice(1, t.gears).map((x) => x.toFixed(0)).join(' / ')}   downshift rpm: ${t.downRpm.slice(2).map((x) => x.toFixed(0)).join(' / ')}   launch ${t.ENGINE.launchRpm.toFixed(0)}`);
  }
}

/* ───────────────────────────── acceleration & top speed ───────────────────────────── */
if (want('accel')) {
  log('=== ACCELERATION from a held start (launch revs up, then release) ===');
  const modes: [string, Assists][] = [
    ['pedals, floored, no aids', PEDALS],
    ['two-finger (shifts at best rpm)', TWO_FINGER],
    ['thumb (automatic)', THUMB],
  ];
  for (const spec of CAR_SPECS) {
    if (args.includes('only') && !args.includes(spec.id)) continue;
    const t = buildTune(spec);
    for (const [label, assists] of modes) {
      const s = session(PAD_DEF, [spec.id], { ...assists, brakingAssist: false });
      const car = s.cars[0];
      const inp = s.inputs[0];
      place(s, 0, START);
      s.physics.holdCar(0, true);
      const hold = clamp01((t.ENGINE.launchRpm - t.ENGINE.idle) / (t.ENGINE.limiter + 400 - t.ENGINE.idle));
      for (let k = 0; k < 180; k++) {
        inp.throttle = hold;
        stepAll(s);
      }
      s.physics.holdCar(0, false);
      let t100 = -1;
      let t200 = -1;
      let t400 = -1;
      let v400 = 0;
      let spin = 0;
      const x0 = car.track.progress;
      const shifts: string[] = [];
      const marks: string[] = [];
      let lastGear = car.engine.gear;
      let lastShiftK = -999;
      let peakG = 0;
      for (let k = 0; k < 120 * 60; k++) {
        inp.throttle = 1;
        inp.brake = 0;
        inp.steer = clamp(aimAt(car, s.track, 0) / 0.44, -1, 1) * (assists.selfAlign ? 0.5 : 1);
        if (assists.shiftBrake && k - lastShiftK > 50 && car.engine.gear === car.engine.targetGear && car.engine.gear < t.gears && car.engine.rpm > t.upRpm[car.engine.gear] - 60) inp.gearUp = true;
        stepAll(s);
        const tt = (k + 1) / 120;
        const v = car.speed;
        if (t100 < 0 && v * 3.6 >= 100) t100 = tt;
        if (t200 < 0 && v * 3.6 >= 200) t200 = tt;
        if (t400 < 0 && car.track.progress - x0 >= 402.3) {
          t400 = tt;
          v400 = v;
        }
        if (car.wheels.some((w) => w.spinning)) spin++;
        if (car.engine.gear !== lastGear) {
          shifts.push(`${lastGear}→${car.engine.gear}@${kmh(v)}`);
          lastGear = car.engine.gear;
          lastShiftK = k;
        }
        peakG = Math.max(peakG, car.localAccel.z / GRAVITY);
        if (args.includes('trace') && k % 30 === 0 && tt < 7) marks.push(`${tt.toFixed(2)}s ${kmh(v)}km/h g${car.engine.gear} ${car.engine.rpm.toFixed(0)}rpm thr${car.engine.throttle.toFixed(2)} b${car.engine.boost.toFixed(2)} κF${car.wheels[0].slipRatio.toFixed(2)} κR${car.wheels[2].slipRatio.toFixed(2)} a${(car.localAccel.z / GRAVITY).toFixed(2)}`);
        if (t400 >= 0 && (t200 >= 0 || tt > 40)) break;
      }
      if (marks.length) log('     ' + marks.join('\n     '));
      log(`${spec.name} · ${label}: 0-100 ${f2(t100)} s, 0-200 ${t200 < 0 ? 'n/a' : f2(t200) + ' s'}, 400 m ${f2(t400)} s @ ${kmh(v400)} km/h, peak ${f2(peakG)} g, wheelspin ${(spin / 120).toFixed(1)} s, ${shifts.slice(0, 3).join(' ')}`);
    }
  }
  log('=== TOP SPEED (flying, 2 laps of the pad straights) ===');
  for (const spec of CAR_SPECS) {
    const s = session(PAD_DEF, [spec.id], PEDALS);
    const car = s.cars[0];
    const inp = s.inputs[0];
    place(s, 0, START);
    let vmax = 0;
    let gearAt = 0;
    let rpmAt = 0;
    for (let k = 0; k < 120 * 150; k++) {
      inp.throttle = 1;
      inp.steer = clamp(aimAt(car, s.track, 0) / 0.44, -1, 1);
      stepAll(s);
      if (car.speed > vmax) {
        vmax = car.speed;
        gearAt = car.engine.gear;
        rpmAt = car.engine.rpm;
      }
    }
    log(`${spec.name}: ${kmh(vmax)} km/h in gear ${gearAt} at ${rpmAt.toFixed(0)} rpm`);
  }
}

/* ───────────────────────────── braking ───────────────────────────── */
if (want('brake')) {
  log('=== BRAKING (ABS, full pedal) ===');
  for (const spec of CAR_SPECS) {
    for (const from of [100, 200]) {
      const s = session(PAD_DEF, [spec.id], PEDALS);
      const car = s.cars[0];
      const inp = s.inputs[0];
      place(s, 0, START);
      let ok = false;
      for (let k = 0; k < 120 * 60; k++) {
        inp.throttle = 1;
        inp.steer = clamp(aimAt(car, s.track, 0) / 0.44, -1, 1);
        stepAll(s);
        if (car.speed * 3.6 >= from + 2) {
          ok = true;
          break;
        }
      }
      if (!ok) {
        log(`${spec.name}: could not reach ${from}`);
        continue;
      }
      inp.throttle = 0;
      let x0 = -1;
      let t0 = 0;
      let peak = 0;
      let lock = false;
      let yawMax = 0;
      for (let k = 0; k < 120 * 20; k++) {
        inp.brake = 1;
        inp.steer = clamp(aimAt(car, s.track, 0) / 0.44, -1, 1);
        stepAll(s);
        if (x0 < 0 && car.speed * 3.6 <= from) {
          x0 = car.track.progress;
          t0 = k;
        }
        if (x0 >= 0) {
          peak = Math.max(peak, -car.localAccel.z / GRAVITY);
          if (car.wheels.some((w) => w.locked)) lock = true;
          yawMax = Math.max(yawMax, Math.abs(sideslip(car)));
        }
        if (car.speed < 0.3) {
          log(`${spec.name}: ${from}→0 in ${f1(car.track.progress - x0)} m, ${f2((k - t0) / 120)} s, peak ${f2(peak)} g, lockup ${lock}, max sideslip ${f1((yawMax * 180) / Math.PI)}°`);
          break;
        }
      }
    }
  }
}

/* ───────────────────────────── steady-state cornering on the pad ───────────────────────────── */
if (want('pad')) {
  log('=== SKIDPAD (pedals, steering wheel held, speed ramped 0.5 m/s² until the car gives up) ===');
  for (const spec of CAR_SPECS) {
    for (const steerRad of [0.11, 0.15]) {
      const s = session(PAD_DEF, [spec.id], { ...PEDALS, tractionControl: 'medium' });
      const car = s.cars[0];
      const inp = s.inputs[0];
      place(s, 0, 500, -40);
      let target = 6;
      let best = 0;
      let bestV = 0;
      let bestBeta = 0;
      let bestR = 0;
      let acc = 0;
      let n = 0;
      let end = 'time';
      const hist: string[] = [];
      for (let k = 0; k < 120 * 60; k++) {
        target += 0.5 / 120;
        inp.steer = k < 240 ? (steerRad / 0.44) * (k / 240) : steerRad / 0.44;
        const dv = target - car.speedAbs;
        inp.throttle = clamp01(0.25 + dv * 0.5);
        inp.brake = 0;
        stepAll(s);
        if (k > 360) {
          acc += Math.abs(car.localAccel.x);
          n++;
          if (n === 120) {
            const g = acc / n / GRAVITY;
            const yawRate = Math.abs(car.angularVelocity.y);
            const R = yawRate > 0.01 ? car.speedAbs / yawRate : 0;
            hist.push(`${kmh(car.speedAbs)}:${g.toFixed(2)}g/R${R.toFixed(0)}/β${((sideslip(car) * 180) / Math.PI).toFixed(1)}`);
            if (g > best) {
              best = g;
              bestV = car.speedAbs;
              bestBeta = sideslip(car);
              bestR = R;
            }
            acc = 0;
            n = 0;
          }
          if (Math.abs(sideslip(car)) > 0.6) {
            end = 'spun (oversteer)';
            break;
          }
          if (target - car.speedAbs > 4) {
            end = 'ploughed: cannot hold the speed ramp (understeer)';
            break;
          }
          if (Math.abs(car.track.lateral) > 74) {
            end = 'ran wide off the pad (understeer)';
            break;
          }
        }
      }
      log(`${spec.name} δ=${(steerRad * 57.3).toFixed(1)}°: best 1 s average ${f2(best)} g at ${kmh(bestV)} km/h, R≈${bestR.toFixed(0)} m, sideslip ${f1((bestBeta * 180) / Math.PI)}°, ended: ${end}`);
      if (args.includes('trace')) log('     ' + hist.join(' '));
    }
  }
}

/* ───────────────────────────── slipstream ───────────────────────────── */
if (want('wake')) {
  log('=== SLIPSTREAM: drag reduction vs gap (both cars 180 km/h, follower directly behind) ===');
  {
    const s = session(PAD_DEF, ['jifeng', 'jifeng'], PEDALS);
    const row: string[] = [];
    for (const gap of [1, 3, 6, 10, 15, 20, 30, 40, 50]) {
      place(s, 0, 600);
      place(s, 1, 600 + gap + 4.45);
      for (let k = 0; k < 120 * 12; k++) {
        for (let i = 0; i < 2; i++) {
          const car = s.cars[i];
          const inp = s.inputs[i];
          inp.steer = clamp(aimAt(car, s.track, 0) / 0.44, -1, 1);
          inp.throttle = clamp01(0.3 + (50 - car.speed) * 0.6);
        }
        // keep the gap by hand: this is a wind-tunnel measurement, not a race
        if (k % 30 === 0 && s.cars[0].speed > 45) {
          const d = s.track.deltaS(s.cars[0].track.s, s.cars[1].track.s) - 4.45;
          if (Math.abs(d - gap) > 0.5) s.cars[0].velocity.multiplyScalar(d > gap ? 1.004 : 0.996);
        }
        stepAll(s);
      }
      const d = s.track.deltaS(s.cars[0].track.s, s.cars[1].track.s) - 4.45;
      row.push(`${f1(d)} m → −${(s.cars[0].aero.slipstream * 100).toFixed(0)}%`);
    }
    log('  ' + row.join('   '));
    const off: string[] = [];
    for (const lat of [0, 0.5, 1, 1.5, 2, 3]) {
      place(s, 0, 600);
      place(s, 1, 600 + 8 + 4.45);
      for (let k = 0; k < 120 * 10; k++) {
        for (let i = 0; i < 2; i++) {
          const car = s.cars[i];
          const inp = s.inputs[i];
          inp.steer = clamp(aimAt(car, s.track, i === 0 ? lat : 0) / 0.44, -1, 1);
          inp.throttle = clamp01(0.3 + (50 - car.speed) * 0.6);
        }
        stepAll(s);
      }
      off.push(`${lat} m aside → −${(s.cars[0].aero.slipstream * 100).toFixed(0)}%`);
    }
    log('  8 m behind, offset sideways: ' + off.join('   '));
  }
  log('=== SLIPSTREAM: flat out for 20 s from 150 km/h, follower starts 30 m behind an identical car ===');
  for (const spec of CAR_SPECS) {
    const res: string[] = [];
    for (const tow of [false, true]) {
      const s = session(PAD_DEF, [spec.id, spec.id], PEDALS);
      place(s, 1, 400);
      place(s, 0, tow ? 400 - 30 - spec.length : 400 - 30 - spec.length);
      let closed = -1;
      const lat0 = tow ? 0 : 12;
      for (let k = 0; k < 120 * 45; k++) {
        for (let i = 0; i < 2; i++) {
          const car = s.cars[i];
          const inp = s.inputs[i];
          inp.steer = clamp(aimAt(car, s.track, i === 0 ? lat0 : 0) / 0.44, -1, 1);
          const cruise = k < 120 * 25;
          inp.throttle = cruise ? clamp01(0.3 + (41.67 - car.speed) * 0.6) : 1;
        }
        if (k < 120 * 25 && k % 30 === 0 && s.cars[0].speed > 38) {
          const d = s.track.deltaS(s.cars[0].track.s, s.cars[1].track.s) - spec.length;
          if (Math.abs(d - 30) > 0.5) s.cars[0].velocity.multiplyScalar(d > 30 ? 1.004 : 0.996);
        }
        stepAll(s);
        const gap = s.track.deltaS(s.cars[0].track.s, s.cars[1].track.s) - spec.length;
        if (k >= 120 * 25 && closed < 0 && gap < 2) closed = (k - 120 * 25) / 120;
      }
      const gapEnd = s.track.deltaS(s.cars[0].track.s, s.cars[1].track.s) - spec.length;
      res.push(`${tow ? 'in the tow' : 'out of it '}: gap after 20 s ${f1(gapEnd)} m${closed >= 0 ? `, on the bumper after ${f1(closed)} s` : ''}, speeds ${kmh(s.cars[0].speed)} vs ${kmh(s.cars[1].speed)} km/h`);
    }
    log(`${spec.name}  ${res.join('  |  ')}`);
  }
}

/* ───────────────────────────── two-finger: downshift = braking point ───────────────────────────── */
if (want('shift')) {
  log('=== TWO-FINGER: flat out, then ask for gear 2 (swipe down n times) ===');
  for (const spec of CAR_SPECS) {
    const s = session(PAD_DEF, [spec.id], TWO_FINGER);
    const car = s.cars[0];
    const inp = s.inputs[0];
    place(s, 0, START);
    const t = buildTune(spec);
    // Drive up through the box at each gear's best shift point until 4th is on the limiter side of things.
    let fromGear = 0;
    for (let k = 0; k < 120 * 60; k++) {
      inp.steer = clamp(aimAt(car, s.track, 0) / (t.STEER.slipLock * 1.24), -1, 1);
      if (car.engine.gear === car.engine.targetGear && car.engine.gear < 4 && car.engine.rpm > t.upRpm[car.engine.gear]) inp.gearUp = true;
      stepAll(s);
      if (car.engine.gear === 4 && car.engine.rpm > spec.engine.limiter - 300) {
        fromGear = 4;
        break;
      }
    }
    const v0 = car.speed;
    const x0 = car.track.progress;
    let pendingSwipes = fromGear - 2;
    let maxRpm = 0;
    let peak = 0;
    let done = -1;
    let dist = 0;
    const marks: string[] = [];
    let lastGear = car.engine.gear;
    let minV = 1e9;
    let thrBack = -1;
    for (let k = 0; k < 120 * 12; k++) {
      inp.steer = clamp(aimAt(car, s.track, 0) / (t.STEER.slipLock * 1.24), -1, 1);
      if (pendingSwipes > 0 && k % 12 === 0) {
        inp.gearDown = true;
        pendingSwipes--;
      }
      stepAll(s);
      maxRpm = Math.max(maxRpm, car.engine.rpm);
      peak = Math.max(peak, -car.localAccel.z / GRAVITY);
      minV = Math.min(minV, car.speed);
      if (car.engine.gear !== lastGear) {
        marks.push(`${lastGear}→${car.engine.gear}@${kmh(car.speed)}km/h/${car.engine.rpm.toFixed(0)}rpm`);
        lastGear = car.engine.gear;
      }
      if (done < 0 && car.engine.gear === 2 && !car.engine.autoBrake) {
        done = k / 120;
        dist = car.track.progress - x0;
      }
      if (done >= 0 && thrBack < 0 && car.engine.throttle > 0.95) thrBack = k / 120;
    }
    log(`${spec.name}: from ${kmh(v0)} km/h in gear ${fromGear}: in 2nd after ${f2(done)} s and ${f1(dist)} m, peak ${f2(peak)} g, min ${kmh(minV)} km/h, max rpm ${maxRpm.toFixed(0)} (limiter ${spec.engine.limiter}), full throttle back at ${f2(thrBack)} s; ${marks.join(' ')}`);
  }
}

/* ───────────────────────────── slides ───────────────────────────── */
const driftRun = (spec: CarSpec, assists: Assists, label: string, script: (k: number, car: CarState, inp: DriverInput) => void, seconds: number, v0Kmh: number, gear: number): void => {
  const s = session(PAD_DEF, [spec.id], assists);
  const car = s.cars[0];
  const inp = s.inputs[0];
  const t = buildTune(spec);
  place(s, 0, 300);
  // Get up to speed in a straight line, in the requested gear.
  for (let k = 0; k < 120 * 40; k++) {
    inp.steer = clamp(aimAt(car, s.track, 0) / (t.STEER.slipLock * 1.24), -1, 1);
    if (!assists.autoGears && car.engine.gear === car.engine.targetGear) {
      if (car.engine.gear < gear && (car.engine.rpm > t.upRpm[car.engine.gear] || car.speed * 3.6 > v0Kmh * 0.9)) inp.gearUp = true;
    }
    inp.throttle = clamp01(0.4 + (v0Kmh / 3.6 - car.speed) * 0.5);
    stepAll(s);
    if (car.speed * 3.6 >= v0Kmh) break;
  }
  const yaw0 = carYaw(car);
  let maxBeta = 0;
  let betaEnd = 0;
  let spun = false;
  let turned = 0;
  let prevYaw = yaw0;
  let minV = 1e9;
  const trace: string[] = [];
  for (let k = 0; k < 120 * seconds; k++) {
    script(k, car, inp);
    stepAll(s);
    const b = sideslip(car);
    maxBeta = Math.max(maxBeta, Math.abs(b));
    betaEnd = b;
    const y = carYaw(car);
    turned += wrapAngle(y - prevYaw);
    prevYaw = y;
    minV = Math.min(minV, car.speedAbs);
    if (Math.abs(b) > 1.3) spun = true;
    if (k % 60 === 0) trace.push(`${(k / 120).toFixed(1)}s β${((b * 180) / Math.PI).toFixed(0)}° ${kmh(car.speedAbs)}`);
  }
  log(`${spec.name} ${label}: max sideslip ${f1((maxBeta * 180) / Math.PI)}°, end ${f1((betaEnd * 180) / Math.PI)}°, heading change ${f1((turned * 180) / Math.PI)}°, min ${kmh(minV)} km/h, end ${kmh(car.speedAbs)} km/h, gear ${car.engine.gear}${spun ? '  ** SPUN **' : ''}`);
  if (args.includes('trace')) log('     ' + trace.join(' | '));
};

if (want('drift')) {
  log('=== SELF-ALIGN: 80 km/h, thumb thrown full left for 0.6 s then released (does the car gather itself up?) ===');
  for (const spec of CAR_SPECS) {
    for (const assists of [THUMB, TWO_FINGER]) {
      driftRun(
        spec,
        { ...assists, brakingAssist: false, flickHandbrake: false },
        assists === THUMB ? 'thumb/auto' : 'two-finger 2nd',
        (k, _car, inp) => {
          inp.steer = k < 72 ? Math.min(1, k / 12) : 0;
        },
        6,
        80,
        2,
      );
    }
  }
  log('=== FLICK HANDBRAKE (thumb mode): 90 km/h, thumb flicked full left and held 1.2 s, then a simple countersteer ===');
  for (const spec of CAR_SPECS) {
    driftRun(
      spec,
      { ...THUMB, brakingAssist: false },
      'flick',
      (k, car, inp) => {
        if (k < 144) inp.steer = Math.min(1, k / 8);
        else inp.steer = clamp(-sideslip(car) * 0.4, -1, 1);
      },
      7,
      90,
      3,
    );
  }
}

/* ───────────────────────────── a one-thumb lap of the pad corners ───────────────────────────── */
if (want('thumb')) {
  log('=== THUMB MODE: 2 minutes around the pad on the centreline (auto throttle, auto box, braking assist) ===');
  for (const spec of CAR_SPECS) {
    const s = session(PAD_DEF, [spec.id], THUMB);
    const car = s.cars[0];
    const inp = s.inputs[0];
    const t = buildTune(spec);
    place(s, 0, START);
    let maxLat = 0;
    let maxBeta = 0;
    let vmax = 0;
    let vminCorner = 1e9;
    let brakeSteps = 0;
    let laps = 0;
    for (let k = 0; k < 120 * 120; k++) {
      inp.steer = clamp(aimAt(car, s.track, 0) / (t.STEER.slipLock * 1.24), -1, 1);
      stepAll(s);
      maxLat = Math.max(maxLat, Math.abs(car.track.lateral));
      maxBeta = Math.max(maxBeta, Math.abs(sideslip(car)));
      vmax = Math.max(vmax, car.speed);
      if (Math.abs(car.localAccel.x) > 6) vminCorner = Math.min(vminCorner, car.speed);
      if (car.engine.autoBrake) brakeSteps++;
      laps = car.track.lap;
    }
    log(`${spec.name}: ${laps} laps, vmax ${kmh(vmax)} km/h, slowest while cornering hard ${kmh(vminCorner)} km/h, max off-centre ${f1(maxLat)} m, max sideslip ${f1((maxBeta * 180) / Math.PI)}°, auto-brake ${(brakeSteps / 120).toFixed(1)} s`);
  }
}

/* ───────────────────────────── drift pilot ───────────────────────────── */
const rearSlip = (car: CarState, t: ReturnType<typeof buildTune>): number => {
  const yaw = carYaw(car);
  const fx = Math.sin(yaw);
  const fz = Math.cos(yaw);
  const vl = car.velocity.x * fz - car.velocity.z * fx + car.angularVelocity.y * (t.rearAxleZ - t.comZ);
  const vf = car.velocity.x * fx + car.velocity.z * fz;
  return Math.atan2(-vl, Math.max(Math.abs(vf), 3));
};
const pilotRun = (spec: CarSpec, assists: Assists, v0Kmh: number, thumb: (tt: number) => number, seconds: number, label: string): void => {
  const s = session(PAD_DEF, [spec.id], { ...assists, brakingAssist: false });
  const car = s.cars[0];
  const inp = s.inputs[0];
  const t = buildTune(spec);
  place(s, 0, 300);
  s.physics.setAssists(0, { ...PEDALS, autoGears: true });
  for (let k = 0; k < 120 * 60; k++) {
    inp.steer = clamp(aimAt(car, s.track, 0) / t.STEER.lockFixed, -1, 1);
    inp.throttle = clamp01(0.4 + (v0Kmh / 3.6 - car.speed) * 0.5);
    stepAll(s);
    if (car.speed * 3.6 >= v0Kmh) break;
  }
  inp.throttle = 0;
  s.physics.setAssists(0, { ...assists, brakingAssist: false });
  const deg = 180 / Math.PI;
  const max = assists.driftMax ?? 0.7;
  let reach = -1;
  let peak = 0;
  let sum = 0;
  let sq = 0;
  let n = 0;
  let spun = false;
  let kicks = 0;
  let hbPrev = false;
  const v0 = car.speedAbs;
  let vHold = 0;
  let rec = -1;
  let relT = -1;
  const trace: string[] = [];
  for (let k = 0; k < 120 * seconds; k++) {
    const tt = k / 120;
    const x = thumb(tt);
    inp.steer = x;
    stepAll(s);
    const b = rearSlip(car, t);
    const tgt = Math.sign(x) * Math.pow(Math.abs(x), 1.4) * max;
    if (x !== 0) {
      if (reach < 0 && Math.abs(tgt) > 0.05 && b * Math.sign(tgt) > Math.abs(tgt) * 0.8) reach = tt;
      peak = Math.max(peak, b * Math.sign(tgt || 1));
      if (tt > 0.9) {
        sum += b;
        sq += b * b;
        n++;
      }
      vHold = car.speedAbs;
    } else if (x === 0) {
      if (relT < 0) relT = tt;
      if (rec < 0 && Math.abs(b) < 0.05) rec = tt - relT;
      if (rec >= 0 && Math.abs(b) > 0.12) rec = -1;
    }
    if (Math.abs(b) > 1.35) spun = true;
    if (car.engine.handbrake && !hbPrev) kicks++;
    hbPrev = car.engine.handbrake;
    if (k % 30 === 0) trace.push(`${tt.toFixed(2)}s tgt${(tgt * deg).toFixed(0)} β${(b * deg).toFixed(0)} ${kmh(car.speedAbs)}k g${car.engine.gear} st${car.engine.steer.toFixed(2)} th${car.engine.throttle.toFixed(1)}${car.engine.handbrake ? ' HB' : ''}`);
  }
  const mean = sum / Math.max(1, n);
  const sd = Math.sqrt(Math.max(0, sq / Math.max(1, n) - mean * mean));
  log(`${spec.name} ${label} @${v0Kmh}: reach80% ${reach < 0 ? '--' : f2(reach)}s, peak ${f1(peak * deg)}°, hold ${f1(mean * deg)}°±${f1(sd * deg)}, speed ${kmh(v0)}→${kmh(vHold)} km/h, kicks ${kicks}, straight after release ${rec < 0 ? '--' : f2(rec)}s${spun ? '  ** SPUN **' : ''}`);
  if (args.includes('trace')) log('     ' + trace.join('\n     '));
};

if (args.includes('pilot')) {
  const yaArg = args.find((a) => a.startsWith('ya='))?.slice(3);
  const P = { ...CONTROL_PRESETS.thumb, ...(yaArg ? { yawAssist: Number(yaArg) } : {}) };
  const only = args.find((a) => a.startsWith('car='))?.slice(4);
  const specs = CAR_SPECS.filter((c) => !only || c.id === only);
  log('=== DRIFT PILOT: thumb 0.8 left for 3 s, then released ===');
  for (const spec of specs) for (const v of [70, 110]) pilotRun(spec, P, v, (tt) => (tt < 1.6 ? 0.8 : 0), 4, 'hold');
  log('=== DRIFT PILOT: left 1.5 s, straight to right 1.5 s, release ===');
  for (const spec of specs) pilotRun(spec, P, 90, (tt) => (tt < 1.5 ? 0.8 : tt < 3 ? -0.8 : 0), 6, 'switch');
  log('=== DRIFT PILOT: small input 0.25 (steering, no slide) ===');
  for (const spec of specs) pilotRun(spec, P, 90, (tt) => (tt < 3 ? 0.25 : 0), 5, 'steer');
  log('=== SPEED LOST IN THE SLIDE: with no compensation / with ===');
  for (const spec of specs) for (const c of [0, P.slideComp ?? 0.5]) pilotRun(spec, { ...P, slideComp: c }, 110, (tt) => (tt < 3 ? 0.8 : 0), 4, `comp ${c}`);
}

/* ───────────────────────── how tight does it turn for how much thumb ───────────────────────── */
if (args.includes('radius')) {
  const P = CONTROL_PRESETS.thumb;
  const only = args.find((a) => a.startsWith('car='))?.slice(4);
  log('=== TURN RADIUS (m) and speed after 2.5 s, by thumb position ===');
  for (const spec of CAR_SPECS.filter((c) => !only || c.id === only)) {
    for (const v0 of [60, 100, 140]) {
      const cells: string[] = [];
      for (const x of [0.3, 0.5, 0.7, 1]) {
        const s = session(PAD_DEF, [spec.id], { ...P, brakingAssist: false });
        const car = s.cars[0];
        const inp = s.inputs[0];
        const t = buildTune(spec);
        place(s, 0, 300);
        s.physics.setAssists(0, { ...PEDALS, autoGears: true });
        for (let k = 0; k < 120 * 60; k++) {
          inp.steer = clamp(aimAt(car, s.track, 0) / t.STEER.lockFixed, -1, 1);
          inp.throttle = clamp01(0.4 + (v0 / 3.6 - car.speed) * 0.5);
          stepAll(s);
          if (car.speed * 3.6 >= v0) break;
        }
        inp.throttle = 0;
        s.physics.setAssists(0, { ...P, brakingAssist: false });
        let turned = 0;
        let dist = 0;
        let prev = Math.atan2(car.velocity.x, car.velocity.z);
        for (let k = 0; k < 300; k++) {
          inp.steer = x;
          stepAll(s);
          if (k >= 96) {
            const d = Math.atan2(car.velocity.x, car.velocity.z);
            turned += Math.abs(wrapAngle(d - prev));
            dist += car.speedAbs * PHYSICS_DT;
          }
          if (k >= 95) prev = Math.atan2(car.velocity.x, car.velocity.z);
        }
        cells.push(`${x}: R${(dist / Math.max(turned, 1e-3)).toFixed(0)} ${kmh(car.speedAbs)}k`);
      }
      log(`${spec.name} @${v0}: ${cells.join(' | ')}`);
    }
  }
}
