/**
 * 实验台公共接口（引擎车和对照车共用）。
 *
 * 坐标系与本引擎一致：x 向左，y 向上，z 向前（右手系，y × z = x）。
 * 偏航角 yaw：0 = 车头朝 +z，向左转为正。力的单位是 N，角度单位是 rad，速度 m/s。
 */

/** 逐帧输入。steer -1..1，+ 为向左；throttle/brake 0..1；handbrake 0..1（>0.5 视为拉起）。 */
export interface LabInput {
  steer: number;
  throttle: number;
  brake: number;
  handbrake?: number;
}

/**
 * 单个车轮的快照。轮序固定：左前、右前、左后、右后（与引擎 wheels[0..3] 一致）。
 * fx 纵向力、fy 侧向力，在轮胎坐标系里（fx 沿车轮朝向，fy 沿车轮左侧），单位 N；取不到填 NaN。
 * slip：滑移“用量”，1 ≈ 抓地峰值，>1 表示在滑。
 *   引擎车取自轮胎模型的归一化合成滑移（纵向和侧向合成）；Rapier 车只有侧向摩擦限制，取 |fy| / (frictionSlip·载荷)。两者含义接近，但不是同一个量。
 * locked：车轮是否抱死。Rapier 射线车没有车轮转速，恒为 false。
 */
export interface WheelSnap {
  pos: [number, number, number];
  load: number;
  fx: number;
  fy: number;
  slip: number;
  contact: boolean;
  locked: boolean;
}

/**
 * 整车快照。
 * pos：车身原点（轴距中心、地面）；quat：x y z w；vel：重心的世界速度。
 * speed：沿车头方向的有符号速度（与引擎 car.speed 一致）。
 * yawRate：绕竖直轴的角速度，向左为正。
 * sideslip：与 src/physics/roadtests.ts 里的 sideslip() 同一定义：atan2(车头系侧向速度（向左为正）, max(|前向速度|, 0.5))。
 *   所以向左转的漂移（车尾甩向右、速度指向车头的右边）是负值；比较“漂移角”请取绝对值。
 * latG、lonG：车身系加速度（向左、向前为正）除以 9.81，和引擎的 localAccel 一样是速度的变化率（不含重力），做过同样的平滑。
 */
export interface CarSnap {
  t: number;
  pos: [number, number, number];
  quat: [number, number, number, number];
  vel: [number, number, number];
  speed: number;
  yawRate: number;
  sideslip: number;
  latG: number;
  lonG: number;
  wheels: WheelSnap[];
}

/** 一台可以被实验台逐帧驱动的车。引擎车和 Rapier 对照车都实现它。 */
export interface LabRunner {
  readonly name: string;
  reset(start: { pos: [number, number, number]; yaw: number; speed: number }): void;
  step(input: LabInput, dt: number): void;
  snap(): CarSnap;
  dispose(): void;
}
