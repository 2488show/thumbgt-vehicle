/**
 * [丙] Headless camera continuity check. Real physics + the scripted thumb (pilotBot) + the real Camera module, frame
 * by frame like Game.frame (fixed 120 Hz physics, render-time lead), no drawing. Logs every frame's camera pose and
 * reports the largest single-frame change, overall and around each event: gear changes, exit push, a reset, crossing
 * the line, the start (grid sweep → chase). A second pass feeds the camera a car riding over a synthetic crest,
 * washboard and jump to check the vertical follow.
 *
 *   npx vite build --ssr tools/test/camcheck.ts --outDir .tmp/cam && node .tmp/cam/camcheck.js [course] [laps] [jitter]
 *   (or: bash tools/test/camcheck.sh)
 */
import * as THREE from 'three';
import { MAX_PHYSICS_STEPS_PER_FRAME, PHYSICS_DT } from '../../src/core/constants';
import { AI_ASSISTS, CONTROL_PRESETS } from '../../src/core/controls';
import { COURSES } from '../../src/core/courses';
import { events } from '../../src/core/events';
import { DRIVERS, DRIVER_BY_ID, TEAMS, TEAM_BY_ID } from '../../src/core/teams';
import { TrackSpline } from '../../src/core/track/TrackSpline';
import type { CarEntryConfig, CarState, SessionConfig, World } from '../../src/core/types';
import { createDefaultInput, createEnvironment } from '../../src/core/world';
import { AIDrivers } from '../../src/ai/AIDrivers';
import { VehiclePhysics } from '../../src/physics/VehiclePhysics';
import { StageDirector } from '../../src/race/StageDirector';
import { pilotBot } from '../../src/sim/bots';
import { Camera } from '../../src/game/Camera';

const args = process.argv.slice(2);
const courseId = args[0] ?? COURSES[0].id;
const laps = Number(args[1] ?? 2);
const jitter = args.includes('jitter');
// The time scale the game runs at (Game: acc += dt * LOOK.timeScale). Read from settings without importing the DOM side.
const timeScale = Number(process.env.TIMESCALE ?? 1.3);

type Ev = 'start' | 'shift' | 'boost' | 'reset' | 'line' | 'any';

const run = (bumps: boolean): void => {
  const def = COURSES.find((c) => c.id === courseId) ?? COURSES[0];
  const spline = new TrackSpline(def);
  const config: SessionConfig = { mode: 'quick-race', sessionType: 'race', circuitId: def.id, laps, playerDriverId: DRIVERS[0].id, aiDifficulty: 0.6, aiCount: 0, weather: 'dry', timeOfDay: -1, assists: CONTROL_PRESETS.thumb, startingCompound: 'medium', gridOrder: 'qualifying', randomEvents: false, rules: 'street' };
  const entries: CarEntryConfig[] = [{ carId: 0, driverId: DRIVERS[0].id, teamId: DRIVERS[0].teamId, isPlayer: true, compound: 'medium', gridPosition: 1 }];
  const physics = new VehiclePhysics();
  const ai = new AIDrivers();
  const race = new StageDirector();
  const partial = { trackDef: def, track: spline, teams: TEAMS, drivers: DRIVERS, teamById: TEAM_BY_ID, driverById: DRIVER_BY_ID, config };
  const cars = physics.createSession(partial, entries);
  physics.setAssists(0, CONTROL_PRESETS.thumb);
  void AI_ASSISTS;
  const noRace: Omit<World, 'race'> = { mode: 'live', config, trackDef: def, track: spline, cars, env: createEnvironment(def.environment.timeOfDay), playerCarId: 0, time: 0, realTime: 0, paused: false, racingLine: null, teams: TEAMS, drivers: DRIVERS, teamById: TEAM_BY_ID, driverById: DRIVER_BY_ID };
  const world: World = { ...noRace, race: race.createSession(noRace, physics) };
  world.racingLine = ai.createSession(world, []);
  physics.placeOnGridSlot(0, 0);
  physics.holdCar(0, true);
  race.startProcedure();

  const cam3 = new THREE.PerspectiveCamera(60, 390 / 844, 0.35, 7000);
  const post = { blur: 0, flash: 0 };
  const fx = { shake: 0 };
  const cam = new Camera(cam3, post, fx);
  cam.cut(true);
  let wantReset = false;
  let resetDone = false;
  const off = events.on('car:reset', ({ carId }) => {
    if (carId === 0) cam.cut();
  });

  // Synthetic relief for the vertical pass (metres, by distance along the lap).
  const bump = (s: number): number => {
    const L = spline.length;
    const u = ((s % L) + L) % L;
    let y = 0;
    // A crest: 9 m up and down over 260 m.
    if (u > 200 && u < 460) y += 9 * Math.sin(((u - 200) / 260) * Math.PI) ** 2;
    // Washboard: 6 cm ripples, 1.2 m apart, for 120 m.
    if (u > 520 && u < 640) y += 0.06 * Math.sin((u / 1.2) * Math.PI * 2);
    // A kicker and a 22 m flight: the car is in the air, then lands hard (a kink in its height).
    if (u > 700 && u < 708) y += ((u - 700) / 8) * 0.8;
    if (u >= 708 && u < 730) {
      const x = (u - 708) / 22;
      y += 0.8 + 1.6 * x * (1 - x) - 0.8 * x;
    }
    return y;
  };
  const origHeight = spline.heightAt.bind(spline);

  const input = createDefaultInput();
  const bot = { steer: 0 };
  let acc = 0;
  let phase: 'grid' | 'race' = 'grid';
  let prevGear = cars[0].engine.gear;
  let prevLap = cars[0].track.lap;
  let boostOn = false;
  const prevRel = new THREE.Vector3();
  const prevQ = new THREE.Quaternion();
  let prevFov = 0;
  let prevY = 0;
  let prevVy = 0;
  let prevCarY = 0;
  let prevCarVy = 0;
  let first = true;
  let skipNext = false;
  const lastEv: Record<Ev, number> = { start: -1e9, shift: -1e9, boost: -1e9, reset: -1e9, line: -1e9, any: 0 };
  const worst: Record<Ev, { m: number; deg: number; fov: number; t: number }> = {
    start: { m: 0, deg: 0, fov: 0, t: 0 },
    shift: { m: 0, deg: 0, fov: 0, t: 0 },
    boost: { m: 0, deg: 0, fov: 0, t: 0 },
    reset: { m: 0, deg: 0, fov: 0, t: 0 },
    line: { m: 0, deg: 0, fov: 0, t: 0 },
    any: { m: 0, deg: 0, fov: 0, t: 0 },
  };
  const counts: Record<Ev, number> = { start: 0, shift: 0, boost: 0, reset: 0, line: 0, any: 0 };
  const top: { t: number; m: number; deg: number; why: string }[] = [];
  let frames = 0;
  let clock = 0;
  let maxCorr = 0;
  let nearWall = 0;
  let maxVacc = 0;
  let maxVaccAt = '';
  let maxCarVacc = 0;
  let maxLag = 0;
  let washCam = 0;
  let washCar = 0;
  let minClear = 1e9;
  const carDrawn = new THREE.Vector3();
  const jd = new THREE.Vector3();
  const jd2 = new THREE.Vector3();
  const prevD = new THREE.Vector3();
  let prevDeg = 0;
  const jerk = { m: 0, deg: 0, t: 0 };
  const rel = new THREE.Vector3();
  let seed = 7;
  const rnd = (): number => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const maxT = laps * spline.length / 25 + 30;

  while (world.time < maxT && world.race.phase !== 'complete') {
    // Frame time: steady 60 Hz, or a phone's ragged mix of 60, 40, 30 Hz with the odd hitch.
    let dt = 1 / 60;
    if (jitter) {
      const r = rnd();
      dt = r < 0.6 ? 1 / 60 : r < 0.85 ? 1 / 40 : r < 0.98 ? 1 / 30 : 1 / 12;
    }
    clock += dt;
    if (!resetDone && world.time > 45) {
      wantReset = true;
      resetDone = true;
    }
    acc += dt * timeScale;
    let n = 0;
    while (acc >= PHYSICS_DT && n < MAX_PHYSICS_STEPS_PER_FRAME) {
      world.time += PHYSICS_DT;
      input.reset = wantReset;
      if (wantReset) {
        lastEv.reset = clock;
        counts.reset++;
        skipNext = true;
      }
      wantReset = false;
      pilotBot(cars[0], world, input, bot, PHYSICS_DT, 1.6, CONTROL_PRESETS.thumb.driftMax);
      physics.setInput(0, input);
      physics.step(world, PHYSICS_DT);
      race.update(world, PHYSICS_DT);
      acc -= PHYSICS_DT;
      n++;
    }
    if (n === MAX_PHYSICS_STEPS_PER_FRAME) acc = 0;
    const car = cars[0];
    if (phase === 'grid' && world.race.phase === 'racing') {
      phase = 'race';
      lastEv.start = clock;
      counts.start++;
    }
    if (car.engine.gear !== prevGear && phase === 'race') {
      cam.onShift(car.engine.gear < prevGear);
      lastEv.shift = clock;
      counts.shift++;
    }
    prevGear = car.engine.gear;
    const push = (car.engine.exitBoost ?? 0) > 0.05;
    if (push && !boostOn) {
      lastEv.boost = clock;
      counts.boost++;
    }
    boostOn = push;
    if (car.track.lap !== prevLap) {
      lastEv.line = clock;
      counts.line++;
    }
    prevLap = car.track.lap;
    fx.shake = Math.max(0, fx.shake - dt * 2.4);

    const lead = phase === 'race' ? Math.min(acc, PHYSICS_DT) : 0;
    let view: CarState = car;
    if (bumps) {
      // (Relief by where the car is drawn this frame; track.s itself moves on in uneven hops.)
      const pd = spline.project(car.position.x + car.velocity.x * lead, car.position.z + car.velocity.z * lead, car.track.s);
      const by = bump(pd.s);
      view = { ...car, position: car.position.clone().setY(car.position.y + by) } as CarState;
      spline.heightAt = (s: number, l = 0) => origHeight(s, l) + bump(s);
    }
    if (phase === 'grid') cam.grid(view, dt);
    else cam.chase(view, dt, lead, spline, world.time);
    spline.heightAt = origHeight;

    carDrawn.copy(view.position).addScaledVector(car.velocity, lead);
    rel.subVectors(cam3.position, carDrawn);
    if (skipNext) prevD.set(0, 0, 0);
    if (!first && !skipNext) {
      const dm = rel.distanceTo(prevRel);
      const dq = (2 * Math.acos(Math.min(1, Math.abs(cam3.quaternion.dot(prevQ)))) * 180) / Math.PI;
      const df = Math.abs(cam3.fov - prevFov);
      // Per frame at 60 Hz: a longer frame is allowed proportionally more.
      const k = (1 / 60) / dt;
      const m = dm * k;
      const deg = dq * k;
      const fv = df * k;
      // Change of the per-frame change: steady motion (a hairpin) is smooth, a jump spikes here.
      const dRel = jd.subVectors(rel, prevRel);
      const jm = prevD.lengthSq() > 0 ? jd2.subVectors(dRel.clone().multiplyScalar(k), prevD).length() : 0;
      prevD.copy(dRel).multiplyScalar(k);
      const jdeg = Math.abs(deg - prevDeg);
      prevDeg = deg;
      if (jm > jerk.m) {
        jerk.m = jm;
        jerk.t = world.time;
      }
      jerk.deg = Math.max(jerk.deg, jdeg);
      for (const e of ['start', 'shift', 'boost', 'reset', 'line', 'any'] as Ev[]) {
        if (e !== 'any' && clock - lastEv[e] > 0.7) continue;
        const w = worst[e];
        if (m > w.m) {
          w.m = m;
          w.t = world.time;
        }
        w.deg = Math.max(w.deg, deg);
        w.fov = Math.max(w.fov, fv);
      }
      if (process.env.TRACE && Math.abs(world.time - Number(process.env.TRACE)) < 0.25) console.log(`t=${world.time.toFixed(3)} rel=${rel.x.toFixed(2)},${rel.y.toFixed(2)},${rel.z.toFixed(2)} yaw=${(Math.atan2(2 * (car.quaternion.w * car.quaternion.y + car.quaternion.x * car.quaternion.z), 1 - 2 * (car.quaternion.y ** 2 + car.quaternion.x ** 2)) * 57.3).toFixed(1)} dir=${(Math.atan2(car.velocity.x, car.velocity.z) * 57.3).toFixed(1)} lead=${lead.toFixed(4)} n=${n} dt=${dt.toFixed(3)} m=${m.toFixed(3)} deg=${deg.toFixed(2)} corr=${cam.debug.corridor.toFixed(2)} floor=${cam.debug.floor.toFixed(3)} base=${cam.debug.baseY.toFixed(3)} ky=${(cam3.position.y - cam.debug.baseY - cam.debug.height).toFixed(3)} dist=${cam.debug.dist.toFixed(2)} h=${cam.debug.height.toFixed(2)} fov=${cam3.fov.toFixed(1)} roll=${cam.debug.roll.toFixed(3)} y=${cam3.position.y.toFixed(3)} cary=${view.position.y.toFixed(3)} s=${car.track.s.toFixed(1)} lat=${car.track.lateral.toFixed(1)} gear=${car.engine.gear} push=${(car.engine.exitBoost ?? 0).toFixed(2)} ax=${car.localAccel.z.toFixed(1)}`);
      top.push({ t: world.time, m, deg, why: `v=${(car.speedAbs * 3.6).toFixed(0)} g${car.engine.gear} s=${car.track.s.toFixed(0)} ${phase}` });
      if (top.length > 400) {
        top.sort((a, b) => b.m + b.deg * 0.1 - (a.m + a.deg * 0.1));
        top.length = 5;
      }
      if (phase === 'race') {
        maxCorr = Math.max(maxCorr, cam.debug.corridor);
        // Is the camera inside the corridor (with half a metre to spare)?
        const pr = spline.project(cam3.position.x, cam3.position.z, car.track.s);
        const c = spline.corridorAt(pr.s, pr.lateral);
        if (pr.lateral < c.minLateral + 0.5 || pr.lateral > c.maxLateral - 0.5) nearWall++;
        if (bumps) {
          const gy = origHeight(pr.s, pr.lateral) + bump(pr.s);
          minClear = Math.min(minClear, cam3.position.y - gy);
          const vy = (cam3.position.y - prevY) / dt;
          const ay = Math.abs(vy - prevVy) / dt;
          const cvy = (view.position.y - prevCarY) / dt;
          const cay = Math.abs(cvy - prevCarVy) / dt;
          if (ay > maxVacc) maxVaccAt = `t=${world.time.toFixed(2)} s=${car.track.s.toFixed(0)} dt=${dt.toFixed(3)}`;
          maxVacc = Math.max(maxVacc, ay);
          maxCarVacc = Math.max(maxCarVacc, cay);
          const u = ((car.track.s % spline.length) + spline.length) % spline.length;
          if (u > 530 && u < 630) {
            washCam = Math.max(washCam, ay);
            washCar = Math.max(washCar, cay);
          }
          maxLag = Math.max(maxLag, Math.abs(cam3.position.y - view.position.y - cam.debug.height));
          prevVy = vy;
          prevCarVy = cvy;
        }
      }
    }
    prevY = cam3.position.y;
    prevCarY = view.position.y;
    prevRel.copy(rel);
    prevQ.copy(cam3.quaternion);
    prevFov = cam3.fov;
    first = false;
    skipNext = false;
    frames++;
  }
  off();
  top.sort((a, b) => b.m + b.deg * 0.1 - (a.m + a.deg * 0.1));
  const f = (w: { m: number; deg: number; fov: number }): string => `${w.m.toFixed(3)} m  ${w.deg.toFixed(2)}°  视角 ${w.fov.toFixed(2)}°`;
  console.log(`## ${def.id} ${laps} 圈  ${jitter ? '帧时长抖动（60/40/30/12 Hz 混合）' : '稳定 60 Hz'}  ${bumps ? '合成起伏' : '原路面'}  共 ${frames} 帧，模拟 ${world.time.toFixed(0)} 秒，比赛状态 ${world.race.phase}`);
  console.log(`每帧最大变化（镜头相对车的位置 / 朝向 / 视角，换算到 60 Hz 一帧）`);
  console.log(`  全程      ${f(worst.any)}  在 t=${worst.any.t.toFixed(1)}`);
  console.log(`  发车切换  ${f(worst.start)}  (${counts.start} 次)`);
  console.log(`  换挡      ${f(worst.shift)}  (${counts.shift} 次)`);
  console.log(`  助推      ${f(worst.boost)}  (${counts.boost} 次)`);
  console.log(`  复位之后  ${f(worst.reset)}  (${counts.reset} 次；复位那一帧本身是有意的切镜，不计)`);
  console.log(`  过起点    ${f(worst.line)}  (${counts.line} 次)`);
  console.log(`  突变（相邻两帧变化量之差，跳一下会在这里冒尖）：位置 ${jerk.m.toFixed(3)} m  朝向 ${jerk.deg.toFixed(2)}°  在 t=${jerk.t.toFixed(1)}`);
  console.log(`  最大的 3 帧: ${top.slice(0, 3).map((x) => `t=${x.t.toFixed(1)} ${x.m.toFixed(3)}m ${x.deg.toFixed(2)}° ${x.why}`).join(' | ')}`);
  console.log(`  护栏：镜头被推回路内最多 ${maxCorr.toFixed(2)} m；离护栏不足 0.5 m 的帧 ${nearWall}`);
  if (bumps) console.log(`  起伏：镜头竖直加速度最大 ${maxVacc.toFixed(1)} m/s²（${maxVaccAt}）（车 ${maxCarVacc.toFixed(0)}）；搓板段 镜头 ${washCam.toFixed(1)} / 车 ${washCar.toFixed(0)} m/s²；镜头高度偏离设计值最多 ${maxLag.toFixed(2)} m；离地最低 ${minClear.toFixed(2)} m`);
  race.dispose();
  ai.dispose();
  physics.dispose();
};

run(false);
run(true);
