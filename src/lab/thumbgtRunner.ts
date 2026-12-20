/**
 * 实验台适配器：把本引擎（VehiclePhysics + 真实轮胎物理）包成 LabRunner。
 * 不改任何现有游戏/物理代码，只从外部驱动：和 src/physics/roadtests.ts 一样的放车方式，
 * 场地是 roadtests 的“试验场”（380 m 宽的平地，两条 2.4 km 直道加半圆）。
 *
 * 坐标：试验场的直道沿 +Z，x=0 是中线，x>0 在左边（和引擎约定一致，左为正）。
 * 路面类型靠 TrackDefinition.looseZones 整段铺满：沥青 asphalt、砂石 dirt、雪 snow、冰 ice
 * （摩擦系数见 core/constants.ts 的 SURFACE_FRICTION）。
 *
 * “改参数”回调：实验靠它只改一个变量。回调在建好车之后调用一次，可以直接改
 *   tune —— 车辆调校（PhysCar.tune，每个 runner 自己一份，不会串到别的车）
 *   assists —— 辅助开关（ABS、牵引力控制等）
 * 默认的辅助是 PEDALS（真实轮胎物理，无拇指手感模型）：ABS 开、牵引力控制关、自动挡、没有转向辅助。
 *
 * 拿不到的量：
 *   - 每轮受力 fx/fy：来自 PhysCar.tyreFx/tyreFy（最后一个子步，轮胎坐标：fx 纵向驱动为正，fy 侧向左为正），
 *     这是引擎内部字段，用类型转换读取，不改引擎。
 *   - 差速器、辅助强度等旋钮：等“旋钮”分支合并后由实验定义里的回调接上，这里不假设它们存在。
 */
import * as THREE from 'three';
import { PHYSICS_DT, GRAVITY } from '../core/constants';
import { CAR_SPECS, specOf } from '../core/cars';
import { buildControlPoints } from '../core/circuits';
import { events } from '../core/events';
import { DRIVERS, DRIVER_BY_ID, TEAMS, TEAM_BY_ID } from '../core/teams';
import { TrackSpline } from '../core/track/TrackSpline';
import type { Assists, CarEntryConfig, CarState, DriverInput, LooseSurface, RaceState, SessionConfig, TrackDefinition, World } from '../core/types';
import { createDefaultInput, createEnvironment } from '../core/world';
import { VehiclePhysics } from '../physics/VehiclePhysics';
import { updateAxes } from '../physics/CarSim';
import type { PhysCar } from '../physics/PhysCar';
import type { CarTune, DiffType } from '../physics/tuning';
import type { CarSnap, LabInput, LabRunner, WheelSnap } from './types';

void events;
void CAR_SPECS;

/** split = 左半幅是冰、右半幅是沥青（车放在中线上，左侧两个轮在冰上），给差速器实验用。 */
export type LabSurface = 'asphalt' | 'gravel' | 'snow' | 'ice' | 'split';
/** 额外读数（不在公共接口里；基线车可以不提供，实验台读不到就不画对应指示）。 */
export interface RunnerExtras { gear: number; rpm: number; absFactor: number[]; tcFactor: number; wheelSlipRatio: number[]; wheelSlipAngle: number[]; /** 每轮转向角 rad，+ 为向左，只有前轮非零 */ wheelSteer: number[] }
export type TuneFn = (tune: CarTune, assists: Assists) => void;

export interface ThumbGtRunnerOptions {
  /** 车型 id（core/cars.ts），默认 'jifeng'（疾风 20T，后驱，实验用）。 */
  car?: string;
  surface?: LabSurface;
  /** 在默认辅助（PEDALS）上覆盖的开关。 */
  assists?: Partial<Assists>;
  /** 差速器类型 [前轴, 后轴]（旋钮：physics.setDiffType），默认不动（粘性限滑）。 */
  diff?: [DiffType, DiffType];
  /** 改参数回调（见文件头）。 */
  tune?: TuneFn;
  /** 显示名，默认“拇指 GT 引擎”。 */
  name?: string;
}

/** 实验默认辅助：真实轮胎物理。和 roadtests 的 PEDALS 一致，但转向辅助关闭，保证输入逐帧原样进入车辆。 */
export const LAB_ASSISTS: Assists = { tractionControl: 'off', abs: true, autoGears: true, steeringAssist: false, brakingAssist: false, racingLine: 'off' };

type RawPoint = [number, number, number, { width?: number; barrierL?: number; barrierR?: number }];
const padPoints = (): RawPoint[] => {
  const o = { barrierL: 230, barrierR: 230 };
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

const LOOSE_OF: Record<LabSurface, LooseSurface | null> = { asphalt: null, gravel: 'dirt', snow: 'snow', ice: 'ice', split: 'ice' };

const padDef = (surface: LabSurface): TrackDefinition => {
  const loose = LOOSE_OF[surface];
  return {
    id: `lab-pad-${surface}`,
    name: '实验场',
    grandPrixName: '实验',
    country: 'XX',
    location: '实验室',
    defaultWidth: 380,
    controlPoints: buildControlPoints(padPoints()),
    sectorEndCps: [8, 16],
    pitLane: { entryCp: 22, exitCp: 1, side: 1 },
    drsZones: [],
    corners: [{ cp: 8 }, { cp: 19 }],
    poleSide: 1,
    defaultLaps: 3,
    referenceLapTime: 100,
    environment: { theme: 'permanent', timeOfDay: 14, weather: 'dry', vibe: 'lab' },
    description: 'lab',
    flat: true,
    noPit: true,
    // 整条第一段直道（0..2400 m）铺同一种路面，两侧各 190 m 宽
    looseZones: loose ? [{ cp: 0, at: 0, len: 2400, side: surface === 'split' ? 1 : 0, surface: loose }] : undefined,
  };
};

const trackCache = new Map<string, TrackSpline>();
const RADS_TO_RPM = 30 / Math.PI;

type Internals = { cars: PhysCar[]; placeAt: (car: PhysCar, s: number, lateral: number, resetLap: boolean) => void };

export class ThumbGtRunner implements LabRunner {
  readonly name: string;
  private readonly world: World;
  private readonly physics: VehiclePhysics;
  private readonly state: CarState;
  private readonly input: DriverInput = createDefaultInput();
  private readonly phys: PhysCar;
  private readonly track: TrackSpline;
  private time = 0;
  private readonly _q = new THREE.Quaternion();
  private readonly _up = new THREE.Vector3(0, 1, 0);

  constructor(opts: ThumbGtRunnerOptions = {}) {
    this.name = opts.name ?? '拇指 GT 引擎';
    const surface = opts.surface ?? 'asphalt';
    const def = padDef(surface);
    let track = trackCache.get(def.id);
    if (!track) {
      track = new TrackSpline(def);
      trackCache.set(def.id, track);
    }
    this.track = track;
    const assists: Assists = { ...LAB_ASSISTS, ...(opts.assists ?? {}) };
    const specId = opts.car ?? 'jifeng';
    const config: SessionConfig = { mode: 'quick-race', sessionType: 'practice', circuitId: def.id, laps: 10, playerDriverId: DRIVERS[0].id, aiDifficulty: 0.8, aiCount: 0, weather: 'dry', timeOfDay: -1, assists, startingCompound: 'medium', gridOrder: 'performance', randomEvents: false };
    const team = TEAMS.find((t) => t.carId === specId) ?? TEAMS[0];
    const driver = DRIVERS.find((x) => x.teamId === team.id) ?? DRIVERS[0];
    const entries: CarEntryConfig[] = [{ carId: 0, driverId: driver.id, teamId: team.id, isPlayer: true, compound: 'medium', gridPosition: 1 }];
    this.physics = new VehiclePhysics();
    const cars = this.physics.createSession({ trackDef: def, track, teams: TEAMS, drivers: DRIVERS, teamById: TEAM_BY_ID, driverById: DRIVER_BY_ID, config }, entries);
    this.state = cars[0];
    this.physics.setAssists(0, assists);
    const race: RaceState = { sessionType: 'practice', phase: 'racing', time: 0, lightsOn: 0, totalLaps: 10, leaderLap: 0, entries: [], entryByCar: [], splitCount: 1, results: null };
    this.world = { mode: 'live', config, trackDef: def, track, cars, race, env: createEnvironment(14), playerCarId: 0, time: 0, realTime: 0, paused: false, racingLine: null, teams: TEAMS, drivers: DRIVERS, teamById: TEAM_BY_ID, driverById: DRIVER_BY_ID };
    this.phys = (this.physics as unknown as Internals).cars[0];
    // 改参数回调：tune 是这辆车自己的一份（每个 runner 一个 VehiclePhysics，调校表不共用），assists 是它正在用的那份
    if (opts.diff) this.physics.setDiffType(0, opts.diff[0], opts.diff[1]);
    if (opts.tune) opts.tune(this.phys.tune, this.phys.assists);
    void specOf;
  }

  /** 车辆信息，给实验页显示（质量 kg、驱动形式）。 */
  info(): { mass: number; layout: string; name: string } {
    const spec = specOf(this.state.specId);
    return { mass: this.phys.mass, layout: spec.layout, name: spec.name };
  }

  reset(start: { pos: [number, number, number]; yaw: number; speed: number }): void {
    const ph = this.physics as unknown as Internals;
    const [x, , z] = start.pos;
    // 试验场第一段直道沿 +Z，弧长 s≈z，横向偏移（左为正）=x
    ph.placeAt(this.phys, this.track.wrapS(z), x, true);
    const c = this.phys;
    const st = this.state;
    st.quaternion.setFromAxisAngle(this._up, start.yaw);
    updateAxes(c);
    c.com.copy(st.position).addScaledVector(c.up, c.tune.comHeight).addScaledVector(c.fwd, c.tune.comZ);
    const v = Math.max(0, start.speed);
    st.velocity.copy(c.fwd).multiplyScalar(v);
    st.speed = v;
    st.speedAbs = v;
    c.prevVel.copy(st.velocity);
    c.wheelOmega.fill(v / c.tune.R);
    for (const w of st.wheels) w.spinRate = v / c.tune.R;
    // 挡位：转速落在 40% 以上的最高挡
    const T = c.tune;
    let g = 1;
    for (let k = T.ratios.length; k >= 1; k--) {
      if ((v / T.R) * T.ratios[k - 1] * RADS_TO_RPM >= T.ENGINE.limiter * 0.4) {
        g = k;
        break;
      }
    }
    st.engine.gear = g;
    c.targetGear = g;
    st.engine.rpm = v > 0.5 ? Math.max(T.ENGINE.idle, (v / T.R) * T.ratios[g - 1] * RADS_TO_RPM) : T.ENGINE.idle;
    for (let k = 0; k < 4; k++) st.wheels[k].temp = 80;
    this.time = 0;
    this.input.steer = 0;
    this.input.throttle = 0;
    this.input.brake = 0;
    this.input.handbrake = false;
  }

  step(input: LabInput, dt: number): void {
    const inp = this.input;
    inp.steer = input.steer;
    inp.throttle = input.throttle;
    inp.brake = input.brake;
    inp.handbrake = (input.handbrake ?? 0) > 0.5;
    inp.gearUp = false;
    inp.gearDown = false;
    inp.reset = false;
    this.physics.setInput(0, inp);
    // 固定步长：dt 必须是 PHYSICS_DT 的整数倍（实验台只用 1/120）
    const n = Math.max(1, Math.round(dt / PHYSICS_DT));
    for (let i = 0; i < n; i++) {
      this.physics.step(this.world, PHYSICS_DT);
      // 平地试验不该触发“逆行/停住就被放回赛道”的规则（漂一圈就会触发），每步清零（与 baseline/engineRunner 相同）
      this.phys.stuckTimer = 0;
      this.world.time += PHYSICS_DT;
      this.time += PHYSICS_DT;
    }
  }

  snap(): CarSnap {
    const st = this.state;
    const c = this.phys;
    const yaw = Math.atan2(c.fwd.x, c.fwd.z);
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const vl = st.velocity.x * fz - st.velocity.z * fx;
    const vf = st.velocity.x * fx + st.velocity.z * fz;
    const wheels: WheelSnap[] = [];
    for (let i = 0; i < 4; i++) {
      const w = st.wheels[i];
      wheels.push({
        pos: [w.worldPos.x, w.worldPos.y, w.worldPos.z],
        load: w.load,
        fx: c.tyreFx[i],
        fy: c.tyreFy[i],
        slip: w.slip,
        contact: w.contact,
        locked: w.locked,
      });
    }
    return {
      t: this.time,
      pos: [st.position.x, st.position.y, st.position.z],
      quat: [st.quaternion.x, st.quaternion.y, st.quaternion.z, st.quaternion.w],
      vel: [st.velocity.x, st.velocity.y, st.velocity.z],
      speed: st.speedAbs,
      yawRate: st.angularVelocity.y,
      sideslip: Math.atan2(vl, Math.max(Math.abs(vf), 0.5)),
      latG: st.localAccel.x / GRAVITY,
      lonG: st.localAccel.z / GRAVITY,
      wheels,
    };
  }

  /** 额外读数（不在公共接口里）：挡位、转速、ABS/牵引力控制当前系数，供实验页显示。 */
  extras(): RunnerExtras {
    const st = this.state;
    return {
      gear: st.engine.gear,
      rpm: st.engine.rpm,
      absFactor: [this.phys.absFactor[0], this.phys.absFactor[1], this.phys.absFactor[2], this.phys.absFactor[3]],
      tcFactor: this.phys.tcFactor,
      wheelSlipRatio: st.wheels.map((w) => w.slipRatio),
      wheelSlipAngle: st.wheels.map((w) => w.slipAngle),
      wheelSteer: st.wheels.map((w) => w.steerAngle),
    };
  }

  dispose(): void {
    this.physics.dispose();
  }
}
