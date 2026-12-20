/**
 * 车辆引擎对外入口（薄门面）：只做重新导出和薄包装，不搬动现有文件，不改变任何计算。
 *
 *   const w = createWorld({ cars: ['jifeng'], assists: PEDALS });
 *   placeCar(w, 0, -250); holdCar(w, 0, false);
 *   setInput(w, 0, { throttle: 1 });
 *   for (let i = 0; i < 600; i++) stepWorld(w);
 *   readCar(w, 0, out);   // out 可以重复使用，读取不分配内存
 *
 * 参数（默认值都等于游戏现在的行为）：
 *   setAssist           辅助强度 0..1（手感模型接管程度的上限；0 = 纯轮胎物理）
 *   setAngularDamping   角速度阻尼 1/s（默认 0.25，非物理，0 = 关）
 *   setDiffType         差速器类型 'viscous' | 'open' | 'locked'，前后轴可分别设
 */
import { PHYSICS_DT } from '../core/constants';
import { CAR_SPECS } from '../core/cars';
import { CONTROL_PRESETS } from '../core/controls';
import { DRIVERS, DRIVER_BY_ID, TEAMS, TEAM_BY_ID } from '../core/teams';
import { TrackSpline } from '../core/track/TrackSpline';
import type { Assists, CarEntryConfig, CarState, DriverInput, RaceState, SessionConfig, TrackDefinition, World } from '../core/types';
import { createDefaultInput, createEnvironment } from '../core/world';
import { VehiclePhysics } from '../physics/VehiclePhysics';
import type { DiffType } from '../physics/tuning';
import { PAD_TRACK } from './pad';

export type { Assists, CarState, DriverInput, TrackDefinition, DiffType };
export { CAR_SPECS, PAD_TRACK, PHYSICS_DT };

/** 纯踏板：没有手感模型，纵向和侧向力全由轮胎模型给（路测里“硬核”的那条路径）。 */
export const PEDALS: Assists = { tractionControl: 'off', abs: true, autoGears: true, steeringAssist: false, brakingAssist: false, racingLine: 'off' };
/** 拇指模式：游戏出厂的手感模型（arcade）。用 setAssist 调它的接管程度。 */
export const THUMB: Assists = CONTROL_PRESETS.thumb;

export interface EngineWorld {
  readonly world: World;
  readonly physics: VehiclePhysics;
  readonly cars: CarState[];
  readonly inputs: DriverInput[];
}

export interface CreateWorldOptions {
  /** 每辆车的车型 id（CAR_SPECS 里的 id，如 'jifeng'）；同一个 id 可重复。默认一辆 jifeng。 */
  cars?: string[];
  /** 场地，默认内置试验场 PAD_TRACK。 */
  track?: TrackDefinition;
  /** 所有车的辅助设置，默认 PEDALS。 */
  assists?: Assists;
}

const trackCache = new Map<string, TrackSpline>();

/** 创建世界和车。车按 cars 顺序编号 0、1、2…… */
export function createWorld(opts: CreateWorldOptions = {}): EngineWorld {
  const def = opts.track ?? PAD_TRACK;
  const specIds = opts.cars ?? ['jifeng'];
  const assists = opts.assists ?? PEDALS;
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
  const race: RaceState = { sessionType: 'practice', phase: 'racing', time: 0, lightsOn: 0, totalLaps: 10, leaderLap: 0, entries: [], entryByCar: [], splitCount: 1, results: null };
  const world: World = { mode: 'live', config, trackDef: def, track, cars, race, env: createEnvironment(14), playerCarId: 0, time: 0, realTime: 0, paused: false, racingLine: null, teams: TEAMS, drivers: DRIVERS, teamById: TEAM_BY_ID, driverById: DRIVER_BY_ID };
  return { world, physics, cars, inputs: cars.map(() => createDefaultInput()) };
}

/** 把车放到赛道里程 s（米）处、沿赛道方向、居中，复位挡位。 */
export function placeCar(w: EngineWorld, carId: number, s: number): void {
  w.physics.resetCar(carId, w.world.track.wrapS(s));
}

/** 按住 / 放开车（按住时车不动，用来先把转速拉起来再起步）。 */
export function holdCar(w: EngineWorld, carId: number, held: boolean): void {
  w.physics.holdCar(carId, held);
}

/** 写入这一步的驾驶输入（只覆盖给出的字段；换挡键 gearUp/gearDown 是边沿，推进一步后自动清零）。 */
export function setInput(w: EngineWorld, carId: number, input: Partial<DriverInput>): void {
  Object.assign(w.inputs[carId], input);
}

/** 推进一步（默认 PHYSICS_DT = 1/120 s）。 */
export function stepWorld(w: EngineWorld, dt: number = PHYSICS_DT): void {
  for (let i = 0; i < w.cars.length; i++) w.physics.setInput(i, w.inputs[i]);
  w.physics.step(w.world, dt);
  for (const inp of w.inputs) {
    inp.gearUp = false;
    inp.gearDown = false;
    inp.reset = false;
  }
}

/** 一辆车的状态读数。四个数组按 [左前, 右前, 左后, 右后] 排。 */
export interface CarReadout {
  position: [number, number, number];
  /** 姿态四元数 [x, y, z, w]。 */
  quaternion: [number, number, number, number];
  /** 世界坐标速度（m/s）和车身前进方向的速度（m/s，倒车为负）。 */
  velocity: [number, number, number];
  speed: number;
  /** 车身坐标系加速度（m/s²）：x = 左、y = 上、z = 前。 */
  localAccel: [number, number, number];
  /** 角速度（世界坐标，rad/s）。 */
  angularVelocity: [number, number, number];
  /** 四轮垂直载荷（N）。 */
  load: [number, number, number, number];
  /** 四轮轮胎力（N，轮坐标系）：fx 纵向（+ = 驱动），fy 侧向（+ = 向左）。最近一个子步的值。 */
  fx: [number, number, number, number];
  fy: [number, number, number, number];
  /** 四轮纵向滑移率、侧偏角（rad）、综合滑移（≈1 为抓地极限，>1 在打滑）。 */
  slipRatio: [number, number, number, number];
  slipAngle: [number, number, number, number];
  slip: [number, number, number, number];
  /** 四轮是否抱死 / 空转。 */
  locked: [boolean, boolean, boolean, boolean];
  spinning: [boolean, boolean, boolean, boolean];
  /** 四轮转速（rad/s）。 */
  wheelSpin: [number, number, number, number];
}

export function createReadout(): CarReadout {
  return {
    position: [0, 0, 0], quaternion: [0, 0, 0, 1], velocity: [0, 0, 0], speed: 0, localAccel: [0, 0, 0], angularVelocity: [0, 0, 0],
    load: [0, 0, 0, 0], fx: [0, 0, 0, 0], fy: [0, 0, 0, 0], slipRatio: [0, 0, 0, 0], slipAngle: [0, 0, 0, 0], slip: [0, 0, 0, 0],
    locked: [false, false, false, false], spinning: [false, false, false, false], wheelSpin: [0, 0, 0, 0],
  };
}

/** 读取状态。传入 out 重复使用则零分配；不传则新建一个。 */
export function readCar(w: EngineWorld, carId: number, out: CarReadout = createReadout()): CarReadout {
  const st = w.cars[carId];
  const pc = w.physics.physCar(carId)!;
  const p = st.position;
  const q = st.quaternion;
  const v = st.velocity;
  const a = st.localAccel;
  const av = st.angularVelocity;
  out.position[0] = p.x; out.position[1] = p.y; out.position[2] = p.z;
  out.quaternion[0] = q.x; out.quaternion[1] = q.y; out.quaternion[2] = q.z; out.quaternion[3] = q.w;
  out.velocity[0] = v.x; out.velocity[1] = v.y; out.velocity[2] = v.z;
  out.speed = st.speed;
  out.localAccel[0] = a.x; out.localAccel[1] = a.y; out.localAccel[2] = a.z;
  out.angularVelocity[0] = av.x; out.angularVelocity[1] = av.y; out.angularVelocity[2] = av.z;
  for (let i = 0; i < 4; i++) {
    const wh = st.wheels[i];
    out.load[i] = wh.load;
    out.fx[i] = pc.tyreFx[i];
    out.fy[i] = pc.tyreFy[i];
    out.slipRatio[i] = wh.slipRatio;
    out.slipAngle[i] = wh.slipAngle;
    out.slip[i] = wh.slip;
    out.locked[i] = wh.locked;
    out.spinning[i] = wh.spinning;
    out.wheelSpin[i] = wh.spinRate;
  }
  return out;
}

/** 换整套辅助设置（ABS、牵引力控制、拇指手感等）。 */
export function setAssists(w: EngineWorld, carId: number, assists: Assists): void {
  w.physics.setAssists(carId, assists);
}

/** 辅助强度 0..1（默认 1）：手感模型接管程度的上限。0 = 侧向力全由轮胎给，手感模型的附加力全为 0。只对拇指（arcade）模式有意义。 */
export function setAssist(w: EngineWorld, carId: number, assist: number): void {
  w.physics.setAssists(carId, { assist: Math.min(1, Math.max(0, assist)) } as Assists);
}

/** 角速度阻尼（1/s，默认 0.25）。非物理阻尼，0 = 关。 */
export function setAngularDamping(w: EngineWorld, carId: number, value: number): void {
  w.physics.setAngularDamping(carId, value);
}

/** 差速器类型：front 前轴、rear 后轴（省略 = 同前轴）。默认都是 'viscous'（粘性限滑）。 */
export function setDiffType(w: EngineWorld, carId: number, front: DiffType, rear: DiffType = front): void {
  w.physics.setDiffType(carId, front, rear);
}
