/**
 * 手感模型（Assists.arcade）。轨迹由它决定，但它的力通过四个轮胎接地点落到车上。
 *
 * 每一步（feelPrepare，prepareCar 里调用一次）：
 *   输入  拇指位置 steerIn（-1..1，+ = 向左）、车速、车身相对行进方向的夹角 β、上一子步每个轮子的载荷和路面摩擦
 *   输出  car.feelLat   需要的横向加速度（m/s²，垂直于速度、指向车头一侧；+ = 速度的左边）
 *         car.feelTau   需要的偏航力矩（N·m，绕车身向上轴，+ = 车头向左转）
 *         car.compAccel 沿速度方向的加减速（甩尾掉速、甜区加速、出弯助推；m/s²）
 *         car.helpAx/Az 路边救险的世界坐标加速度（m/s²，只在贴近护栏并仍往外走时才有）
 *         car.pilotTarget 拇指要的甩尾角（rad），car.arcSlide 0..1 甩了多少，car.arcBlend 0..1 手感模型接管多少
 * 每个子步（feelApply，轮胎算完之后调用）：
 *   把 feelLat × 质量 拆成车身横向和纵向两部分；横向部分和 feelTau 一起按
 *     前轴 = (b·F + τ)/(a+b)，后轴 = (a·F − τ)/(a+b)
 *   分到前后轴（a、b 是重心到前、后轴的距离），再在同轴左右两轮之间按权重分配：
 *     权重 = 是否接地 × 实时载荷 × 该轮路面摩擦 ×（扣掉驱动/制动已经用掉的那部分抓地）
 *   某根轴抓不住就给不足（飞起来发飘、压到泥里被拽一下）。力作用在接地点正上方 ARC.rollCentre 处（侧倾中心）。
 *   最后限制单侧失载时左右制动力差和驱动力差产生的偏航力矩（防原地打转）。
 * 角度单位 rad，加速度单位 g（另有说明的除外）。
 */
import * as THREE from 'three';
import { GRAVITY, surfaceFriction } from '../core/constants';
import { events } from '../core/events';
import { clamp, clamp01, smoothstep, wrapAngle } from '../core/math';
import type { TrackSample, TrackSpline } from '../core/track/TrackSpline';
import type { Assists } from '../core/types';
import type { PhysCar } from './PhysCar';

export const ARC = {
  /** 转向区末端车头相对行进方向的角度。 */
  steerAngle: 0.1,
  /** 车头追拇指的刚度（1/s²）和阻尼（1/s）。按参考转动惯量 ARC.inertiaRef 给出：惯量大的车转得慢。 */
  kb: 90,
  kd: 16,
  /** 拇指要的角度最快多快变大、变小（rad/s）：车尾甩出去和收回来的速度。 */
  easeOut: 2.6,
  easeBack: 3.6,
  /** 车头角加速度上限（rad/s²，按参考惯量）。 */
  yawMax: 30,
  /** 参考转动惯量（kg·m²）：疾风约 2100。 */
  inertiaRef: 2000,
  /** 柏油上转向区末端的横向加速度（g，按轮胎摩擦 ARC.muRef 的车），以及完全甩起来以后多出来的比例。 */
  grip: 2.1,
  gripDrift: 0.35,
  /** 满角度甩尾的掉速（g）。 */
  scrub: 0.03,
  /** 车身横过来（超过满角度直到 90°）时真实的侧滑减速（g）：倒着滑的车很快停下，才能回正。 */
  sideScrub: 0.6,
  /** 甜区里甩尾的额外推力（g）。 */
  sweetPush: 0.22,
  /** 自动刹车按多大比例的转弯能力入弯（1 = 正好是模型能转过去的速度）。 */
  entry: 0.84,
  /** 甜区：满角度的比例。 */
  sweetLo: 0.45,
  sweetHi: 0.9,
  /**
   * 横向力的作用高度（m，接地点上方）。真车的侧倾中心在 0.16 到 0.22 米；把力放在这里而不是地面，侧倾力臂只剩
   * （重心高 − 侧倾中心）约 0.25 米。这是一处明确的折扣：真实的几何载荷转移（经过连杆的那一部分）没有算，
   * 所以 2 g 的转弯不会把内侧轮抬起来。载荷转移和看到的侧倾都按这个力臂来，两者一致。
   */
  rollCentre: 0.21,
  /** 每个轮子的横向能力 = 载荷 × 路面摩擦 × 最大要求 × headroom。比 1 大得多：只有离地、低摩擦路面、
   * 驱动/制动占满抓地、载荷大幅转移时才给不足，平常的弯里力都能给足。 */
  headroom: 1.6,
  /** 驱动/制动用掉的抓地从横向能力里扣多少（0 = 不扣，1 = 完整摩擦圆）。驱动形式的差异主要来自这里。 */
  circle: 0.6,
  /** 驱动轮转弯力不足时自动油门最多收多少（0 = 不收）。 */
  footEase: 0.7,
  /** 手感模型从这个速度开始接管，到第二个速度完全接管（m/s）。 */
  fadeLo: 1.2,
  fadeHi: 3.5,
  /** 单侧失载时左右纵向力差允许留下的偏航力矩（N·m）：留一点“被拽一下”，不许打转。 */
  splitYaw: 700,
  /** 自动刹车按“外–内–外”理想线放大半径的多少（0 = 按中心线，1 = 按理想线）。 */
  lineShare: 0.5,
  /** 参考轮胎摩擦系数：轮胎 μ 比它高的车转弯能力按比例高。 */
  muRef: 1.32,
  /**
   * 拇指模式的“看得懂”的刹车（feelPedals）：按前方弯算出“现在开始刹、匀减速刚好够用”的减速度 aReq，
   * 占这条路面最大刹车减速度的比例 r = aReq / aB。r 到 liftAt 开始收油，到 brakeAt 开始轻踩，
   * 踩多重按需要的减速度给（r = 1 就是原来那条“最后一刻满刹”的线，仍然保留作兜底）。
   */
  liftAt: 0.5,
  brakeAt: 0.6,
  /** 车身对路面方向的角度上限（rad，拇指模式）和行进方向偏离路面多少以后不再往外拽（rad，再过 0.4 rad 完全不拽）。 */
  roadCap: 1.25,
  roadTurn: 1.0,
  /** 刹车往前看多远（m）。 */
  brakeLook: 240,
};

/** 拇指输入的映射、出弯助推和路边救险。 */
export const PILOT = {
  /** 行程里多少是“只转向不甩尾”。 */
  gripZone: 0.55,
  /** 路边救险的最大加速度（m/s²）。 */
  edgeAcc: 14,
  /** 出弯助推：满充能需要的甩尾秒数，和推力（m/s²）。 */
  boostCharge: 1.0,
  boostAcc: 7,
};

/**
 * 攒能量、到加速带才放（第三轮）。漂移照旧充 driftCharge；漂移结束时不再立刻放，而是转存进 car.boostStore（格）。
 * 车开进加速带时一次放完：1 格 ≈ 原来一次满充能的出弯推力（强度 1、1.6 s），之后每多 1 格强度 +0.1、时长 +0.35 s，
 * 3 格封顶（强度 1.2、2.3 s）。推力照旧乘 feelRoom，前面有弯就推不出去。
 */
export const STORE = {
  /** 最多存几格。 */
  max: 3,
  /** 不到这么多（格）的一下漂移不存（小摆动不算），存着的不到这么多也不放。 */
  min: 0.2,
  /** 多久没有新存入（s）以后开始漏，每秒漏多少格。 */
  hold: 20,
  leak: 0.1,
  /** 放能：强度 = min(1, n) × (1 + levelPerCell × (n − 1))，时长 = timeBase + timeCell × min(1, n) + timeExtra × (n − 1)。 */
  levelPerCell: 0.1,
  timeBase: 0.7,
  timeCell: 0.9,
  timeExtra: 0.35,
  /** 车尾还甩着（超过满角度的这个比例）就先不放；离开加速带以后还等多久（s）。出弯带着一点角度冲上加速带的车也能放出来。 */
  slide: 0.6,
  grace: 0.8,
};

/**
 * 飞跃落地。四轮全部离地 ≥ minAir 秒、再着地才算一次。评级看三样：前后轴着地时间差、着地那一下车身相对地面的俯仰和侧倾、
 * 车头和行进方向的夹角。都在 perfect 线以内 = 完美（给一次短推力）；任一项超过 rough 线 = 歪着落地（掉一点速度）；其余 = 一般。
 */
export const LAND = {
  minAir: 0.25,
  /** 第一下着地后最多等另一根轴多久（s）；等不到按 window 算时间差。 */
  window: 0.3,
  /** 完美：前后轴着地相差 ≤ 0.12 s、俯仰 ≤ 8°、侧倾 ≤ 6°、车头偏离行进方向 ≤ 8°（直着飞、直着落）。俯仰和时间差放得宽：
   * 车在空中拇指管不了俯仰，普通跳台落地本来就略微低头。 */
  perfectGap: 0.12,
  perfectPitch: 0.14,
  perfectRoll: 0.1,
  perfectYaw: 0.14,
  /** 歪：相差 > 0.25 s（一根轴先砸）、俯仰 > 18°（车头/车尾先砸）、侧倾 > 15°（侧着落）、车头偏 > 25°（横着落）。 */
  roughGap: 0.25,
  roughPitch: 0.31,
  roughRoll: 0.26,
  roughYaw: 0.44,
  /** 完美落地的推力：强度（× 出弯助推设置）和时长（s）。 */
  boostLevel: 0.9,
  boostTime: 0.75,
  /** 歪着落地损失的水平速度比例：最少 lossMin，越歪越多，最多 lossMax。 */
  lossMin: 0.03,
  lossMax: 0.07,
};

const _sm: TrackSample = {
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
};

/** 回归统计（开发用，race.js stat=1）：车 0 在弯里要的横向力有多少真的给到了、哪根轴不够。平时为 null。 */
export const FEEL_STATS: { on: Record<string, number> | null } = { on: null };

/** 满舵对应的甩尾角（rad）。 */
export const fullAngle = (car: PhysCar): number => Math.max(ARC.steerAngle + 0.05, (car.assists.driftMax ?? 0.7) * car.tune.slide);

/** 接管程度：随速度平滑变化。 */
export const feelBlend = (speed: number): number => smoothstep(ARC.fadeLo, ARC.fadeHi, speed);

/**
 * 车身重心处的侧偏角（rad，-π..π）：+ = 车头在行进方向的左边。车倒着走时是 ±π 附近，而不是 0。
 */
export const bodySlip = (car: PhysCar): number => {
  const v = car.state.velocity;
  const vLat = v.x * car.left.x + v.y * car.left.y + v.z * car.left.z;
  const vLong = v.x * car.fwd.x + v.y * car.fwd.y + v.z * car.fwd.z;
  return Math.atan2(-vLat, vLong);
};

/** 拇指横拉量（0..1）→ 想要的角度占满角度的比例。界面和录制器也用这一条，别处不要再抄一份。 */
export const askShare = (ax: number, full: number): number => {
  const a = clamp(ax, 0, 1);
  const k = clamp(ARC.steerAngle / (full * Math.max(PILOT.gripZone, 0.1)), 0.05, 0.9);
  return k * a + (1 - k) * a * a * a;
};

/** 拇指 → 想要的甩尾角：一条连续曲线，中间平缓（转向），往外变陡（甩尾），再按速率限制让车尾“甩过去”。 */
export const feelSteer = (car: PhysCar, steerIn: number, dt: number): number => {
  const full = fullAngle(car);
  const want = Math.sign(steerIn) * full * askShare(Math.abs(steerIn), full);
  const d = want - car.pilotEase;
  const back = Math.abs(want) < Math.abs(car.pilotEase);
  const lim = (back ? ARC.easeBack : ARC.easeOut) * dt;
  car.pilotEase += clamp(d, -lim, lim);
  car.pilotTarget = car.pilotEase;
  return car.pilotEase;
};

/** 上一子步接地轮的载荷加权平均路面摩擦（相对 ARC.muRef）。没有轮子着地时返回 0。 */
export const meanGrip = (car: PhysCar): number => {
  let lw = 0;
  let l = 0;
  const W = car.state.wheels;
  for (let i = 0; i < 4; i++) {
    if (!W[i].contact) continue;
    const ld = W[i].load;
    lw += ld * car.wheelMu[i];
    l += ld;
  }
  return l > 1 ? lw / l / ARC.muRef : 0;
};

/** 手感模型每步的计算（见文件头）。只在 arcade 接管时调用。onStrip：车此刻在加速带上（track.boostAt）。 */
export function feelPrepare(car: PhysCar, track: TrackSample | null, dt: number, onStrip = false): void {
  const st = car.state;
  const v = st.velocity;
  const speed = st.speedAbs;
  const blend = car.arcBlend;
  const assists = car.assists;
  const bC = bodySlip(car);
  // β 的变化率（处理 ±π 的跳变），轻微滤波。
  const rate = wrapAngle(bC - car.betaSPrev) / dt;
  car.betaSPrev = bC;
  car.betaSRate += (rate - car.betaSRate) * Math.min(1, dt * 14);
  const ab = Math.abs(bC);
  const full = fullAngle(car);
  const dr = smoothstep(ARC.steerAngle, full, ab);
  const mu = meanGrip(car);
  const contact = car.anyContact && mu > 0;

  // 0. 车身对路的角度上限（拇指模式）：满舵久按时，行进方向本身已经转离路面，再加上甩尾角，车身会横到 90° 以上
  // 撞向护栏（试玩报告：低速满舵 1.8 s 横甩到 108°–154°）。拇指要的甩尾角收窄到“车身对路不超过 roadCap”，
  // 行进方向已经偏离路面 roadTurn 以上时，不再把行进方向往更偏的那边拽。平常的弯（车身对路三四十度）碰不到。
  let travelRel = 0;
  // （只在两边有护栏的窄路上：开阔场地上没有东西可撞，满舵画圈就让它画。）
  const walled = track ? Math.min(track.barrierL > 0 ? track.barrierL : 999, track.barrierR > 0 ? track.barrierR : 999) < 20 : false;
  if (track && walled && assists.forwardOnly && speed > 4) {
    travelRel = Math.atan2(v.x * track.left.x + v.z * track.left.z, v.x * track.tangent.x + v.z * track.tangent.z);
    const hi = Math.max(0, ARC.roadCap - travelRel);
    const lo = Math.min(0, -ARC.roadCap - travelRel);
    car.pilotTarget = clamp(car.pilotTarget, lo, hi);
  }
  // 1. 车头去拇指要的角度：角加速度指令 × 参考惯量 = 偏航力矩。惯量大的车自然转得慢。
  const err = wrapAngle(car.pilotTarget - bC);
  const alpha = clamp(err * ARC.kb - car.betaSRate * ARC.kd, -ARC.yawMax, ARC.yawMax);
  car.feelTau = contact ? alpha * ARC.inertiaRef * blend : 0;

  // 2. 行进方向追着车头转：横向加速度随角度增长，随路面变化。
  let aLat = Math.sign(bC) * GRAVITY * ARC.grip * mu * Math.tanh((ab / ARC.steerAngle) * 1.15) * (1 + ARC.gripDrift * dr) * blend;
  if (aLat * travelRel > 0) aLat *= 1 - smoothstep(ARC.roadTurn, ARC.roadTurn + 0.4, Math.abs(travelRel));
  car.feelLat = contact ? aLat : 0;
  car.feelCap = GRAVITY * ARC.grip * (1 + ARC.gripDrift) * ARC.headroom;

  // 3. 甩尾掉速；车横过来以后是真实的侧滑减速。
  let comp = -GRAVITY * ARC.scrub * dr * dr * blend * mu;
  comp -= GRAVITY * ARC.sideScrub * smoothstep(full, Math.PI / 2, ab) * blend * mu;
  car.arcSlide = dr;
  const fz = ab / full;
  if (fz >= ARC.sweetLo && fz <= ARC.sweetHi && contact) comp += GRAVITY * ARC.sweetPush * blend * Math.min(1, mu) * car.feelRoom;
  car.latAccFilt += (Math.abs(aLat) - car.latAccFilt) * Math.min(1, dt * 10);

  // 4. 漂移充能 → 攒能量 → 加速带放能（STORE）。甜区里充能快；漂移结束时转存进 boostStore，不在弯里放。
  const push = assists.exitBoost ?? 0;
  if (push > 0 && speed > 8) {
    if (fz > 0.3 && contact) car.driftCharge = Math.min(PILOT.boostCharge, car.driftCharge + dt * (fz >= ARC.sweetLo && fz <= ARC.sweetHi ? 1.5 : 0.45));
    else if (car.driftCharge > STORE.min * PILOT.boostCharge && fz < 0.3 && contact) {
      car.boostStore = Math.min(STORE.max, car.boostStore + car.driftCharge / PILOT.boostCharge);
      car.storeIdle = 0;
      car.driftCharge = 0;
    } else if (fz <= 0.3) car.driftCharge = Math.max(0, car.driftCharge - dt * 0.6);
    // 加速带上（或刚离开 STORE.grace 秒内）、车尾已经收得差不多、轮子着地：连同手上这一下没存完的一次放完。
    // （每过一次加速带只放一次：stripUsed 到离开加速带、grace 也过完才清掉。）
    if (onStrip) car.stripGrace = STORE.grace;
    else if (car.stripGrace > 0) car.stripGrace -= dt;
    else car.stripUsed = false;
    if (car.stripGrace > 0 && !car.stripUsed && fz < STORE.slide && contact && car.boostStore + car.driftCharge / PILOT.boostCharge >= STORE.min) {
      if (car.driftCharge > STORE.min * PILOT.boostCharge) car.boostStore = Math.min(STORE.max, car.boostStore + car.driftCharge / PILOT.boostCharge);
      car.driftCharge = 0;
      car.stripUsed = true;
      const n = car.boostStore;
      const level = push * Math.min(1, n) * (1 + STORE.levelPerCell * Math.max(0, n - 1));
      const time = STORE.timeBase + STORE.timeCell * Math.min(1, n) + STORE.timeExtra * Math.max(0, n - 1);
      car.boostLevel = car.boostTimer > 0 ? Math.max(car.boostLevel, level) : level;
      car.boostTimer = Math.max(car.boostTimer, time);
      car.boostStore = 0;
      events.emit('car:boost-zone', { carId: car.state.id, charge: n });
    }
    if (car.boostTimer > 0 && contact) comp += PILOT.boostAcc * car.boostLevel * Math.min(1, car.boostTimer / 0.3) * Math.min(1, mu) * car.feelRoom;
  }
  car.compAccel += comp;

  // 5. 路边救险：只在贴近护栏、而且仍在往外走时介入，力度刚好让车在碰到护栏前停住往外的速度。
  const eh = assists.edgeHelp ?? 0;
  if (eh > 0 && track && contact) {
    const lat = st.track.lateral;
    const side = lat >= 0 ? 1 : -1;
    const barrier = side > 0 ? track.barrierL : track.barrierR;
    const out = (v.x * track.left.x + v.z * track.left.z) * side;
    // 车身在路面横向上占的半宽：车横过来时按车长算。
    const rel = Math.abs(car.fwd.x * track.left.x + car.fwd.z * track.left.z);
    const ext = car.tune.halfWidth + (car.tune.halfLength - car.tune.halfWidth) * rel;
    const gap = barrier - Math.abs(lat) - ext;
    if (out > 0.3 && gap < 4 && barrier > 0) {
      const need = (out * out) / (2 * Math.max(gap, 0.25));
      const a = -side * eh * Math.min(need * 1.25, PILOT.edgeAcc) * (1 - smoothstep(2.5, 4, gap));
      car.helpAx += a * track.left.x;
      car.helpAz += a * track.left.z;
    }
  }
}

const _n = new THREE.Vector3();
/** 开发用（race.js landlog=1）：每次落地打印评级用到的四个量。 */
export const LAND_LOG = { on: false };

/**
 * 飞跃和落地（每步末尾、轮子着地状态更新以后调用，所有车都走）。四轮离地累计 airT；离地 ≥ LAND.minAir 后第一下着地时记下
 * 车身相对地面的俯仰、侧倾和车头与行进方向的夹角，等另一根轴也着地（或 LAND.window 到）再评级，发 'car:landing'。
 * 拇指模式（出弯助推开着）完美落地给一次短推力，歪着落地掉一点水平速度。
 */
export function feelLanding(car: PhysCar, dt: number): void {
  const W = car.state.wheels;
  const f = W[0].contact || W[1].contact;
  const r = W[2].contact || W[3].contact;
  if (car.frozen) {
    car.airT = 0;
    car.landPend = false;
    return;
  }
  if (!f && !r) {
    car.airT += dt;
    car.landPend = false;
    return;
  }
  if (car.airT >= LAND.minAir) {
    // 第一下着地：着地轮下面的地面法线平均。
    _n.set(0, 0, 0);
    for (let i = 0; i < 4; i++) if (W[i].contact) _n.add(car.groundNormal[i]);
    if (_n.lengthSq() < 1e-6) _n.set(0, 1, 0);
    _n.normalize();
    car.landPend = true;
    car.landAir = car.airT;
    car.landT = 0;
    car.landF = f ? 0 : -1;
    car.landR = r ? 0 : -1;
    car.landPitch = Math.asin(clamp(car.fwd.dot(_n), -1, 1));
    car.landRoll = Math.asin(clamp(car.left.dot(_n), -1, 1));
    // 车头与行进方向：都投到地面上再比。
    const v = car.state.velocity;
    const vn = v.dot(_n);
    const vx = v.x - _n.x * vn;
    const vy = v.y - _n.y * vn;
    const vz = v.z - _n.z * vn;
    const along = vx * car.fwd.x + vy * car.fwd.y + vz * car.fwd.z;
    const side = vx * car.left.x + vy * car.left.y + vz * car.left.z;
    car.landYaw = Math.hypot(along, side) > 2 ? Math.abs(Math.atan2(side, along)) : 0;
  }
  car.airT = 0;
  if (!car.landPend) return;
  car.landT += dt;
  if (car.landF < 0 && f) car.landF = car.landT;
  if (car.landR < 0 && r) car.landR = car.landT;
  if (!(car.landF >= 0 && car.landR >= 0) && car.landT < LAND.window) return;
  car.landPend = false;
  const gap = car.landF >= 0 && car.landR >= 0 ? Math.abs(car.landF - car.landR) : LAND.window;
  const p = Math.abs(car.landPitch);
  const rl = Math.abs(car.landRoll);
  const y = car.landYaw;
  // 每一项按“perfect 线 → rough 线”归一到 0..1，取最差的一项。
  const sev = Math.max(
    (gap - LAND.perfectGap) / (LAND.roughGap - LAND.perfectGap),
    (p - LAND.perfectPitch) / (LAND.roughPitch - LAND.perfectPitch),
    (rl - LAND.perfectRoll) / (LAND.roughRoll - LAND.perfectRoll),
    (y - LAND.perfectYaw) / (LAND.roughYaw - LAND.perfectYaw),
  );
  const quality: 'perfect' | 'ok' | 'rough' = sev <= 0 ? 'perfect' : sev < 1 ? 'ok' : 'rough';
  if (LAND_LOG.on) console.log(`land gap=${gap.toFixed(3)} pitch=${(car.landPitch * 57.3).toFixed(1)} roll=${(car.landRoll * 57.3).toFixed(1)} yaw=${(y * 57.3).toFixed(1)} sev=${sev.toFixed(2)}`);
  const push = car.assists.arcade ? (car.assists.exitBoost ?? 0) : 0;
  let boost = false;
  if (push > 0) {
    if (quality === 'perfect') {
      const level = LAND.boostLevel * push;
      car.boostLevel = car.boostTimer > 0 ? Math.max(car.boostLevel, level) : level;
      car.boostTimer = Math.max(car.boostTimer, LAND.boostTime);
      boost = true;
    } else if (quality === 'rough') {
      // 冲击损失：只拿掉水平速度的一小部分（竖直方向已经由悬架和轮胎处理）。
      const k = 1 - clamp(LAND.lossMin + (LAND.lossMax - LAND.lossMin) * (sev - 1), LAND.lossMin, LAND.lossMax);
      car.state.velocity.x *= k;
      car.state.velocity.z *= k;
    }
  }
  events.emit('car:landing', { carId: car.state.id, airtime: car.landAir, quality, boost });
}

/**
 * 把手感模型的横向力和偏航力矩落到四个接地点（见文件头）。在轮胎算完之后、积分之前调用。
 * car.contactR 是每个接地点相对重心的位置（世界坐标），car.tyreFx 是这一子步的纵向轮胎力。
 */
export function feelApply(car: PhysCar): void {
  const T = car.tune;
  const W = car.state.wheels;
  const v = car.state.velocity;
  const up = car.up;
  const left = car.left;
  const fwd = car.fwd;
  const F = car.force;
  const Tq = car.torque;
  const m = car.mass;
  const R = car.contactR;
  let fyAch = 0;
  if (car.feelLat !== 0 || car.feelTau !== 0) {
    // 速度左侧的水平方向（垂直于车身向上轴）。
    let dx = up.y * v.z - up.z * v.y;
    let dy = up.z * v.x - up.x * v.z;
    let dz = up.x * v.y - up.y * v.x;
    const dl = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (dl > 1e-3) {
      dx /= dl;
      dy /= dl;
      dz /= dl;
    } else {
      dx = left.x;
      dy = left.y;
      dz = left.z;
    }
    const Fd = m * car.feelLat;
    const Fy = Fd * (dx * left.x + dy * left.y + dz * left.z);
    const Fx = Fd * (dx * fwd.x + dy * fwd.y + dz * fwd.z);
    const a = T.frontAxleZ - T.comZ;
    const b = T.comZ - T.rearAxleZ;
    const L = a + b;
    const tau = car.feelTau;
    // 每个轮子的横向能力。
    const cap = car.feelWheelCap;
    const gC = car.feelCap / GRAVITY;
    for (let i = 0; i < 4; i++) {
      const w = W[i];
      if (!w.contact || w.load < 1) {
        cap[i] = 0;
        continue;
      }
      const muRel = car.wheelMu[i] / ARC.muRef;
      const used = clamp01(Math.abs(car.tyreFx[i]) / Math.max(1, car.wheelMu[i] * w.load));
      const c = ARC.circle * used;
      cap[i] = w.load * muRel * gC * Math.sqrt(Math.max(0.08, 1 - c * c));
    }
    const capF = cap[0] + cap[1];
    const capR = cap[2] + cap[3];
    let Ff = (b * Fy + tau) / L;
    let Fr = (a * Fy - tau) / L;
    // 纵向（车身前后方向）那一部分按两轴能力分，作用在轴中点：不产生左右不对称的偏航力矩。
    const capT = capF + capR;
    let FxF = capT > 0 ? (Fx * capF) / capT : 0;
    let FxR = capT > 0 ? (Fx * capR) / capT : 0;
    // 某根轴抓不住就给不足：先满足横向，再给纵向剩下的。
    const limit = (want: number, wantX: number, c: number): number => {
      const n = Math.sqrt(want * want + wantX * wantX);
      return n > c && n > 0 ? c / n : 1;
    };
    const kF = limit(Ff, FxF, capF);
    const kR = limit(Fr, FxR, capR);
    // How short the driven wheels fall (0 = all delivered): the automatic foot eases off on it (feelFoot).
    const st0 = FEEL_STATS.on;
    if (st0 && car.state.id === 0 && Math.abs(car.feelLat) > 5) {
      st0.kf = (st0.kf ?? 0) + (kF < 0.97 ? 1 : 0);
      st0.kr = (st0.kr ?? 0) + (kR < 0.97 ? 1 : 0);
      st0.air = (st0.air ?? 0) + (W[0].contact && W[1].contact && W[2].contact && W[3].contact ? 0 : 1);
      st0.tau = (st0.tau ?? 0) + Math.abs(tau) / Math.max(1, Math.abs(Fy) * 0.5 * L);
      st0.circ = (st0.circ ?? 0) + (T.rearDrive > 0 ? clamp01(Math.abs(car.tyreFx[2]) / Math.max(1, car.wheelMu[2] * W[2].load)) : 0);
    }
    const short = T.frontDrive * (1 - kF) + T.rearDrive * (1 - kR);
    car.feelShort += (short - car.feelShort) * 0.05;
    Ff *= kF;
    FxF *= kF;
    Fr *= kR;
    FxR *= kR;
    fyAch = Ff + Fr;
    // When the inside wheels are off the ground (over a crest, on a kerb) nothing holds that side up any more; a lever
    // arm there would keep rolling the car until it goes over. So the lever shrinks to nothing as they lift: the car
    // still slides and turns on its outside wheels, but the model never rolls it over. (Part of the roll-centre discount.)
    const sideOff = (j: number, k: number): number => (W[j].contact ? 0 : 0.5) + (W[k].contact ? 0 : 0.5);
    const lifted = Math.max(sideOff(0, 2), sideOff(1, 3));
    const hUp = ARC.rollCentre + (T.comHeight - ARC.rollCentre) * lifted;
    for (let i = 0; i < 4; i++) {
      if (cap[i] <= 0) continue;
      const front = i < 2;
      const axCap = front ? capF : capR;
      const share = cap[i] / axCap;
      const other = cap[i ^ 1] > 0 ? 0.5 : 1;
      const fl = (front ? Ff : Fr) * share;
      const fx = (front ? FxF : FxR) * other;
      const fX = left.x * fl + fwd.x * fx;
      const fY = left.y * fl + fwd.y * fx;
      const fZ = left.z * fl + fwd.z * fx;
      const rx = R[i * 3] + up.x * hUp;
      const ry = R[i * 3 + 1] + up.y * hUp;
      const rz = R[i * 3 + 2] + up.z * hUp;
      F.x += fX;
      F.y += fY;
      F.z += fZ;
      Tq.x += ry * fZ - rz * fY;
      Tq.y += rz * fX - rx * fZ;
      Tq.z += rx * fY - ry * fX;
    }
  }
  car.feelLatAch = fyAch / m;
  const stat = FEEL_STATS.on;
  if (stat && car.state.id === 0 && Math.abs(car.feelLat) > 5) {
    stat.n++;
    stat.ask += Math.abs(car.feelLat);
    stat.got += Math.abs(car.feelLatAch) * Math.sign(car.feelLat * car.feelLatAch);
  }

  // 单侧失载：限制同轴左右纵向力差的偏航力矩。
  let comp = 0;
  for (let ax = 0; ax < 4; ax += 2) {
    const l = W[ax];
    const r = W[ax + 1];
    const lL = l.contact ? l.load : 0;
    const lR = r.contact ? r.load : 0;
    const sum = lL + lR;
    if (sum < 1) continue;
    const asym = Math.abs(lL - lR) / sum;
    const k = smoothstep(0.3, 0.75, asym);
    if (k <= 0) continue;
    const half = ax === 0 ? T.frontTrackHalf : T.wl[2][0];
    // 左轮在 +x（左），纵向力向前时产生右转（-）的偏航力矩；右轮相反。
    const M = (car.tyreFx[ax + 1] - car.tyreFx[ax]) * half;
    const am = Math.abs(M);
    if (am <= ARC.splitYaw) continue;
    comp -= Math.sign(M) * (am - ARC.splitYaw) * k;
  }
  if (comp !== 0) {
    const s = comp * car.arcBlend;
    Tq.x += up.x * s;
    Tq.y += up.y * s;
    Tq.z += up.z * s;
  }
}

/**
 * 自动油门的脚：驱动轮的横向力给不足时（驱动用掉了抓地），像车手一样收一点油，把抓地还给转弯。
 * 返回油门上限 0..1。后驱车出弯给油时尾巴更活、前驱车推头，差异来自这里和摩擦圆。
 */
export const feelFoot = (car: PhysCar): number => 1 - ARC.footEase * smoothstep(0.02, 0.25, car.feelShort);

/* ───────────────────────── 自动刹车用的“可行驶的线” ───────────────────────── */

const lineCache = new WeakMap<TrackSpline, Float32Array>();

/**
 * 每米一个值：可行驶的线的曲率（1/m）。车可以外–内–外地走，所以弯的有效半径比中心线大。
 * 做法：把（平滑后的）中心线曲率切成一个个同向的弯，每个弯算出总转角 θ 和平均半径 R，
 * 用“外–内–外”的几何得到理想线的半径 R − w/2 + w/(1 − cos(θ/2))（w 是去掉车宽后的可用路宽），
 * 再只取放大量的 ARC.lineShare（拇指玩家不会每个弯都贴着两边走）。发卡弯放大很少，缓弯放大很多。
 */
const lineCurvature = (track: TrackSpline): Float32Array => {
  let arr = lineCache.get(track);
  if (arr) return arr;
  const n = Math.max(1, Math.ceil(track.length));
  const k = new Float32Array(n);
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    track.sample(i, _sm);
    k[i] = _sm.curvature;
    w[i] = _sm.width;
  }
  // 5 米平滑：样条曲率有毛刺。
  const ks = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let j = -2; j <= 2; j++) sum += k[(i + j + n) % n];
    ks[i] = sum / 5;
  }
  arr = new Float32Array(n);
  const K0 = 1 / 250;
  // 从一段直道开始切，避免把跨过起点的弯切成两半。
  let start = 0;
  for (let i = 0; i < n; i++) {
    if (Math.abs(ks[i]) < K0) {
      start = i;
      break;
    }
  }
  let i = 0;
  while (i < n) {
    const a = (start + i) % n;
    const sg = Math.sign(ks[a]);
    if (Math.abs(ks[a]) < K0) {
      arr[a] = 0;
      i++;
      continue;
    }
    let len = 0;
    let turn = 0;
    let wid = 0;
    let kMax = 0;
    while (i + len < n) {
      const b = (start + i + len) % n;
      if (Math.abs(ks[b]) < K0 || Math.sign(ks[b]) !== sg) break;
      turn += Math.abs(ks[b]);
      kMax = Math.max(kMax, Math.abs(ks[b]));
      wid += w[b];
      len++;
    }
    const theta = Math.min(Math.PI * 1.1, turn);
    // 平均半径，但不比最紧处宽 30% 以上（弯里有一段特别紧时，线也躲不开它）。
    const R = Math.min(len / Math.max(turn, 1e-6), 1.3 / kMax);
    const usable = Math.max(0.5, wid / len - 2.6);
    const c = 1 - Math.cos(theta / 2);
    // 只取理想外–内–外线一半的放大：拇指玩家不会每个弯都贴着两边走（ARC.lineShare）。
    const Rl = Math.max(R, R + ARC.lineShare * (usable / Math.max(c, 1e-3) - usable / 2));
    for (let j = 0; j < len; j++) arr[(start + i + j) % n] = 1 / Rl;
    i += len;
  }
  lineCache.set(track, arr);
  return arr;
};

/** 可行驶的线在 s 处能过的速度（m/s），给定横向加速度（g）。 */
export const lineSpeed = (track: TrackSpline, s: number, g: number): number => {
  const arr = lineCurvature(track);
  const n = arr.length;
  const i = ((Math.floor(s) % n) + n) % n;
  const k = arr[i];
  if (k < 1e-4) return 100;
  return Math.min(100, Math.sqrt((g * GRAVITY) / k));
};

/**
 * 自动油门和刹车（拇指模式）：看前方最慢的弯，按“可行驶的线”和当前路面能转的速度刹车。
 * 打着方向不减刹车力，也不惩罚提前摆车。返回 { throttle, brake, auto }。
 */
export const feelPedals = (car: PhysCar, track: TrackSpline, assists: Assists, throttleIn: number, brakeIn: number, out: { throttle: number; brake: number; auto: boolean; hard?: boolean }, pace = 1): void => {
  const st = car.state;
  const v = st.track.forwardSpeed;
  out.throttle = throttleIn;
  out.brake = brakeIn;
  out.auto = false;
  out.hard = false;
  car.brakePlan = 0;
  if (v <= 6) {
    car.feelRoom = 1;
    return;
  }
  const mu = Math.max(0.3, meanGrip(car) || 1);
  track.sample(st.track.s, _sm);
  const aB = Math.max(3, (car.tune.ASSIST.brakeG * Math.min(1.1, mu) + Math.min(0, _sm.grade) * 1.5) * GRAVITY);
  const heat = (assists.entryHeat ?? 1) * pace;
  const g = ARC.grip * mu * ARC.entry;
  // 拇指模式（自动油门）才用渐进刹车；对手自己踩踏板，这里只给他们留原来的兜底。
  const soft = !!assists.autoThrottle;
  let vAllow = 1e9;
  let aReq = 0;
  const early = 9;
  const look = soft ? ARC.brakeLook : 160;
  // 拇指模式按“弯所在那段路”的摩擦算弯速（车下的摩擦 = 轮胎 × 车下路面）：车压过一小块冰、或两个轮子蹭到草，
  // 不该把前面雪地/砂石弯的弯速一起算低（那样会在直道上无缘无故重刹）。前面的路比脚下滑时仍按脚下算（和原来一样）。
  let tyreK = mu;
  let roadNow = 1;
  let latC = 0;
  if (soft) {
    let lw = 0;
    let l = 0;
    const W = st.wheels;
    for (let i = 0; i < 4; i++) {
      if (!W[i].contact) continue;
      lw += W[i].load * surfaceFriction(car.wheelSurface[i]);
      l += W[i].load;
    }
    roadNow = l > 1 ? Math.max(0.2, lw / l) : 1;
    tyreK = mu / roadNow;
    latC = clamp(st.track.lateral, -1.5, 1.5);
  }
  let rMax = 0;
  for (let dd = 0; dd <= look; dd += 5) {
    const road = soft ? surfaceFriction(track.surfaceAt(st.track.s + dd, latC)) : 1;
    const vc = lineSpeed(track, st.track.s + dd, soft ? ARC.grip * ARC.entry * Math.max(0.3, tyreK * Math.max(road, roadNow)) : g) * heat;
    if (dd <= 160) {
      const va = Math.sqrt(vc * vc + 2 * aB * Math.max(0, dd - early));
      if (va < vAllow) vAllow = va;
    }
    // 匀减速刚好在弯前降到弯速需要的减速度。弯里（很近的点）交给下面的兜底和油门上限，不在这里算。
    if (soft && vc < v && dd >= early + 3) {
      const need = (v * v - vc * vc) / (2 * (dd - early));
      const rr = need / aB;
      if (rr > rMax) {
        rMax = rr;
        aReq = need;
      }
    }
  }
  const over = v - vAllow;
  // 余量：离前方最慢的弯允许的速度还差多少（5 m/s 以上算充足）。
  car.feelRoom = clamp01(-over / 5);
  out.throttle = Math.min(out.throttle, clamp01(0.15 - (over + 0.6) * 0.5));
  let b = clamp01((over - 0.2) * 0.45);
  // 兜底（已经超过“最后一刻满刹”那条线）：快脚。
  out.hard = b > 0.02 || over > -0.6;
  if (soft) {
    // 渐进：先收油，再轻踩，需要的减速度越大踩得越重；刹到够用（需要的减速度降下来）就自己松开。
    const r = rMax;
    car.brakePlan = r;
    out.throttle = Math.min(out.throttle, 1 - smoothstep(ARC.liftAt, ARC.brakeAt, r));
    // 踏板 → 减速度：四个刹车的力矩 / 轮半径 / 质量（不算抱死；ABS 会兜着）。按需要的减速度直接给踏板，
    // 起刹的一小段（brakeAt 往上 0.12）从零渐入，不会从全油门一下跳到重刹。
    const Bk = car.tune.BRAKES;
    const aPedal = Math.max(5, (2 * (Bk.torqueF + Bk.torqueR)) / (car.tune.R * car.mass));
    const bs = clamp01((aReq - 0.08 * GRAVITY) / aPedal) * smoothstep(ARC.brakeAt, ARC.brakeAt + 0.12, r);
    b = Math.max(b, bs);
    // 准备刹车的时候不再给甜区推力和出弯助推（它们会和刹车顶着干）。
    car.feelRoom = Math.min(car.feelRoom, 1 - smoothstep(ARC.liftAt * 0.8, ARC.brakeAt, r));
  }
  if (b > 0.02) {
    out.brake = Math.max(out.brake, b);
    out.throttle = 0;
    out.auto = true;
  }
  if (st.track.wheelsOff >= 2) out.throttle = Math.min(out.throttle, 0.6);
};

/** 每个接地轮下面的路面摩擦（给调试和界面用）。 */
export const wheelSurfaceFriction = (car: PhysCar, i: number): number => surfaceFriction(car.wheelSurface[i]);
