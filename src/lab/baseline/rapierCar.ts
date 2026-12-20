/**
 * 对照组：Rapier 射线车（DynamicRayCastVehicleController）。
 *
 * 它代表“网页游戏里常见的做法”：一个刚体当车身，四条射线当车轮，每个轮子只有一个摩擦系数 frictionSlip，
 * 驱动力和刹车力直接加在车轮上，没有轮胎曲线、没有滑移率、没有车轮转动惯量。
 *
 * 公平性：车的数据全部从本引擎同一台车（默认“疾风 20T”）的 CarSpec / buildTune 里取，
 * 质量、重心、转动惯量、轴距、轮距、轮半径、悬挂刚度和阻尼、行程、峰值扭矩曲线、齿比、刹车力、风阻、转向角和转向速度都对齐。
 * 对齐了什么、没法对齐什么，详见 docs/报告10-基线.md。
 *
 * 只在无画面脚本里用，不改游戏代码。Rapier 初始化是异步的，所以用 createRapierCar() 拿到 LabRunner。
 */
import RAPIER from '@dimforge/rapier3d-compat';
import { CAR_SPEC_BY_ID, curveTorque, type CarSpec } from '../../core/cars';
import { GRAVITY } from '../../core/constants';
import { buildTune, type CarTune } from '../../physics/tuning';
import type { CarSnap, LabInput, LabRunner, WheelSnap } from '../types';

/**
 * 摩擦系数 frictionSlip 的取法：让本车在“同速度、同转向扫描”下的稳态最大侧向 g 和引擎车一致（见 compare.ts 的 calibrate 模式）。
 * 这是校准出来的数，不是 spec 里的 mu；因为射线车的“摩擦”是一个对载荷和滑动都不敏感的上限，不能直接套 μ=1.32。
 * 重新校准：node .tmp/e6/compare.js calibrate
 */
export const DEFAULT_FRICTION_SLIP = 1.094;

export interface RapierCarOptions {
  /** CarSpec 的 id，默认 'jifeng'（疾风 20T，和 E6 的引擎车是同一台）。 */
  carId?: string;
  /** 每个轮子的 frictionSlip。 */
  frictionSlip?: number;
  /**
   * 社区教程里常见的“漂移技巧”：拉手刹以及随后甩尾期间，后轮 frictionSlip 乘这个系数（<1）；
   * 车身侧偏角回到 3° 以内才恢复。1 = 不做任何处理（原样，对照组的默认）。
   */
  driftTrick?: number;
  /** 每个 1/120 s 外步里 Rapier 的子步数，默认 2（和引擎 SUBSTEPS=2 一致，内部 240 Hz）。 */
  substeps?: number;
  name?: string;
}

let rapierReady: Promise<void> | null = null;
const initRapier = (): Promise<void> => (rapierReady ??= RAPIER.init());

const STEER_RATE = 2.6; // 与 tuning.STEER.rate 相同（rad/s）
const STEER_LOCK = 0.44; // 与 tuning.STEER.lockFixed 相同：满舵的车轮角
const ACKERMANN = 0.3;
const STATIC_SUSP = 0.15; // 静止时悬挂长度（只影响几何，不影响受力）

export const createRapierCar = async (opts: RapierCarOptions = {}): Promise<LabRunner> => {
  await initRapier();
  const spec: CarSpec = CAR_SPEC_BY_ID[opts.carId ?? 'jifeng'];
  const T: CarTune = buildTune(spec);
  const mu0 = opts.frictionSlip ?? DEFAULT_FRICTION_SLIP;
  const trick = opts.driftTrick ?? 1;
  const substeps = Math.max(1, opts.substeps ?? 2);
  const mass = spec.mass + spec.fuel;
  const R = T.R;

  const world = new RAPIER.World({ x: 0, y: -GRAVITY, z: 0 });
  // 地面：大平面。
  world.createCollider(RAPIER.ColliderDesc.cuboid(2000, 0.5, 2000).setTranslation(0, -0.5, 0).setFriction(1));

  const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setCanSleep(false));
  // 车身碰撞盒：只给射线车一个“车身”，质量和转动惯量直接给定，和引擎的盒子惯量公式一致。
  const { w, h, l } = T.box;
  const k = (mass / 12) * T.inertiaScale;
  const boxCenterY = T.rideHeight + h / 2;
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(w / 2, h / 2, l / 2)
      .setTranslation(0, boxCenterY, 0)
      .setMassProperties(
        mass,
        { x: 0, y: T.comHeight - boxCenterY, z: T.comZ },
        { x: k * (h * h + l * l), y: k * (w * w + l * l), z: k * (w * w + h * h) },
        { x: 0, y: 0, z: 0, w: 1 },
      )
      .setFriction(0),
    body,
  );

  const ctrl = world.createVehicleController(body);
  ctrl.indexUpAxis = 1;
  ctrl.setIndexForwardAxis = 2;

  // 悬挂：把引擎的“弹簧力 = k·t + 预载”换成射线车的“弹簧力 = 刚度×(自然长度 − 当前长度)”（没有预载）。
  // 静止压缩量 = 静载/刚度，自然长度 = 静止长度 + 静止压缩量。Rapier（与 Bullet 一样）把弹簧力再乘车身质量，所以参数 = 刚度/车身质量。
  const wheelIsFront = [true, true, false, false];
  const staticLoad = (i: number): number => mass * GRAVITY * (wheelIsFront[i] ? spec.frontWeight : 1 - spec.frontWeight) * 0.5;
  for (let i = 0; i < 4; i++) {
    const front = wheelIsFront[i];
    const kSpring = front ? T.SUSP.springF : T.SUSP.springR;
    const cBump = front ? T.SUSP.bumpF : T.SUSP.bumpR;
    const cReb = front ? T.SUSP.reboundF : T.SUSP.reboundR;
    const cs = staticLoad(i) / kSpring;
    const wl = T.wl[i];
    ctrl.addWheel({ x: wl[0], y: R + STATIC_SUSP, z: wl[2] }, { x: 0, y: -1, z: 0 }, { x: -1, y: 0, z: 0 }, STATIC_SUSP + cs, R);
    ctrl.setWheelSuspensionStiffness(i, kSpring / mass);
    ctrl.setWheelSuspensionCompression(i, cBump / mass);
    ctrl.setWheelSuspensionRelaxation(i, cReb / mass);
    ctrl.setWheelMaxSuspensionTravel(i, cs + (T.SUSP.maxTravel ?? 0.16));
    ctrl.setWheelMaxSuspensionForce(i, 1e9);
    ctrl.setWheelFrictionSlip(i, mu0);
    ctrl.setWheelSideFrictionStiffness(i, 1);
  }

  /* ─────────────── 状态 ─────────────── */
  let t = 0;
  let steer = 0; // 当前（限速后的）转向角
  let gear = 1;
  let shiftTimer = 0;
  const lastForce = [0, 0, 0, 0];
  const lastSide = [0, 0, 0, 0];
  const lastBrake = [0, 0, 0, 0];
  const prevVel = { x: 0, y: 0, z: 0 };
  const accel = { x: 0, y: 0, z: 0 }; // 车身系（平滑后）
  let rearK = 1; // 后轮摩擦系数当前的乘数
  let drifting = false; // 漂移技巧的锁存状态
  let driftTime = 0;

  const quatOf = (): { x: number; y: number; z: number; w: number } => body.rotation();
  /** 世界向量转车身系（用共轭四元数）。 */
  const toLocal = (v: { x: number; y: number; z: number }): { x: number; y: number; z: number } => {
    const q = quatOf();
    const qx = -q.x;
    const qy = -q.y;
    const qz = -q.z;
    const qw = q.w;
    const tx = 2 * (qy * v.z - qz * v.y);
    const ty = 2 * (qz * v.x - qx * v.z);
    const tz = 2 * (qx * v.y - qy * v.x);
    return { x: v.x + qw * tx + (qy * tz - qz * ty), y: v.y + qw * ty + (qz * tx - qx * tz), z: v.z + qw * tz + (qx * ty - qy * tx) };
  };
  const toWorld = (v: { x: number; y: number; z: number }): { x: number; y: number; z: number } => {
    const q = quatOf();
    const tx = 2 * (q.y * v.z - q.z * v.y);
    const ty = 2 * (q.z * v.x - q.x * v.z);
    const tz = 2 * (q.x * v.y - q.y * v.x);
    return { x: v.x + q.w * tx + (q.y * tz - q.z * ty), y: v.y + q.w * ty + (q.z * tx - q.x * tz), z: v.z + q.w * tz + (q.x * ty - q.y * tx) };
  };

  const reset = (start: { pos: [number, number, number]; yaw: number; speed: number }): void => {
    const [px, py, pz] = start.pos;
    body.setTranslation({ x: px, y: py, z: pz }, true);
    body.setRotation({ x: 0, y: Math.sin(start.yaw / 2), z: 0, w: Math.cos(start.yaw / 2) }, true);
    body.setLinvel({ x: Math.sin(start.yaw) * start.speed, y: 0, z: Math.cos(start.yaw) * start.speed }, true);
    body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    body.resetForces(true);
    body.resetTorques(true);
    t = 0;
    steer = 0;
    shiftTimer = 0;
    rearK = 1;
    drifting = false;
    // 挡位：按起始速度选一个转速落在升挡点以下的最低挡（和引擎的自动挡起点一致即可）。
    gear = 1;
    const vFwd = Math.max(0, start.speed);
    for (let g = 1; g < T.gears; g++) {
      if ((vFwd / R) * T.ratios[g - 1] * (30 / Math.PI) > T.upRpm[g]) gear = g + 1;
    }
    for (let i = 0; i < 4; i++) {
      ctrl.setWheelEngineForce(i, 0);
      ctrl.setWheelBrake(i, 0);
      ctrl.setWheelSteering(i, 0);
      ctrl.setWheelFrictionSlip(i, mu0);
      lastForce[i] = 0;
      lastSide[i] = 0;
      lastBrake[i] = 0;
    }
    // 先空转几步让悬挂落到静止位置（不推进计时），然后记下速度作为加速度的起点。
    world.timestep = 1 / 240;
    for (let n = 0; n < 60; n++) {
      body.setLinvel({ x: Math.sin(start.yaw) * start.speed, y: body.linvel().y, z: Math.cos(start.yaw) * start.speed }, true);
      ctrl.updateVehicle(1 / 240);
      world.step();
    }
    const v = body.linvel();
    prevVel.x = v.x;
    prevVel.y = v.y;
    prevVel.z = v.z;
    accel.x = accel.y = accel.z = 0;
  };

  const step = (input: LabInput, dt: number): void => {
    const hs = dt / substeps;
    world.timestep = hs;
    const hb = (input.handbrake ?? 0) > 0.5;
    const thr = hb ? 0 : Math.min(1, Math.max(0, input.throttle));
    const brk = Math.min(1, Math.max(0, input.brake));
    const target = Math.min(1, Math.max(-1, input.steer)) * STEER_LOCK;
    for (let s = 0; s < substeps; s++) {
      /* 转向：和引擎一样限速 2.6 rad/s、满舵 0.44 rad、阿克曼 0.3 */
      const maxD = STEER_RATE * hs;
      steer += Math.min(maxD, Math.max(-maxD, target - steer));
      let aL = steer;
      let aR = steer;
      if (Math.abs(steer) > 1e-4) {
        const Rt = T.wheelbase / Math.tan(Math.abs(steer));
        const tw = T.frontTrackHalf * 2;
        const inner = Math.atan(T.wheelbase / Math.max(0.5, Rt - tw / 2));
        const outer = Math.atan(T.wheelbase / (Rt + tw / 2));
        const ai = Math.abs(steer) + (inner - Math.abs(steer)) * ACKERMANN;
        const ao = Math.abs(steer) + (outer - Math.abs(steer)) * ACKERMANN;
        if (steer > 0) {
          aL = ai;
          aR = ao;
        } else {
          aL = -ao;
          aR = -ai;
        }
      }
      ctrl.setWheelSteering(0, aL * STEER_SIGN);
      ctrl.setWheelSteering(1, aR * STEER_SIGN);

      /* 发动机 → 车轮驱动力：用车速反推转速（没有离合和车轮滑转，这是射线车做不到的），转速取曲线扭矩 */
      const vel = body.linvel();
      const fwd = toWorld({ x: 0, y: 0, z: 1 });
      const vFwd = vel.x * fwd.x + vel.y * fwd.y + vel.z * fwd.z;
      if (trick < 1) {
        const lvv = toLocal(vel);
        const beta = Math.atan2(lvv.x, Math.max(Math.abs(lvv.z), 0.5));
        if (hb) {
          drifting = true;
          driftTime = 0;
        } else if (drifting) {
          driftTime += hs;
          if (driftTime > 0.3 && Math.abs(beta) < 0.05) drifting = false;
        }
        rearK = hb || drifting ? trick : 1;
      }
      const ratio = T.ratios[gear - 1];
      let rpm = (Math.abs(vFwd) / R) * ratio * (30 / Math.PI);
      if (shiftTimer > 0) shiftTimer -= hs;
      else if (gear < T.gears && rpm > T.upRpm[gear]) {
        gear++;
        shiftTimer = spec.gearbox.shiftTime;
      } else if (gear > 1 && rpm < (gear === 2 ? T.crawlDown2 : T.downRpm[gear])) {
        gear--;
        shiftTimer = spec.gearbox.shiftTime;
      }
      const ratioNow = T.ratios[gear - 1];
      rpm = (Math.abs(vFwd) / R) * ratioNow * (30 / Math.PI);
      const rpmEff = Math.min(spec.engine.limiter, Math.max(rpm, thr > 0 ? T.ENGINE.launchRpm : spec.engine.idle));
      let crank = 0;
      if (shiftTimer <= 0) {
        const full = rpm >= spec.engine.limiter ? 0 : curveTorque(spec, rpmEff);
        const drag = vFwd > 1 ? spec.engine.brakeBase + spec.engine.brakePerRpm * rpmEff : 0;
        crank = thr * full - (1 - thr) * drag;
      }
      const thrust = (crank * ratioNow * T.ENGINE.drivelineEff) / R; // 车轮总驱动力 N
      for (let i = 0; i < 4; i++) {
        const front = wheelIsFront[i];
        // 刹车：和引擎同一台车的每轮最大刹车力矩 / 轮半径；手刹 = 后轮再加 刹车力矩×2.2（引擎手刹同值）
        let bf = (brk * (front ? T.BRAKES.torqueF : T.BRAKES.torqueR)) / R;
        if (hb && !front) bf += T.BRAKES.handbrake / R;
        // Bullet/Rapier 的一个坑：车轮的驱动力不为 0 时刹车被忽略，所以踩刹车/拉手刹的轮子必须把驱动力（含发动机制动）清零。
        const f = bf > 0 ? 0 : (thrust * (front ? T.frontDrive : T.rearDrive)) / 2;
        ctrl.setWheelEngineForce(i, f);
        ctrl.setWheelBrake(i, bf * hs /* Rapier 的刹车参数是“最大冲量”，力 × 步长；实测整车减速度 = 指令力之和 / 质量，吻合 */);
        lastBrake[i] = bf;
        ctrl.setWheelFrictionSlip(i, front ? mu0 : mu0 * rearK);
      }

      /* 风阻、下压力、滚动阻力：加在重心上 */
      const sp = Math.hypot(vel.x, vel.z);
      body.resetForces(true);
      if (sp > 0.05) {
        const kd = spec.aero.cd * sp + 0.012 * mass * GRAVITY / sp; // N/(m/s)·… 阻力 = cd·v² + 滚动阻力
        body.addForce({ x: -vel.x * kd, y: 0, z: -vel.z * kd }, true);
      }
      body.addForce({ x: 0, y: -spec.aero.cl * sp * sp, z: 0 }, true);

      ctrl.updateVehicle(hs);
      for (let i = 0; i < 4; i++) lastSide[i] = (ctrl.wheelSideImpulse(i) ?? 0) / hs;
      for (let i = 0; i < 4; i++) lastForce[i] = (ctrl.wheelForwardImpulse(i) ?? 0) / hs;
      world.step();
    }
    t += dt;
    // 加速度：和引擎一样用速度差分，再以 0.35 平滑
    const v = body.linvel();
    const a = toLocal({ x: (v.x - prevVel.x) / dt, y: (v.y - prevVel.y) / dt, z: (v.z - prevVel.z) / dt });
    prevVel.x = v.x;
    prevVel.y = v.y;
    prevVel.z = v.z;
    accel.x += (a.x - accel.x) * 0.35;
    accel.y += (a.y - accel.y) * 0.35;
    accel.z += (a.z - accel.z) * 0.35;
  };

  const snap = (): CarSnap => {
    const p = body.translation();
    const q = quatOf();
    const v = body.linvel();
    const av = body.angvel();
    const up = toWorld({ x: 0, y: 1, z: 0 });
    const lv = toLocal(v);
    const wheels: WheelSnap[] = [];
    for (let i = 0; i < 4; i++) {
      const wl = T.wl[i];
      const len = ctrl.wheelSuspensionLength(i) ?? STATIC_SUSP;
      const wp = toWorld({ x: wl[0], y: R + STATIC_SUSP - len, z: wl[2] });
      const load = ctrl.wheelSuspensionForce(i) ?? 0;
      const contact = ctrl.wheelIsInContact(i);
      const fx = lastForce[i];
      const fy = lastSide[i];
      // Rapier 的摩擦只限制侧向（纵向力不受摩擦限制，也没有摩擦圆），所以“滑移”只能取侧向用量。
      const used = Math.abs(fy) / (mu0 * (wheelIsFront[i] ? 1 : rearK) * Math.max(load, 1));
      wheels.push({
        pos: [p.x + wp.x, p.y + wp.y, p.z + wp.z],
        load: contact ? load : 0,
        fx: contact ? fx * FX_SIGN : 0,
        fy: contact ? fy * FY_SIGN : 0,
        slip: contact ? used : 0,
        contact,
        // 射线车没有车轮转速，车轮永远不会抱死。
        locked: false,
      });
    }
    return {
      t,
      pos: [p.x, p.y, p.z],
      quat: [q.x, q.y, q.z, q.w],
      vel: [v.x, v.y, v.z],
      speed: lv.z,
      yawRate: av.x * up.x + av.y * up.y + av.z * up.z,
      sideslip: Math.atan2(lv.x, Math.max(Math.abs(lv.z), 0.5)),
      latG: accel.x / GRAVITY,
      lonG: accel.z / GRAVITY,
      wheels,
    };
  };

  const dispose = (): void => {
    world.removeVehicleController(ctrl);
    world.free();
  };

  return { name: opts.name ?? 'Rapier 射线车', reset, step, snap, dispose };
};

/** 以下三个符号由标定确定：Rapier 车轮转向正方向、侧向冲量正方向、纵向冲量正方向与本实验台约定（向左为正）的关系。 */
const STEER_SIGN = 1;
const FY_SIGN = -1;
const FX_SIGN = 1;
