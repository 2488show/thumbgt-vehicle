/**
 * Headless race: real physics + AI + race director, no rendering. Dev-only (not imported by the game).
 *   npx vite build --ssr src/sim/race.ts --outDir /tmp/race && node /tmp/race/race.js <circuitId> <laps> <player> [ai=7] [diff=0.8] [car=jifeng]
 *   player: pilot (scripted thumb on the feel model) | ai | none (time trial for the AI field only)
 *   extra: fd=<0..1> overrides the player's car front-drive share (same car, different driveline)
 *          bz=auto  dev boost strips on long straights (only if the track has none); zones=s0:len,...  strips by hand
 *          kick=cp:at:len:amp,...  extra kickers (amp < 0 = a crest of |amp|) to test landings; landlog=1 prints each grading
 *          blip=hold,gap  let go mid-slide like the playtest video; react=s thumb reaction delay
 */
import { PHYSICS_DT } from '../core/constants';
import { events } from '../core/events';
import { CORE_CIRCUITS } from '../core/circuits';
import { COURSES } from '../core/courses';
import { DRIVERS, DRIVER_BY_ID, TEAMS, TEAM_BY_ID } from '../core/teams';
import { TrackSpline } from '../core/track/TrackSpline';
import type { Assists, CarEntryConfig, CarState, DriverInput, SessionConfig, TrackDefinition, World } from '../core/types';
import { createDefaultInput, createEnvironment } from '../core/world';
import { AIDrivers } from '../ai/AIDrivers';
import { VehiclePhysics } from '../physics/VehiclePhysics';
import { StageDirector } from '../race/StageDirector';
import { AI_ASSISTS, CONTROL_PRESETS } from '../core/controls';
import { pilotBot } from './bots';
import { ARC, FEEL_STATS, LAND_LOG, PILOT } from '../physics/Feel';
import { FEEL_PRESETS } from '../physics/feelPresets';
import { CAR_SPEC_BY_ID } from '../core/cars';
import type { PhysCar } from '../physics/PhysCar';
import { bodySlip, fullAngle, lineSpeed, meanGrip } from '../physics/Feel';

export const ALL_CIRCUITS: TrackDefinition[] = [...COURSES, ...CORE_CIRCUITS];

export type PlayerKind = 'ai' | 'pilot' | 'none' | 'hands';

export interface RaceOptions {
  circuitId: string;
  laps: number;
  player: PlayerKind;
  playerDriverId: string;
  aiCount: number;
  difficulty: number;
  sessionType?: 'race' | 'practice';
  maxSeconds?: number;
  log?: (s: string) => void;
  trace?: { carId: number; from: number; to: number };
  eager?: number;
  lag?: number;
  /** Human-like reaction delay (s): the thumb acts on what the bot saw this long ago. */
  react?: number;
  /**
   * Like the playtest video: after holding a slide for `blip[0]` s the thumb lets go for `blip[1]` s in the middle of
   * the corner, then picks the slide up again (at most once per slide).
   */
  blip?: [number, number];
  /** Share of the racing line's offset the scripted thumb aims for (0 = middle of the road). */
  lineShare?: number;
  /** Dev: replace the road surface (asphalt) with this one, e.g. 'dirt'. */
  surface?: string;
  assists?: Partial<Assists>;
  /**
   * player=hands: the thumb stays off the screen (steer 0). With handsWall > 0 it only steers (as the pilot bot
   * would) while the car is within this many metres of a barrier or would reach it within 0.8 s.
   */
  handsWall?: number;
  /** Time series of the player car every `series` seconds (speed, pedals, auto brake, room, next corner, gear). */
  series?: number;
  /**
   * Dev: boost strips (加速带) for testing the release logic before the track package's finder lands.
   * 'auto' = one strip at the start of every long straight (see devBoostZones), only if the track has none of its own;
   * a list = these strips (s0, len in m), added to whatever the track already has.
   */
  zones?: 'auto' | { s0: number; len: number }[];
  /** Dev: extra kickers/humps on the road (cp, at, len, amp; kind kicker unless amp < 0 → hump of |amp|), to test landings. */
  kicks?: { cp: number; at: number; len: number; amp: number }[];
}

export interface CarReport {
  carId: number;
  driver: string;
  car: string;
  position: number;
  laps: number;
  best: number;
  lapTimes: number[];
  resets: number;
  offtracks: number;
  collisions: number;
  /** Barrier touches (contacts under 0.3 s apart count once) and seconds in contact with a barrier. */
  walls: number;
  wallT: number;
  maxSpeed: number;
  maxLatErr: number;
  maxLatErrS: number;
  offTime: number;
  /** Times the car went past 100° to its direction of travel; largest body roll (deg); share of hard-cornering time with a wheel in the air; mean and lowest racing speed (m/s). */
  spins: number;
  maxRoll: number;
  liftShare: number;
  avgSpeed: number;
  minSpeed: number;
  status: string;
  /**
   * 第三轮统计（每圈）：加速带放能次数、平均放了几格；腾空（四轮离地 ≥ 0.25 s）次数和秒数；落地评级 完美/一般/歪；
   * 推力开始（出弯、加速带、落地，任何一次 boostTimer 往上跳）后 3 s 内撞墙的次数和推力次数；其中加速带放能后 3 s 内撞墙。
   */
  zoneN: number;
  zoneCells: number;
  airN: number;
  airT: number;
  land: [number, number, number];
  pushN: number;
  pushWalls: number;
  zoneWalls: number;
}

/**
 * Dev boost strips: one 40 m strip 15 m into every straight at least 150 m long (the drivable line's corner speed
 * above 180 km/h all the way) with no corner slower than 90 km/h within 250 m of the strip. Only for testing the
 * physics; the real finder lives in TrackSpline (track package).
 */
export const devBoostZones = (spline: TrackSpline): { s0: number; len: number }[] => {
  const L = spline.length;
  // (Fixed grip, not the current preset's: the strips are a property of the road.)
  const g = 2.1 * 0.84;
  const n = Math.floor(L);
  const straight = new Uint8Array(n);
  for (let i = 0; i < n; i++) straight[i] = lineSpeed(spline, i, g) >= 50 ? 1 : 0;
  // Start somewhere that is not straight so a run is never split by the wrap.
  let start = 0;
  while (start < n && straight[start]) start++;
  if (start >= n) return [{ s0: 50, len: 40 }];
  const out: { s0: number; len: number }[] = [];
  let run = 0;
  for (let j = 1; j <= n; j++) {
    const i = (start + j) % n;
    if (straight[i]) {
      run++;
      continue;
    }
    if (run >= 150) {
      const s0 = (i - run + 15 + n) % n;
      let slow = 100;
      for (let d = 0; d < 250; d += 2) slow = Math.min(slow, lineSpeed(spline, s0 + d, g));
      if (slow >= 25) out.push({ s0, len: 40 });
    }
    run = 0;
  }
  return out.sort((a, b) => a.s0 - b.s0);
};


export const runRace = (o: RaceOptions): { reports: CarReport[]; seconds: number; trackLength: number; world: World } => {
  const baseDef = ALL_CIRCUITS.find((c) => c.id === o.circuitId) ?? ALL_CIRCUITS[0];
  const trackDef: TrackDefinition = o.kicks
    ? { ...baseDef, relief: [...(baseDef.relief ?? []), ...o.kicks.map((k) => ({ cp: k.cp, kind: (k.amp < 0 ? 'hump' : 'kicker') as 'hump' | 'kicker', at: k.at, len: k.len, amp: Math.abs(k.amp) }))] }
    : baseDef;
  const spline = new TrackSpline(trackDef);
  if (o.surface) {
    // Dev: the whole road as another surface (e.g. 'dirt' = compacted gravel), run-off and kerbs unchanged.
    const orig = spline.surfaceAt.bind(spline);
    const to = o.surface as ReturnType<TrackSpline['surfaceAt']>;
    spline.surfaceAt = (s: number, lat: number) => {
      const x = orig(s, lat);
      return x === 'asphalt' ? to : x;
    };
  }
  if (o.zones) {
    // ('auto' only when the track has no strips of its own: once the track package's finder is in, it is a no-op.)
    const add = o.zones === 'auto' ? (spline.boostZones.length ? [] : devBoostZones(spline)) : o.zones.map((z) => ({ s0: spline.wrapS(z.s0), len: z.len }));
    spline.boostZones = [...spline.boostZones, ...add].sort((a, b) => a.s0 - b.s0);
    if (o.log) o.log(`boost zones: ${spline.boostZones.map((z) => `${z.s0.toFixed(0)}+${z.len}`).join(' ')}`);
  }
  const sessionType = o.sessionType ?? 'race';
  const player = DRIVER_BY_ID[o.playerDriverId] ?? DRIVERS[0];
  const playerAssists: Assists = o.player === 'ai' ? AI_ASSISTS : { ...CONTROL_PRESETS.thumb, ...(o.assists ?? {}) };
  const config: SessionConfig = { mode: 'quick-race', sessionType, circuitId: trackDef.id, laps: o.laps, playerDriverId: player.id, aiDifficulty: o.difficulty, aiCount: o.aiCount, weather: 'dry', timeOfDay: -1, assists: playerAssists, startingCompound: 'medium', gridOrder: 'random', randomEvents: false, rules: 'street' };
  const others = DRIVERS.filter((d) => d.id !== player.id).slice(0, o.aiCount);
  const lineup = [player, ...others];
  const entries: CarEntryConfig[] = lineup.map((d, i) => ({ carId: i, driverId: d.id, teamId: d.teamId, isPlayer: i === 0, compound: 'medium', gridPosition: lineup.length - i }));
  const physics = new VehiclePhysics();
  const ai = new AIDrivers();
  const race = new StageDirector();
  const env = createEnvironment(trackDef.environment.timeOfDay);
  const partial = { trackDef, track: spline, teams: TEAMS, drivers: DRIVERS, teamById: TEAM_BY_ID, driverById: DRIVER_BY_ID, config };
  const cars = physics.createSession(partial, entries);
  for (const c of cars) physics.setAssists(c.id, c.isPlayer ? playerAssists : AI_ASSISTS);
  const worldNoRace: Omit<World, 'race'> = { mode: 'live', config, trackDef, track: spline, cars, env, playerCarId: 0, time: 0, realTime: 0, paused: false, racingLine: null, teams: TEAMS, drivers: DRIVERS, teamById: TEAM_BY_ID, driverById: DRIVER_BY_ID };
  const raceState = race.createSession(worldNoRace, physics);
  const world: World = { ...worldNoRace, race: raceState };
  const aiIds = o.player === 'ai' ? cars.map((c) => c.id) : cars.filter((c) => !c.isPlayer).map((c) => c.id);
  world.racingLine = ai.createSession(world, aiIds);

  if (sessionType === 'race') {
    for (const c of cars) {
      physics.placeOnGridSlot(c.id, c.gridPosition - 1);
      physics.holdCar(c.id, true);
    }
    race.startProcedure();
  } else {
    const n = cars.length;
    const gap = spline.length / Math.max(1, n);
    cars.forEach((c, i) => physics.resetCar(c.id, spline.wrapS(-250 - gap * (n - 1 - i) * 0.6)));
  }

  const stats = cars.map(() => ({ resets: 0, offtracks: 0, collisions: 0, maxSpeed: 0, maxLatErr: 0, maxLatErrS: 0, offTime: 0, spins: 0, spun: false, walls: 0, wallOff: 9, wallT: 0, maxRoll: 0, hardT: 0, liftT: 0, sumV: 0, nV: 0, minV: 1e9, went: false, zoneN: 0, zoneCells: 0, airN: 0, airT: 0, airCur: 0, land: [0, 0, 0] as [number, number, number], pushN: 0, pushWalls: 0, zoneWalls: 0, pushAt: -99, zoneAt: -99, timerPrev: 0 }));
  const offs = [
    events.on('car:reset', ({ carId }) => stats[carId] && stats[carId].resets++),
    events.on('car:offtrack', ({ carId }) => stats[carId] && stats[carId].offtracks++),
    events.on('car:collision', ({ carId }) => stats[carId] && stats[carId].collisions++),
    events.on('car:boost-zone', ({ carId, charge }) => {
      const st = stats[carId];
      if (!st) return;
      st.zoneN++;
      st.zoneCells += charge;
      st.zoneAt = world.time;
      if (o.log) o.log(`t=${world.time.toFixed(1)} car ${carId} BOOST-ZONE charge=${charge.toFixed(2)} s=${cars[carId].track.s.toFixed(0)} v=${(cars[carId].speedAbs * 3.6).toFixed(0)}`);
    }),
    events.on('car:landing', ({ carId, airtime, quality, boost }) => {
      const st = stats[carId];
      if (!st) return;
      st.land[quality === 'perfect' ? 0 : quality === 'ok' ? 1 : 2]++;
      if (o.log) o.log(`t=${world.time.toFixed(1)} car ${carId} LANDING ${quality} air=${airtime.toFixed(2)} boost=${boost ? 1 : 0} s=${cars[carId].track.s.toFixed(0)} v=${(cars[carId].speedAbs * 3.6).toFixed(0)}`);
    }),
  ];
  const pcars = (physics as unknown as { cars: PhysCar[] }).cars;
  const input: DriverInput = createDefaultInput();
  const botState = { steer: 0 };
  const steerHist: number[] = [];
  let blipT = 0;
  let slideT = 0;
  let blipDone = false;
  let blips = 0;
  const _hs = spline.sample(0);
  const pcar = pcars[0];
  let nextSeries = 0;
  const maxSteps = Math.round((o.maxSeconds ?? 1200) / PHYSICS_DT);
  let steps = 0;
  for (; steps < maxSteps; steps++) {
    world.time += PHYSICS_DT;
    if (o.player === 'hands') {
      pilotBot(cars[0], world, input, botState, PHYSICS_DT, o.eager ?? 1.2, CONTROL_PRESETS.thumb.driftMax ?? 0.72, o.lag ?? 9, 0);
      const c = cars[0];
      let keep = 0;
      if (o.handsWall && o.handsWall > 0) {
        const smp = spline.sample(c.track.s, _hs);
        const side = c.track.lateral >= 0 ? 1 : -1;
        const barrier = side > 0 ? smp.barrierL : smp.barrierR;
        const out = (c.velocity.x * smp.left.x + c.velocity.z * smp.left.z) * side;
        const gap = barrier - Math.abs(c.track.lateral) - 1;
        if (barrier > 0 && (gap < o.handsWall || (out > 0 && gap < out * 0.8))) keep = 1;
      }
      input.steer = keep ? input.steer : 0;
      if (!keep) botState.steer = 0;
      physics.setInput(0, input);
    } else if (o.player === 'pilot') {
      pilotBot(cars[0], world, input, botState, PHYSICS_DT, o.eager ?? 1.2, CONTROL_PRESETS.thumb.driftMax ?? 0.72, o.lag ?? 9, o.lineShare ?? 0);
      if (o.blip) {
        const [hold, gap] = o.blip;
        if (blipT > 0) {
          blipT -= PHYSICS_DT;
          input.steer = 0;
          if (blipT <= 0) blipDone = true;
        } else if (Math.abs(input.steer) > 0.6) {
          slideT += PHYSICS_DT;
          if (slideT > hold && !blipDone) {
            blipT = gap;
            blips++;
            input.steer = 0;
          }
        } else if (Math.abs(input.steer) < 0.3) {
          slideT = 0;
          blipDone = false;
        }
      }
      if (o.react) {
        steerHist.push(input.steer);
        const k = Math.round(o.react / PHYSICS_DT);
        input.steer = steerHist.length > k ? (steerHist.shift() as number) : 0;
      }
      physics.setInput(0, input);
    }
    ai.update(world, PHYSICS_DT);
    for (const id of aiIds) physics.setInput(id, ai.getInput(id));
    physics.step(world, PHYSICS_DT);
    race.update(world, PHYSICS_DT);
    if (o.series && o.log && world.race.phase === 'racing' && world.time >= nextSeries) {
      nextSeries = world.time + o.series;
      const c = cars[0];
      const heat = (playerAssists.entryHeat ?? 1);
      const mu = 1;
      // Next corner: first point ahead where the drivable line is tighter than 250 m; its line speed at the current grip.
      let dc = -1;
      let vc = 0;
      for (let dd = 0; dd <= 400; dd += 2) {
        const v = lineSpeed(spline, c.track.s + dd, ARC.grip * mu * ARC.entry) * heat;
        if (v < 99) {
          dc = dd;
          vc = v;
          break;
        }
      }
      o.log(`T t=${world.time.toFixed(2)} s=${c.track.s.toFixed(0)} lat=${c.track.lateral.toFixed(1)} v=${(c.speedAbs * 3.6).toFixed(1)} fwd=${(c.track.forwardSpeed * 3.6).toFixed(1)} g=${c.engine.gear} rpm=${c.engine.rpm.toFixed(0)} thr=${c.engine.throttle.toFixed(2)} brk=${c.engine.brake.toFixed(2)} ab=${c.engine.autoBrake ? 1 : 0} room=${pcar.feelRoom.toFixed(2)} plan=${pcar.brakePlan.toFixed(2)} mu=${meanGrip(pcar).toFixed(2)} grade=${spline.sample(c.track.s, _hs).grade.toFixed(3)} contact=${c.wheels.map((w) => (w.contact ? 1 : 0)).join("")} short=${pcar.feelShort.toFixed(2)} boost=${pcar.boostTimer > 0 ? pcar.boostTimer.toFixed(2) : 0} store=${(pcar.boostStore ?? 0).toFixed(2)} fz=${(Math.abs(bodySlip(pcar)) / fullAngle(pcar)).toFixed(2)} strip=${spline.boostAt(c.track.s) ? 1 : 0} charge=${pcar.driftCharge.toFixed(2)} lonG=${(c.localAccel.z / 9.81).toFixed(2)} latG=${(c.localAccel.x / 9.81).toFixed(2)} steer=${input.steer.toFixed(2)} corner=${dc}m@${(vc * 3.6).toFixed(0)} wall=${c.collision.active && c.collision.withCar < 0 ? 1 : 0} back=${pcar.backTimer > 0 ? 1 : 0} surf=${c.wheels.map((w) => w.surface[0]).join('')} off=${c.track.wheelsOff}`);
    }
    for (const c of cars) {
      if (c.speed > stats[c.id].maxSpeed) stats[c.id].maxSpeed = c.speed;
      if (world.racingLine && world.race.phase === 'racing' && c.speed > 8) {
        const rl = world.racingLine;
        const le = Math.abs(c.track.lateral - rl[Math.floor((c.track.s / spline.length) * rl.length) % rl.length].lateral);
        if (le > stats[c.id].maxLatErr) {
          stats[c.id].maxLatErr = le;
          stats[c.id].maxLatErrS = c.track.s;
        }
        if (c.track.wheelsOff >= 2) stats[c.id].offTime += PHYSICS_DT;
        const st = stats[c.id];
        // A barrier contact: counted once per touch (contacts less than 0.3 s apart are the same scrape).
        const wallNow = c.collision.active && c.collision.withCar < 0;
        if (wallNow) {
          if (st.wallOff > 0.3) {
            st.walls++;
            if (o.log) o.log(`t=${world.time.toFixed(1)} car ${c.id} WALL at s=${c.track.s.toFixed(0)} lat=${c.track.lateral.toFixed(1)} v=${(c.speedAbs * 3.6).toFixed(0)} impulse=${c.collision.impulse.toFixed(0)}`);
          }
          if (st.wallOff > 0.3) {
            if (world.time - st.pushAt <= 3) st.pushWalls++;
            if (world.time - st.zoneAt <= 3) st.zoneWalls++;
          }
          st.wallOff = 0;
          st.wallT += PHYSICS_DT;
        } else st.wallOff += PHYSICS_DT;
        const q = c.quaternion;
        const yaw = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x));
        let b = Math.atan2(c.velocity.x, c.velocity.z) - yaw;
        while (b > Math.PI) b -= 2 * Math.PI;
        while (b < -Math.PI) b += 2 * Math.PI;
        const spun = Math.abs(b) > 1.75;
        if (spun && !st.spun) st.spins++;
        st.spun = spun;
        const roll = Math.abs(Math.asin(Math.max(-1, Math.min(1, 2 * (q.w * q.z + q.x * q.y))))) * 57.2958;
        if (roll > st.maxRoll) st.maxRoll = roll;
        if (o.log && roll > 25 && world.time - ((st as { rollT?: number }).rollT ?? -9) > 1) {
          (st as { rollT?: number }).rollT = world.time;
          o.log(`ROLL t=${world.time.toFixed(2)} car ${c.id} roll=${roll.toFixed(0)} v=${(c.speedAbs * 3.6).toFixed(0)} s=${c.track.s.toFixed(0)} lat=${c.track.lateral.toFixed(1)} contact=${c.wheels.map((w) => (w.contact ? 1 : 0)).join('')} travel=${c.wheels.map((w) => w.suspensionTravel.toFixed(2)).join('/')} load=${c.wheels.map((w) => (w.load / 1000).toFixed(1)).join('/')} y=${c.position.y.toFixed(2)} walls=${c.track.wheelsOff}`);
        }
        if (Math.abs(c.localAccel.x) > 0.8 * 9.81) {
          st.hardT += PHYSICS_DT;
          if (c.wheels.some((w) => !w.contact)) st.liftT += PHYSICS_DT;
        }
        // A push starts whenever the push timer jumps up (exit push before this round; strip release or landing now).
        const pc = pcars[c.id];
        if (pc.boostTimer > st.timerPrev + 0.05) {
          st.pushN++;
          st.pushAt = world.time;
        }
        st.timerPrev = pc.boostTimer;
        // Airtime: all four wheels off the ground; a hop of 0.25 s or more counts.
        if (c.wheels.every((w) => !w.contact)) st.airCur += PHYSICS_DT;
        else {
          if (st.airCur >= 0.25) {
            st.airN++;
            st.airT += st.airCur;
          }
          st.airCur = 0;
        }
        st.sumV += c.speedAbs;
        st.nV++;
        // (Lowest speed once under way: not the standing start, not a reset.)
        if (c.speedAbs > 25) st.went = true;
        if (st.went && !c.chassis.held && c.speedAbs < st.minV) st.minV = c.speedAbs;
      }
      if (o.log && world.race.phase === 'racing') {
        const st = stats[c.id] as { slow?: boolean };
        const slow = c.speedAbs < 6 && !c.chassis.held;
        if (slow && !st.slow) o.log(`t=${world.time.toFixed(1)} car ${c.id} ${c.specId} SLOW at s=${c.track.s.toFixed(0)} lat=${c.track.lateral.toFixed(1)} surf=${c.wheels.map((w) => w.surface[0]).join('')} gear=${c.engine.gear} rpm=${c.engine.rpm.toFixed(0)}`);
        st.slow = slow;
      }
    }
    if (o.trace && o.log && world.time >= o.trace.from && world.time <= o.trace.to && steps % 30 === 0) {
      const c = cars[o.trace.carId];
      const inp = o.trace.carId === 0 && o.player !== 'ai' ? input : ai.getInput(c.id);
      o.log(`t=${world.time.toFixed(2)} s=${c.track.s.toFixed(0)} lat=${c.track.lateral.toFixed(1)} v=${(c.speed * 3.6).toFixed(0)} g${c.engine.gear}>${c.engine.targetGear} rpm=${c.engine.rpm.toFixed(0)} thr=${inp.throttle.toFixed(2)} brk=${inp.brake.toFixed(2)} st=${inp.steer.toFixed(2)} eThr=${c.engine.throttle.toFixed(2)} ab=${c.engine.autoBrake ? 1 : 0} hb=${c.engine.handbrake ? 1 : 0} surf=${c.wheels.map((w) => w.surface[0]).join('')} slipA=${c.wheels.map((w) => (w.slipAngle * 57.3).toFixed(0)).join('/')} fwd=${c.track.forwardSpeed.toFixed(1)} steerDeg=${(c.wheels[0].steerAngle * 57.3).toFixed(1)}/${(c.wheels[1].steerAngle * 57.3).toFixed(1)} yawR=${c.angularVelocity.y.toFixed(2)} latG=${(c.localAccel.x / 9.81).toFixed(2)} lonG=${(c.localAccel.z / 9.81).toFixed(2)} load=${c.wheels.map((w) => (w.load / 1000).toFixed(1)).join('/')} sr=${c.wheels.map((w) => w.slipRatio.toFixed(2)).join('/')} lineLat=${world.racingLine ? world.racingLine[Math.floor((c.track.s / spline.length) * world.racingLine.length) % world.racingLine.length].lateral.toFixed(1) : ''}`);
    }
    if (world.race.phase === 'complete') break;
    if (sessionType !== 'race' && cars.every((c) => c.track.lap > o.laps)) break;
  }
  for (const off of offs) off();
  const reports: CarReport[] = cars.map((c: CarState) => {
    const e = world.race.entryByCar[c.id];
    const d = DRIVER_BY_ID[c.driverId];
    const st = stats[c.id];
    return {
      carId: c.id,
      driver: d ? d.code : '?',
      car: TEAM_BY_ID[c.teamId]?.name ?? '?',
      position: e ? e.position : 0,
      laps: e ? e.lapsCompleted : c.track.lap,
      best: e ? e.bestLap : 0,
      lapTimes: e ? e.lapTimes.slice() : [],
      resets: st.resets,
      offtracks: st.offtracks,
      collisions: st.collisions,
      walls: st.walls,
      wallT: st.wallT,
      maxSpeed: st.maxSpeed,
      maxLatErr: st.maxLatErr,
      maxLatErrS: st.maxLatErrS,
      offTime: st.offTime,
      spins: st.spins,
      maxRoll: st.maxRoll,
      liftShare: st.hardT > 0 ? st.liftT / st.hardT : 0,
      avgSpeed: st.nV ? st.sumV / st.nV : 0,
      minSpeed: st.minV < 1e8 ? st.minV : 0,
      status: e ? e.status : c.status,
      zoneN: st.zoneN,
      zoneCells: st.zoneCells,
      airN: st.airN,
      airT: st.airT,
      land: st.land,
      pushN: st.pushN,
      pushWalls: st.pushWalls,
      zoneWalls: st.zoneWalls,
    };
  });
  reports.sort((a, b) => a.position - b.position);
  race.dispose();
  ai.dispose();
  physics.dispose();
  return { reports, seconds: steps * PHYSICS_DT, trackLength: spline.length, world };
};

const proc = (globalThis as { process?: { argv: string[] } }).process;
if (proc && proc.argv[1] && proc.argv[1].includes('race')) {
  const a = proc.argv.slice(2);
  const kv = Object.fromEntries(a.filter((x) => x.includes('=')).map((x) => x.split('=') as [string, string]));
  const pos = a.filter((x) => !x.includes('='));
  const player = (pos[2] as PlayerKind) || 'ai';
  const carId = kv.car || 'jifeng';
  if (kv.fd !== undefined) {
    // Same car, another driveline: front-drive share, and a front diff for anything that drives the front.
    const sp = CAR_SPEC_BY_ID[carId] as { frontDrive: number; diffLockF: number; diffLockR: number; layout: string };
    sp.frontDrive = Number(kv.fd);
    sp.layout = sp.frontDrive >= 1 ? 'FF' : sp.frontDrive <= 0 ? 'FR' : '4WD';
    if (sp.frontDrive > 0 && sp.diffLockF === 0) sp.diffLockF = 30;
    if (sp.frontDrive >= 1) sp.diffLockR = 0;
    else if (sp.diffLockR === 0) sp.diffLockR = 60;
  }
  const driver = DRIVERS.find((d) => TEAM_BY_ID[d.teamId].carId === carId) ?? DRIVERS[0];
  const t0 = Date.now();
  const stat = { n: 0, ask: 0, got: 0, fr: 0, rr: 0 };
  if (kv.preset) {
    const p = FEEL_PRESETS.find((x) => x.id === kv.preset);
    if (!p) throw new Error(`no preset ${kv.preset}`);
    for (const [k, v] of Object.entries(p.values)) {
      if (k.startsWith('arc.') && k.slice(4) in ARC) (ARC as Record<string, number>)[k.slice(4)] = v;
      if (k.startsWith('pilot.') && k.slice(6) in PILOT) (PILOT as Record<string, number>)[k.slice(6)] = v;
      if (k === 'pilot.driftMax') CONTROL_PRESETS.thumb.driftMax = v;
      if (k === 'pilot.exitBoost') CONTROL_PRESETS.thumb.exitBoost = v;
      if (k === 'pilot.edgeHelp') CONTROL_PRESETS.thumb.edgeHelp = v;
    }
  }  // Feel-model overrides, e.g. arc.grip=1.3 arc.kb=110 (the same names as the tunables in game/settings.ts).
  for (const [k, v] of Object.entries(kv)) {
    if (k.startsWith('arc.') && k.slice(4) in ARC) (ARC as Record<string, number>)[k.slice(4)] = Number(v);
    if (k.startsWith('pilot.') && k.slice(6) in PILOT) (PILOT as Record<string, number>)[k.slice(6)] = Number(v);
  }

  if (kv.landlog) LAND_LOG.on = true;
  if (kv.stat) FEEL_STATS.on = stat as unknown as Record<string, number>;
  const res = runRace({ circuitId: pos[0] || 'kingsmere', laps: Number(pos[1] || 3), player, playerDriverId: driver.id, aiCount: Number(kv.ai ?? 7), difficulty: Number(kv.diff ?? 0.8), sessionType: (kv.session as 'race' | 'practice') || 'race', maxSeconds: Number(kv.max ?? 1500), eager: kv.eager ? Number(kv.eager) : undefined, lineShare: kv.bline ? Number(kv.bline) : undefined, surface: kv.surf, lag: kv.lag ? Number(kv.lag) : undefined, react: kv.react ? Number(kv.react) : undefined, blip: kv.blip ? (kv.blip.split(',').map(Number) as [number, number]) : undefined, handsWall: kv.wall ? Number(kv.wall) : undefined, series: kv.series ? Number(kv.series) : undefined, kicks: kv.kick ? kv.kick.split(',').map((x) => { const [cp, at, len, amp] = x.split(':').map(Number); return { cp, at, len, amp }; }) : undefined, zones: kv.bz === 'auto' ? 'auto' : kv.zones ? kv.zones.split(',').map((x) => ({ s0: Number(x.split(':')[0]), len: Number(x.split(':')[1] ?? 40) })) : undefined, assists: { ...(kv.heat ? { entryHeat: Number(kv.heat) } : {}), ...(kv.edge ? { edgeHelp: Number(kv.edge) } : {}), ...(kv.boost ? { exitBoost: Number(kv.boost) } : {}) }, log: kv.log || kv.trace || kv.series ? (m) => console.log(m) : undefined, trace: kv.trace ? { carId: Number(kv.trace.split(',')[0]), from: Number(kv.trace.split(',')[1]), to: Number(kv.trace.split(',')[2]) } : undefined });
  const fmt = (t: number): string => (t > 0 && t < 1e6 ? `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, '0')}` : '--');
  console.log(`${pos[0] || 'kingsmere'} ${(res.trackLength / 1000).toFixed(2)} km · ${res.seconds.toFixed(0)} s simulated in ${((Date.now() - t0) / 1000).toFixed(1)} s · player=${player} (${carId})`);
  if (kv.stat) {
    const x = stat as unknown as Record<string, number>;
    console.log(`feel: side force delivered ${((stat.got / Math.max(1, stat.ask)) * 100).toFixed(1)}% of asked over ${(stat.n / 240).toFixed(1)} s of cornering; front short ${((x.kf / stat.n) * 100).toFixed(0)}% rear short ${((x.kr / stat.n) * 100).toFixed(0)}% wheel up ${((x.air / stat.n) * 100).toFixed(0)}% yaw/side ${(x.tau / stat.n).toFixed(2)} rear long use ${(x.circ / stat.n).toFixed(2)}`);
  }
  const per = (r: CarReport, x: number, d = 1): string => (x / Math.max(1, r.laps)).toFixed(d);
  const extra = (r: CarReport): string => `zone ${per(r, r.zoneN)}x${r.zoneN ? (r.zoneCells / r.zoneN).toFixed(2) : '0'} air ${per(r, r.airN)}/${per(r, r.airT)}s land ${r.land.join('/')} pushWall ${r.pushWalls}/${r.pushN} zoneWall ${r.zoneWalls}`;
  for (const r of res.reports) console.log(`P${r.position} ${r.driver} ${r.car.padEnd(7)}${r.carId === 0 && player !== 'ai' ? '*' : ' '} laps ${r.laps} best ${fmt(r.best)} [${r.lapTimes.map(fmt).join(' ')}] vmax ${(r.maxSpeed * 3.6).toFixed(0)} resets ${r.resets} off ${r.offtracks}/${r.offTime.toFixed(1)}s hits ${r.collisions} walls ${r.walls}/${r.wallT.toFixed(1)}s spins ${r.spins} roll ${r.maxRoll.toFixed(0)} lift ${(r.liftShare * 100).toFixed(0)}% avg ${(r.avgSpeed * 3.6).toFixed(0)} min ${(r.minSpeed * 3.6).toFixed(0)} ${extra(r)} latErr ${r.maxLatErr.toFixed(1)}@${r.maxLatErrS.toFixed(0)} ${r.status}`);
}
