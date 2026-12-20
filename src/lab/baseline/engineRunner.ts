/**
 * 本引擎的“纯轮胎物理”车，包成 LabRunner，放在平坦的试验场（pad）上。
 *
 * 放车、推进、读状态的办法照抄 src/physics/roadtests.ts（那个文件一被 import 就会跑全部路测，所以不能直接引用它，场地定义复制一份在这里）。
 * 辅助全关：pedals 预设 = 只有防抱死和自动挡，没有牵引力控制、转向辅助、刹车辅助、赛车线，也没有拇指手感模型。
 *
 * reset 的约定：车从 start.pos 起步，用自动挡油门直线预跑到 start.speed（引擎车有车轮转速和离合，
 * 不能凭空把速度塞给它），交接点在 start.pos 前方。为了让交接点落回 start.pos，会先预跑一次量出路程再从后面起步。
 */
import * as THREE from 'three';
import { GRAVITY, PHYSICS_DT } from '../../core/constants';
import { CAR_SPEC_BY_ID } from '../../core/cars';
import { buildControlPoints } from '../../core/circuits';
import { DRIVERS, DRIVER_BY_ID, TEAMS, TEAM_BY_ID } from '../../core/teams';
import { TrackSpline } from '../../core/track/TrackSpline';
import type { Assists, CarEntryConfig, CarState, DriverInput, RaceState, SessionConfig, TrackDefinition, World } from '../../core/types';
import { createDefaultInput, createEnvironment } from '../../core/world';
import { VehiclePhysics } from '../../physics/VehiclePhysics';
import type { PhysCar } from '../../physics/PhysCar';
import type { CarSnap, LabInput, LabRunner, WheelSnap } from '../types';

type RawPoint = [number, number, number] | [number, number, number, { width?: number; barrierL?: number; barrierR?: number }];

/** 与 roadtests.ts 的 padPoints 相同：两条 2.4 km 直道，宽 380 m 的沥青，护栏在 230 m 外。直道从 (0,0,0) 沿 +z。 */
const padPoints = (o = { barrierL: 230, barrierR: 230 }): RawPoint[] => {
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

const PAD_DEF: TrackDefinition = {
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

/** 纯轮胎物理：和 roadtests.ts 的 PEDALS 完全相同。 */
export const PEDALS: Assists = { tractionControl: 'off', abs: true, autoGears: true, steeringAssist: false, brakingAssist: false, racingLine: 'off' };

export interface EngineRunnerOptions {
  carId?: string;
  assists?: Assists;
  name?: string;
}

type Internals = { cars: PhysCar[]; placeAt: (car: PhysCar, s: number, lateral: number, resetLap: boolean) => void };

let trackCache: TrackSpline | null = null;

export const createEngineRunner = (opts: EngineRunnerOptions = {}): LabRunner => {
  const carId = opts.carId ?? 'jifeng';
  const spec = CAR_SPEC_BY_ID[carId];
  const assists: Assists = { ...(opts.assists ?? PEDALS) };
  const track = (trackCache ??= new TrackSpline(PAD_DEF));
  const team = TEAMS.find((t) => t.carId === carId) ?? TEAMS[0];
  const driver = DRIVERS.find((x) => x.teamId === team.id)!;
  const config: SessionConfig = { mode: 'quick-race', sessionType: 'practice', circuitId: PAD_DEF.id, laps: 10, playerDriverId: DRIVERS[0].id, aiDifficulty: 0.8, aiCount: 0, weather: 'dry', timeOfDay: -1, assists, startingCompound: 'medium', gridOrder: 'performance', randomEvents: false };
  const entries: CarEntryConfig[] = [{ carId: 0, driverId: driver.id, teamId: team.id, isPlayer: true, compound: 'medium', gridPosition: 1 }];
  const physics = new VehiclePhysics();
  const cars: CarState[] = physics.createSession({ trackDef: PAD_DEF, track, teams: TEAMS, drivers: DRIVERS, teamById: TEAM_BY_ID, driverById: DRIVER_BY_ID, config }, entries);
  physics.setAssists(0, assists);
  const race: RaceState = { sessionType: 'practice', phase: 'racing', time: 0, lightsOn: 0, totalLaps: 10, leaderLap: 0, entries: [], entryByCar: [], splitCount: 1, results: null };
  const world: World = { mode: 'live', config, trackDef: PAD_DEF, track, cars, race, env: createEnvironment(14), playerCarId: 0, time: 0, realTime: 0, paused: false, racingLine: null, teams: TEAMS, drivers: DRIVERS, teamById: TEAM_BY_ID, driverById: DRIVER_BY_ID };
  const car = cars[0];
  const inp: DriverInput = createDefaultInput();
  const internals = physics as unknown as Internals;
  const phys = (): PhysCar => internals.cars[0];
  let t = 0;
  const _q = new THREE.Quaternion();
  const _v = new THREE.Vector3();

  const advance = (i: LabInput): void => {
    inp.steer = i.steer;
    inp.throttle = i.throttle;
    inp.brake = i.brake;
    inp.handbrake = (i.handbrake ?? 0) > 0.5;
    inp.gearUp = false;
    inp.gearDown = false;
    physics.setInput(0, inp);
    physics.step(world, PHYSICS_DT);
    // 游戏里“逆着赛道方向开 / 几乎停住超过几秒就被放回赛道”的规则，在无赛道的平地试验里不该起作用（漂移一圈就会触发），所以每步清零。
    phys().stuckTimer = 0;
  };

  /** 放在 s 处（直道上 s = z），直线预跑到目标速度；返回跑过的路程。 */
  const preRoll = (z: number, x: number, speed: number): number => {
    physics.resetCar(0, track.wrapS(z));
    if (x !== 0) internals.placeAt(phys(), track.wrapS(z), x, false);
    car.engine.gear = 1;
    for (let k = 0; k < 4; k++) car.wheels[k].temp = 80;
    const z0 = car.position.z;
    for (let k = 0; k < 120 * 40; k++) {
      advance({ steer: 0, throttle: Math.min(1, Math.max(0, 0.4 + (speed - car.speed) * 0.5)), brake: 0 });
      if (car.speed >= speed) break;
    }
    // 把速度收稳一点：再跑 0.5 s 的定速
    for (let k = 0; k < 60; k++) advance({ steer: 0, throttle: Math.min(1, Math.max(0, 0.3 + (speed - car.speed) * 0.8)), brake: 0 });
    return car.position.z - z0;
  };

  const reset = (start: { pos: [number, number, number]; yaw: number; speed: number }): void => {
    // 试验场的直道朝 +z，所以只支持 yaw=0 的起点（别的方向要换场地）。
    const d = preRoll(start.pos[2], start.pos[0], start.speed);
    preRoll(start.pos[2] - d, start.pos[0], start.speed);
    t = 0;
  };

  const step = (input: LabInput, _dt: number): void => {
    advance(input);
    t += PHYSICS_DT;
  };

  const snap = (): CarSnap => {
    const p = phys();
    const q = car.quaternion;
    const up = _v.set(0, 1, 0).applyQuaternion(q);
    const av = car.angularVelocity;
    // 车头系速度（与 roadtests.sideslip 相同的定义）
    _q.copy(q).invert();
    const lv = new THREE.Vector3().copy(car.velocity).applyQuaternion(_q);
    const wheels: WheelSnap[] = [];
    for (let i = 0; i < 4; i++) {
      const w = car.wheels[i];
      wheels.push({
        pos: [w.worldPos.x, w.worldPos.y, w.worldPos.z],
        load: w.load,
        fx: p.tyreFx[i],
        fy: p.tyreFy[i],
        slip: w.slip,
        contact: w.contact,
        locked: w.locked,
      });
    }
    return {
      t,
      pos: [car.position.x, car.position.y, car.position.z],
      quat: [q.x, q.y, q.z, q.w],
      vel: [car.velocity.x, car.velocity.y, car.velocity.z],
      speed: car.speed,
      yawRate: av.x * up.x + av.y * up.y + av.z * up.z,
      sideslip: Math.atan2(lv.x, Math.max(Math.abs(lv.z), 0.5)),
      latG: car.localAccel.x / GRAVITY,
      lonG: car.localAccel.z / GRAVITY,
      wheels,
    };
  };

  return { name: opts.name ?? `本引擎（${spec.name}，纯轮胎物理）`, reset, step, snap, dispose: () => physics.dispose() };
};
