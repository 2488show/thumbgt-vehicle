/**
 * Dev-only numerical checks for the road cars (not imported by the game):
 *   npx vite build --ssr src/physics/roadtests.ts --outDir /tmp/rt && node /tmp/rt/roadtests.js [section ...]
 * Sections: spec, accel, brake, pad, wake, shift, drift, thumb (default: all).
 */
import * as THREE from 'three';
import { GRAVITY, PHYSICS_DT } from '../core/constants';
import { CAR_SPECS, gearSpeed, peakPower, peakTorque, type CarSpec } from '../core/cars';
import { buildControlPoints } from '../core/circuits';
import { COURSES } from '../core/courses';
import { events } from '../core/events';
import { CONTROL_PRESETS } from '../core/controls';
import { clamp, clamp01, wrapAngle } from '../core/math';
import { DRIVERS, DRIVER_BY_ID, TEAMS, TEAM_BY_ID } from '../core/teams';
import { TrackSpline } from '../core/track/TrackSpline';
import type { Assists, CarEntryConfig, CarState, DriverInput, RaceState, SessionConfig, TrackDefinition, World } from '../core/types';
import { carYaw, createDefaultInput, createEnvironment } from '../core/world';
import { VehiclePhysics } from './VehiclePhysics';
import { buildTune } from './tuning';
import { makeScratchSample } from './CarSim';
import { ARC, lineSpeed } from './Feel';
import { FEEL_PRESETS } from './feelPresets';
import { TUNABLES } from '../game/settings';

const args = (globalThis as { process?: { argv: string[] } }).process?.argv.slice(2) ?? [];
const want = (name: string): boolean => args.length === 0 || args.includes(name);
const log = (s: string): void => console.log(s);
// Feel-model overrides for experiments, e.g. arc.roadCap=1.2 (same names as race.js).
for (const a of args) {
  const m = /^arc\.(\w+)=([-\d.]+)$/.exec(a);
  if (m && m[1] in ARC) (ARC as Record<string, number>)[m[1]] = Number(m[2]);
}

// 旋钮覆盖（实验用）：assist=0..1 辅助强度上限，damp=角速度阻尼，diff=viscous|open|locked（前后轴同）。默认不改。
const knob = (name: string): string | undefined => args.find((a) => a.startsWith(name + '='))?.slice(name.length + 1);
const KNOB_ASSIST = knob('assist');
const KNOB_DAMP = knob('damp');
const KNOB_DIFF = knob('diff') as 'viscous' | 'open' | 'locked' | undefined;

type RawPoint = [number, number, number] | [number, number, number, { width?: number; barrierL?: number; barrierR?: number }];

/** Two 2.4 km straights joined by 200 m radius semicircles, 380 m of asphalt across so there is room to slide and to straighten up again (the barrier is 230 m out). */
const padPoints = (o: { barrierL: number; barrierR: number; width?: number } = { barrierL: 230, barrierR: 230 }): RawPoint[] => {
  const pts: RawPoint[] = [];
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
  defaultWidth: 380,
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

export const PEDALS: Assists = { tractionControl: 'off', abs: true, autoGears: true, steeringAssist: false, brakingAssist: false, racingLine: 'off' };
// The two player modes are tested exactly as the game ships them.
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
  for (const c of cars) {
    physics.setAssists(c.id, KNOB_ASSIST !== undefined ? { ...assists, assist: Number(KNOB_ASSIST) } : assists);
    if (KNOB_DAMP !== undefined) physics.setAngularDamping(c.id, Number(KNOB_DAMP));
    if (KNOB_DIFF) physics.setDiffType(c.id, KNOB_DIFF);
  }
  const race: RaceState = { sessionType: 'practice', phase: 'racing', time: 0, lightsOn: 0, totalLaps: 10, leaderLap: 0, entries: [], entryByCar: [], splitCount: 1, results: null };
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
        inp.steer = clamp(aimAt(car, s.track, 0) / 0.44, -1, 1);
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
  let wallAt = -1;
  let bodyMax = 0;
  const trace: string[] = [];
  for (let k = 0; k < 120 * seconds; k++) {
    const tt = k / 120;
    const x = thumb(tt);
    inp.steer = x;
    stepAll(s);
    const b = rearSlip(car, t);
    if (car.speedAbs > 2) bodyMax = Math.max(bodyMax, Math.abs(sideslip(car)));
    // (What the feel model asks for this thumb position, for this car: see feelSteer.)
    const tgt = Math.sign(x) * Math.pow(Math.abs(x), 1.4) * max * (spec.slide ?? 1);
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
    // (A car let go of on the pad runs on in a straight line; after 2 s or so it reaches the barrier. Hitting the
    // barrier is not a spin of the feel model, so the run ends there: this is what printed ** SPUN ** before.)
    if (car.collision.active && car.collision.withCar < 0) {
      wallAt = tt;
      break;
    }
    if (Math.abs(b) > 1.35) spun = true;
    if (car.engine.handbrake && !hbPrev) kicks++;
    hbPrev = car.engine.handbrake;
    if (k % 30 === 0) trace.push(`${tt.toFixed(2)}s tgt${(tgt * deg).toFixed(0)} β${(b * deg).toFixed(0)} ${kmh(car.speedAbs)}k g${car.engine.gear} st${car.engine.steer.toFixed(2)} th${car.engine.throttle.toFixed(1)}${car.engine.handbrake ? ' HB' : ''}`);
  }
  const mean = sum / Math.max(1, n);
  const sd = Math.sqrt(Math.max(0, sq / Math.max(1, n) - mean * mean));
  log(`${spec.name} ${label} @${v0Kmh}: reach80% ${reach < 0 ? '--' : f2(reach)}s, peak ${f1(peak * deg)}°, hold ${f1(mean * deg)}°±${f1(sd * deg)}, speed ${kmh(v0)}→${kmh(vHold)} km/h, kicks ${kicks}, straight after release ${rec < 0 ? '--' : f2(rec)}s, body max ${f1(bodyMax * deg)}°${wallAt >= 0 ? ` (barrier at ${f2(wallAt)}s)` : ''}${spun ? '  ** SPUN **' : ''}`);
  if (args.includes('trace')) log('     ' + trace.join('\n     '));
};

if (args.includes('pilot')) {
  const P = CONTROL_PRESETS.thumb;
  const only = args.find((a) => a.startsWith('car='))?.slice(4);
  const specs = CAR_SPECS.filter((c) => !only || c.id === only);
  log('=== DRIFT PILOT: thumb 0.8 left for 3 s, then released ===');
  for (const spec of specs) for (const v of [70, 110]) pilotRun(spec, P, v, (tt) => (tt < 1.6 ? 0.8 : 0), 4, 'hold');
  log('=== DRIFT PILOT: left 1.5 s, straight to right 1.5 s, release ===');
  for (const spec of specs) pilotRun(spec, P, 90, (tt) => (tt < 1.5 ? 0.8 : tt < 3 ? -0.8 : 0), 6, 'switch');
  log('=== DRIFT PILOT: small input 0.25 (steering, no slide) ===');
  for (const spec of specs) pilotRun(spec, P, 90, (tt) => (tt < 3 ? 0.25 : 0), 5, 'steer');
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

/* ───────────────── low-speed recovery: full thumb into the grass and the wall, then let go ───────────────── */
// Reproduces the report "低速擦墙后松手车会卡在倒着的状态回不正": on the narrow mountain road, at a low speed, the thumb
// goes full over for 1.3 s (the car swings round, runs onto the grass and scrapes the barrier), then lets go. Passes
// if the body is back in line with its travel (within 12°, moving > 5 m/s, in a forward gear) within 6 s of letting
// go, it spent under 0.5 s sliding backwards in a forward gear (the old bug: stuck at ~180°), and was never reset.
// A car pinned nose-first against the barrier backs out by itself (CarSim: backTimer) instead of waiting for a reset.
if (args.includes('recover')) {
  const def = COURSES.find((c) => c.id === 'brands-touge') ?? COURSES[0];
  const only = args.find((a) => a.startsWith('car='))?.slice(4);
  log('=== RECOVER: full thumb 1.3 s at low speed on brands-touge (grass + barrier), then released ===');
  const sess = session(def, [CAR_SPECS[0].id], THUMB);
  // A straight to start on: the longest stretch with almost no curvature.
  const tr = sess.track;
  let bestS = 0;
  let bestLen = 0;
  for (let s0 = 0; s0 < tr.length; s0 += 10) {
    let len = 0;
    while (len < 150 && Math.abs(tr.cornerSpeed(s0 + len, 1)) >= 99) len += 2;
    if (len > bestLen) {
      bestLen = len;
      bestS = s0;
    }
  }
  let fails = 0;
  for (const spec of CAR_SPECS.filter((c) => !only || c.id === only)) {
    const cells: string[] = [];
    for (const v0 of [25, 45, 65]) {
      for (const dir of [1, -1]) {
        const s = session(def, [spec.id], { ...THUMB, brakingAssist: false });
        const car = s.cars[0];
        const inp = s.inputs[0];
        place(s, 0, bestS - 60);
        let resets = 0;
        const off = events.on('car:reset', () => resets++);
        // Run up the straight at v0 on the thumb (straight ahead), holding speed with the brake.
        for (let k = 0; k < 120 * 30; k++) {
          tr.forwardAt(car.track.s + 10, _t);
          const err = wrapAngle(Math.atan2(_t.x, _t.z) - Math.atan2(car.velocity.x, car.velocity.z));
          inp.steer = clamp(err * 3 - car.track.lateral * 0.05, -0.4, 0.4);
          inp.brake = car.speedAbs * 3.6 > v0 ? 0.3 : 0;
          stepAll(s);
          if (car.speedAbs * 3.6 >= v0 && car.track.s > bestS - 15) break;
        }
        inp.brake = 0;
        let wall = false;
        let grass = false;
        let maxB = 0;
        let rec = -1;
        let reversed = 0;
        for (let k = 0; k < 120 * 9; k++) {
          const tt = k / 120;
          inp.steer = tt < 1.3 ? dir : 0;
          stepAll(s);
          if (car.collision.active && car.collision.withCar < 0) wall = true;
          if (car.wheels.some((w) => w.surface === 'grass' || w.surface === 'gravel')) grass = true;
          const b = Math.abs(wrapAngle(carYaw(car) - Math.atan2(car.velocity.x, car.velocity.z)));
          if (car.speedAbs > 2) maxB = Math.max(maxB, b);
          if (args.includes('trace') && k % 15 === 0) log(`   ${f2(tt)}s v${kmh(car.speedAbs)} β${f1((wrapAngle(carYaw(car) - Math.atan2(car.velocity.x, car.velocity.z)) * 180) / Math.PI)} lat${f1(car.track.lateral)} yawR${f2(car.angularVelocity.y)} surf${car.wheels.map((w) => w.surface[0]).join('')} ${car.collision.active ? 'WALL' : ''} thr${f2(car.engine.throttle)} g${car.engine.gear} rpm${car.engine.rpm.toFixed(0)} st${f2(car.engine.steer)}`);
          if (tt >= 1.3) {
            if (b > Math.PI / 2 && car.speedAbs > 2 && car.engine.gear > 0) reversed += PHYSICS_DT;
            // Straight again: body in line with its travel and moving (backing out of the barrier in reverse is
            // not "straight", and is not "stuck backwards" either).
            const ok = b < (12 * Math.PI) / 180 && car.speedAbs > 5 && car.engine.gear > 0;
            if (ok && rec < 0) rec = tt - 1.3;
          }
        }
        off();
        const pass = rec >= 0 && rec <= 6 && resets === 0 && reversed < 0.5;
        if (!pass) fails++;
        cells.push(`${v0}${dir > 0 ? 'L' : 'R'}: ${wall ? 'wall' : '----'} ${grass ? 'grass' : '-----'} max ${f1(maxB * 57.3)}° backwards ${f1(reversed)}s straight ${rec < 0 ? '--' : f2(rec)}s${resets ? ` RESET×${resets}` : ''}${pass ? '' : ' FAIL'}`);
      }
    }
    log(`${spec.name}: ${cells.join(' | ')}`);
  }
  log(`recover: ${fails === 0 ? 'all straightened within 6 s' : `${fails} FAILED`}`);
}

/* ───────────────── the auto-brake's corner speeds: centreline vs drivable line ───────────────── */
if (args.includes('line')) {
  const id = args.find((a) => a.startsWith('track='))?.slice(6) ?? 'noris';
  const def = [...COURSES].find((c) => c.id === id);
  const from = Number(args.find((a) => a.startsWith('from='))?.slice(5) ?? 0);
  const to = Number(args.find((a) => a.startsWith('to='))?.slice(3) ?? 200);
  if (def) {
    const tr = new TrackSpline(def);
    const g = ARC.grip * ARC.entry;
    for (let s0 = from; s0 <= to; s0 += 5) log(`s=${s0} centre ${kmh(tr.cornerSpeed(s0, g))} line ${kmh(lineSpeed(tr, s0, g))} km/h`);
  }
}
if (args.includes('kappa')) {
  const def = [...COURSES].find((c) => c.id === (args.find((a) => a.startsWith('track='))?.slice(6) ?? 'noris'));
  if (def) {
    const tr = new TrackSpline(def);
    const sm = makeScratchSample();
    const out: string[] = [];
    for (let s0 = Number(args.find((a) => a.startsWith('from='))?.slice(5) ?? 0); s0 <= Number(args.find((a) => a.startsWith('to='))?.slice(3) ?? 100); s0 += 2) {
      tr.sample(s0, sm);
      out.push(`${s0}:${sm.curvature.toFixed(3)}/${sm.heading.toFixed(2)}`);
    }
    log(out.join(' '));
  }
}

/* ───────────────── drivelines: the same car with rear, four and front drive ───────────────── */
// 0–100 km/h from rest and the distance covered in the first 15 s, on asphalt and on a compacted-gravel pad ('dirt').
// (Lap times on whole stages: race.js <track> 2 pilot car=jifeng fd=0|0.4|1 surf=dirt.)
if (args.includes('drive')) {
  const base = CAR_SPECS.find((c) => c.id === (args.find((a) => a.startsWith('car='))?.slice(4) ?? 'jifeng')) ?? CAR_SPECS[0];
  const keep = { frontDrive: base.frontDrive, diffLockF: base.diffLockF, diffLockR: base.diffLockR, layout: base.layout };
  log(`=== DRIVELINE: ${base.name} as rear / four / front drive: 0-100 km/h and 15 s from rest ===`);
  for (const surf of ['asphalt', 'dirt']) {
    const t100: number[] = [];
    const d15: number[] = [];
    for (const fd of [0, 0.4, 1]) {
      const sp = base as { frontDrive: number; diffLockF: number; diffLockR: number; layout: string };
      sp.frontDrive = fd;
      sp.layout = fd >= 1 ? 'FF' : fd <= 0 ? 'FR' : '4WD';
      sp.diffLockF = fd > 0 ? Math.max(30, keep.diffLockF) : 0;
      sp.diffLockR = fd >= 1 ? 0 : Math.max(60, keep.diffLockR);
      const s2 = session(PAD_DEF, [base.id], { ...THUMB, brakingAssist: false });
      if (surf !== 'asphalt') (s2.track as unknown as { surfaceAt: () => string }).surfaceAt = () => surf;
      const c2 = s2.cars[0];
      const i2 = s2.inputs[0];
      place(s2, 0, 300);
      let t = -1;
      let dist = 0;
      for (let k = 0; k < 120 * 15; k++) {
        i2.steer = 0;
        stepAll(s2);
        dist += c2.speedAbs * PHYSICS_DT;
        if (t < 0 && c2.speedAbs * 3.6 >= 100) t = k / 120;
        if (args.includes('trace') && k % 30 === 0 && k < 900) log(`   ${f2(k / 120)}s ${kmh(c2.speedAbs)} g${c2.engine.gear} ${c2.engine.rpm.toFixed(0)}rpm thr${f2(c2.engine.throttle)} b${f2(c2.engine.boost)} κ${c2.wheels.map((w) => w.slipRatio.toFixed(2)).join('/')} ld${c2.wheels.map((w) => (w.load / 1000).toFixed(1)).join('/')} a${f2(c2.localAccel.z / GRAVITY)} P${c2.engine.powerKw.toFixed(0)}kW v${c2.speedAbs.toFixed(1)}`);
      }
      t100.push(t);
      d15.push(dist);
      log(`${surf.padEnd(7)} ${sp.layout.padEnd(3)}: 0-100 ${t < 0 ? '--' : f2(t)} s, 15 s ${f1(dist)} m`);
    }
    const sp = (a: number[]): string => f1(((Math.max(...a) - Math.min(...a)) / Math.min(...a)) * 100);
    log(`${surf}: spread 0-100 ${sp(t100)}%, 15 s distance ${sp(d15)}%`);
  }
  Object.assign(base, keep);
}

/* ───────────────── feel presets: every key must be a tunable ───────────────── */
if (args.includes('presets')) {
  const ids = new Set(TUNABLES.map((t) => t.id));
  let bad = 0;
  for (const p of FEEL_PRESETS) {
    const unknown = Object.keys(p.values).filter((k) => !ids.has(k));
    bad += unknown.length;
    log(`preset ${p.id} (${p.name}): ${Object.keys(p.values).length} values${unknown.length ? `, UNKNOWN: ${unknown.join(' ')}` : ', all known'}`);
  }
  const def = FEEL_PRESETS.find((p) => Object.entries(p.values).every(([k, v]) => TUNABLES.find((t) => t.id === k)?.value === v));
  log(`presets: ${bad === 0 ? 'ok' : `${bad} unknown keys`}; the slider defaults are preset ${def ? def.id : 'NONE'}`);
}

/* ───────────────── barrier scrape: hands off into a straight barrier at 5° / 15° / 30° / 90° ───────────────── */
// The playtest said "稍微贴墙就会掉速到 0–2.8 km/h": a glancing touch should cost some speed, not stop the car; only a
// head-on hit stops it. The car is put on a straight 10 m road (barriers 6 m out) already moving at v0, pointing
// θ towards the left barrier, thumb off. Reports the speed kept: lowest speed in the 1.5 s after the first contact
// and the speed 1.5 s after it, as a share of the speed just before the contact.
//   roadtests.js scrape [car=jifeng] [edge=0] (edge=0 switches the roadside help off, so every run really touches)
const WALL_DEF: TrackDefinition = {
  ...PAD_DEF,
  id: 'wallpad',
  name: 'Wall Pad',
  defaultWidth: 10,
  controlPoints: buildControlPoints(padPoints({ width: 10, barrierL: 6, barrierR: 6 })),
};
export const scrapeRun = (specId: string, v0Kmh: number, deg: number, assists: Assists, slipDeg = 0): { keepMin: number; keep15: number; contact: number; v0: number; backing: boolean; stopped: boolean; hitDeg: number } => {
  const s = session(WALL_DEF, [specId], assists);
  const car = s.cars[0];
  const inp = s.inputs[0];
  place(s, 0, 300);
  const ph = s.physics as unknown as { cars: { wheelOmega: Float64Array; state: CarState; backTimer: number }[]; placePose: (car: unknown, p: THREE.Vector3, q: THREE.Quaternion, s: number, lat: number, r: boolean) => void };
  const pc = ph.cars[0];
  const sm = s.track.sample(300);
  const yaw = sm.heading + (deg * Math.PI) / 180;
  const pos = sm.position.clone();
  // The body can point further round than it travels (a car sliding into the barrier: slipDeg).
  ph.placePose(pc, pos, new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw + (slipDeg * Math.PI) / 180), 300, 0, false);
  // A few steps standing so the springs settle, then launch.
  inp.steer = 0;
  for (let k = 0; k < 60; k++) {
    car.velocity.set(0, car.velocity.y, 0);
    stepAll(s);
  }
  const v0 = v0Kmh / 3.6;
  const fwd = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
  car.velocity.set(fwd.x * v0, car.velocity.y, fwd.z * v0);
  car.angularVelocity.set(0, 0, 0);
  const R = buildTune(CAR_SPECS.find((c) => c.id === specId)!).R;
  pc.wheelOmega.fill(v0 / R);
  car.engine.gear = Math.max(1, Math.min(4, Math.round(v0Kmh / 40)));
  let first = -1;
  let vBefore = v0;
  let vMin = 1e9;
  let v15 = 0;
  let contact = 0;
  let backing = false;
  let hitDeg = 0;
  let travelPrev = yaw;
  for (let k = 0; k < 120 * 6; k++) {
    inp.steer = 0;
    const vPrev = car.speedAbs;
    stepAll(s);
    const hit = car.collision.active && car.collision.withCar < 0;
    if (hit && first < 0) {
      first = k;
      vBefore = vPrev;
      hitDeg = Math.abs(wrapAngle(travelPrev - sm.heading)) * 57.3;
    }
    travelPrev = Math.atan2(car.velocity.x, car.velocity.z);
    if (first >= 0 && k - first <= 180) {
      vMin = Math.min(vMin, car.speedAbs);
      if (hit) contact += PHYSICS_DT;
      if (pc.backTimer > 0) backing = true;
      if (k - first === 180) v15 = car.speedAbs;
    }
    if (args.includes('trace') && k % 12 === 0) log(`   ${f2(k / 120)}s v${kmh(car.speedAbs)} lat${f1(car.track.lateral)} yaw${f1((wrapAngle(carYaw(car) - sm.heading) * 180) / Math.PI)} ${hit ? 'WALL' : ''} g${car.engine.gear} thr${f2(car.engine.throttle)} brk${f2(car.engine.brake)} yawR${f2(car.angularVelocity.y)} vlat${f1(car.velocity.x)} vfwd${f1(car.velocity.z)}`);
  }
  if (first < 0) return { keepMin: 1, keep15: 1, contact: 0, v0: vBefore, backing: false, stopped: false, hitDeg: 0 };
  return { keepMin: vMin / vBefore, keep15: v15 / vBefore, contact, v0: vBefore, backing, stopped: vMin < 3 / 3.6, hitDeg };
};
if (args.includes('scrape')) {
  const only = args.find((a) => a.startsWith('car='))?.slice(4) ?? 'jifeng';
  const edge = args.find((a) => a.startsWith('edge='));
  const assists: Assists = { ...THUMB, ...(edge ? { edgeHelp: Number(edge.slice(5)) } : {}) };
  log(`=== SCRAPE: ${only} hands off into a straight barrier (edgeHelp ${assists.edgeHelp}) — speed kept after the touch ===`);
  const slip = Number(args.find((a) => a.startsWith('slip='))?.slice(5) ?? 0);
  const vs = args.find((a) => a.startsWith('v='));
  const ds = args.find((a) => a.startsWith('deg='));
  for (const v of vs ? [Number(vs.slice(2))] : [30, 60, 100]) {
    const cells: string[] = [];
    for (const deg of ds ? [Number(ds.slice(4))] : [5, 15, 30, 45, 90]) {
      const r = scrapeRun(only, v, deg, assists, slip);
      cells.push(`${deg}°: ${r.contact > 0 ? `@${r.hitDeg.toFixed(0)}° ${kmh(r.v0)}k min ${(r.keepMin * 100).toFixed(0)}% 1.5s ${(r.keep15 * 100).toFixed(0)}% touch ${f2(r.contact)}s${r.stopped ? ' STOP' : ''}${r.backing ? ' BACK' : ''}` : 'no touch'}`);
    }
    log(`scrape @${v}${slip ? ` slip ${slip}°` : ''}: ${cells.join(' | ')}`);
  }
}

/* ───────────────── full lock held: a beginner holds the thumb hard over at low speed ───────────────── */
// The playtest: "新手低速 60 km/h 向左满舵 1.8 s 会过度横甩到 108°–154°". Thumb full over for 1.8 s, then released.
if (args.includes('lock')) {
  const P = CONTROL_PRESETS.thumb;
  const only = args.find((a) => a.startsWith('car='))?.slice(4);
  const hold = Number(args.find((a) => a.startsWith('hold='))?.slice(5) ?? 1.8);
  log(`=== FULL LOCK: thumb 1.0 left for ${hold} s, then released (pad, no barrier) ===`);
  for (const spec of CAR_SPECS.filter((c) => !only || c.id === only)) for (const v of [40, 60, 80]) pilotRun(spec, P, v, (tt) => (tt < hold ? 1 : 0), hold + 3, 'lock');
}
// The same on a real stage (barriers, auto brake on, as the game ships): how far round the body goes against the
// road (not against its own travel), whether it reaches the barrier, and the speed it keeps.
//   roadtests.js lockroad [track=rally-test] [car=jifeng] [hold=1.8]
if (args.includes('lockroad')) {
  const tid = args.find((a) => a.startsWith('track='))?.slice(6);
  const only = args.find((a) => a.startsWith('car='))?.slice(4) ?? 'jifeng';
  const hold = Number(args.find((a) => a.startsWith('hold='))?.slice(5) ?? 1.8);
  for (const def of COURSES.filter((c) => (tid ? c.id === tid : c.id === 'rally-test' || c.id === 'brands-touge' || c.id === 'alpine-snow'))) {
    const tr0 = new TrackSpline(def);
    // The longest nearly straight stretch to start on.
    let bestS = 0;
    let bestLen = 0;
    for (let s0 = 0; s0 < tr0.length; s0 += 10) {
      let len = 0;
      while (len < 150 && Math.abs(tr0.cornerSpeed(s0 + len, 1)) >= 99) len += 2;
      if (len > bestLen) {
        bestLen = len;
        bestS = s0;
      }
    }
    const cells: string[] = [];
    for (const v0 of [40, 60, 80]) {
      for (const dir of [1, -1]) {
        const s = session(def, [only], THUMB);
        const car = s.cars[0];
        const inp = s.inputs[0];
        const tr = s.track;
        place(s, 0, bestS - 80);
        for (let k = 0; k < 120 * 30; k++) {
          tr.forwardAt(car.track.s + 10, _t);
          const err = wrapAngle(Math.atan2(_t.x, _t.z) - Math.atan2(car.velocity.x, car.velocity.z));
          inp.steer = clamp(err * 3 - car.track.lateral * 0.05, -0.4, 0.4);
          inp.brake = car.speedAbs * 3.6 > v0 ? 0.3 : 0;
          stepAll(s);
          if (car.speedAbs * 3.6 >= v0 && car.track.s > bestS - 10) break;
        }
        inp.brake = 0;
        const sm = makeScratchSample();
        let bodyMax = 0;
        let travMax = 0;
        let wallT = -1;
        let vEnd = 0;
        const v1 = car.speedAbs;
        for (let k = 0; k < 120 * (hold + 3); k++) {
          const tt = k / 120;
          inp.steer = tt < hold ? dir : 0;
          stepAll(s);
          tr.sample(car.track.s, sm);
          const road = Math.atan2(sm.tangent.x, sm.tangent.z);
          const body = Math.abs(wrapAngle(carYaw(car) - road));
          const trav = car.speedAbs > 2 ? Math.abs(wrapAngle(Math.atan2(car.velocity.x, car.velocity.z) - road)) : 0;
          if (tt < hold + 0.5) {
            bodyMax = Math.max(bodyMax, body);
            travMax = Math.max(travMax, trav);
          }
          if (wallT < 0 && car.collision.active && car.collision.withCar < 0) wallT = tt;
          if (args.includes('trace') && k % 15 === 0) log(`   ${f2(tt)}s v${kmh(car.speedAbs)} body${f1(body * 57.3)} trav${f1(trav * 57.3)} β${f1(sideslip(car) * 57.3)} lat${f1(car.track.lateral)} ${car.collision.active ? 'WALL' : ''} thr${f2(car.engine.throttle)} brk${f2(car.engine.brake)}`);
          vEnd = car.speedAbs;
        }
        cells.push(`${v0}${dir > 0 ? 'L' : 'R'}: body ${f1(bodyMax * 57.3)}° travel ${f1(travMax * 57.3)}° ${kmh(v1)}→${kmh(vEnd)}k${wallT >= 0 ? ` wall@${f1(wallT)}s` : ''}`);
      }
    }
    log(`lockroad ${def.id} ${only} hold ${hold}s: ${cells.join(' | ')}`);
  }
}
