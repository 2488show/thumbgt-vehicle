/**
 * ② 人：车外看到的车手和领航员（坐姿）。
 *
 * 造型（对照参考帧 v000.5 / v024.0 / v045.0 / v066.0）：
 * - 白色全盔，正中一条青绿（领航员是红）条纹 + 两侧细的另一色条纹，深色护目镜（上沿有一道天空反光），下巴护罩；
 * - 黑色 HANS 护颈（脖子后的 U 形领 + 压在锁骨上的两片），深色安全带；
 * - 白色赛车服：放样做出的躯干（腰窄、胸宽、肩有厚度），深蓝侧片、胸前青绿 / 红横条、深蓝腰带；
 *   三角肌是单独的椭球，上臂粗；袖子外侧有青绿 / 深蓝 / 红三道纵条纹，和车身拉花同色系；
 * - 黑手套带白色手背；车手双手在方向盘上，领航员捧着路书。
 *
 * 动作（全部用变形目标，仍是一个网格、一次绘制）：
 * - 车手：头随转向（按车的偏航角速度）往弯里转，最多约 22°；
 * - 两人：上身随横向加速度往弯外晃（弹簧，有滞后），过坎时头和上身往下一沉；
 * - 领航员：大部分时间低头看路书，隔几秒抬头看一眼路，急弯里抬头。
 *
 * 三角形：两人合计约 4.8k（原来约 2.9k），见 `SeatedCrewKit.triangles`。
 */
import * as THREE from 'three';
import { visQuality } from '../quality';
import { Acc, V, between, clamp, eul, lin, loft, mat, mix, rotAbout, sweep, type RGB } from './geom';

/** CarMesh 的 BodyFrame 里我们用到的那几项（不直接引用 CarMesh，免得循环依赖）。 */
export interface CrewFrame {
  eye: THREE.Vector3;
  wheel: THREE.Vector3;
  hipY: number;
  seatZ: number;
  floorY: number;
}

export interface SeatedCrewOpts {
  frame: CrewFrame;
  /** 主角车（白色涂装）：白色赛车服；其他车用深色赛车服。 */
  hero: boolean;
  /** 车身拉花的两种强调色（sRGB 十六进制），以车模里实际用的为准。 */
  teal: number;
  coral: number;
  /** 车身底色（非主角车的头盔用它）。 */
  base?: number;
}

/* 部件号：0 不动；1/3 头；2/4 上身（含上臂）。 */
const P_STATIC = 0;
const P_D_HEAD = 1;
const P_D_BODY = 2;
const P_C_HEAD = 3;
const P_C_BODY = 4;

/** 变形目标的顺序。 */
const T_DRIVER_LOOK_L = 0;
const T_DRIVER_LOOK_R = 1;
const T_CODRIVER_DOWN = 2;
const T_SWAY_R = 3;
const T_SWAY_L = 4;
const T_BOB = 5;
const N_TARGETS = 6;

const HEAD_YAW = 0.38;
const NOTES_PITCH = 0.5;
const SWAY = 0.07;

interface PersonPivots {
  neck: THREE.Vector3;
  hip: THREE.Vector3;
  driver: boolean;
}

export class SeatedCrewKit {
  private readonly acc = new Acc();
  private readonly pivots: PersonPivots[] = [];
  private geo: THREE.BufferGeometry | null = null;
  bound = false;

  constructor(private readonly o: SeatedCrewOpts) {}

  get triangles(): number {
    return this.acc.triangles;
  }

  /** 加一个人：x 是他在车里的横向位置（+x 在左），driver = 车手（否则是领航员）。 */
  add(x: number, driver: boolean): void {
    this.pivots.push(buildSeated(this.acc, this.o, x, driver));
  }

  /** 生成带变形目标的几何体（只生成一次）。 */
  geometry(): THREE.BufferGeometry {
    if (this.geo) return this.geo;
    const targets: Map<number, THREE.Matrix4>[] = [];
    for (let i = 0; i < N_TARGETS; i++) targets.push(new Map());
    for (const pv of this.pivots) {
      const head = pv.driver ? P_D_HEAD : P_C_HEAD;
      const body = pv.driver ? P_D_BODY : P_C_BODY;
      if (pv.driver) {
        targets[T_DRIVER_LOOK_L].set(head, rotAbout(pv.neck, eul(0, HEAD_YAW, 0.04)));
        targets[T_DRIVER_LOOK_R].set(head, rotAbout(pv.neck, eul(0, -HEAD_YAW, -0.04)));
      } else {
        targets[T_CODRIVER_DOWN].set(head, rotAbout(pv.neck, eul(NOTES_PITCH, 0.08, 0)));
        // 低头时上身也往前探一点。
        targets[T_CODRIVER_DOWN].set(body, rotAbout(pv.hip, eul(0.07, 0, 0)));
      }
      for (const [t, s] of [
        [T_SWAY_R, 1],
        [T_SWAY_L, -1],
      ] as const) {
        const m = rotAbout(pv.hip, eul(0, 0, s * SWAY));
        targets[t].set(body, m);
        // 头跟着上身走，再自己少歪一点（脖子在抵抗）。
        targets[t].set(head, m.clone().multiply(rotAbout(pv.neck, eul(0, 0, -s * SWAY * 0.4))));
      }
      targets[T_BOB].set(body, new THREE.Matrix4().makeTranslation(0, -0.012, 0.004));
      targets[T_BOB].set(head, rotAbout(pv.neck, eul(0.12, 0, 0), V(0, -0.02, 0.006)));
    }
    this.geo = this.acc.build(targets);
    return this.geo;
  }

  /**
   * 把几何体换进 CarMesh 已经建好的 crew 网格（同一个材质、同一次绘制），并挂上逐帧动作。
   * 找不到网格时什么也不做（车手就看不见了，所以打一条警告）。
   */
  bind(mesh: THREE.Mesh | undefined): void {
    if (!mesh) {
      console.warn('[crew] 没找到 crew 网格，车手没有挂上');
      return;
    }
    if (this.bound) return;
    this.bound = true;
    const old = mesh.geometry;
    mesh.geometry = this.geometry();
    if (old !== mesh.geometry) old.dispose();
    mesh.updateMorphTargets();
    const motion = new CrewMotion(mesh);
    mesh.onBeforeRender = () => motion.tick();
  }
}

const kits = new WeakMap<object, SeatedCrewKit>();
/** 同一辆车（以 CarMesh 的 crew 合批为键）共用一个造人工具：车手和领航员先后加进来，最后一起生成。 */
export function seatedCrewKit(key: object, o: SeatedCrewOpts): SeatedCrewKit {
  let k = kits.get(key);
  if (!k) {
    k = new SeatedCrewKit(o);
    kits.set(key, k);
  }
  return k;
}

/* ───────────────────────── 逐帧动作 ───────────────────────── */

class Spring1 {
  x = 0;
  v = 0;
  constructor(
    private readonly hz: number,
    private readonly zeta: number,
  ) {}
  step(target: number, dt: number): number {
    const w = Math.PI * 2 * this.hz;
    const n = Math.max(1, Math.ceil(dt / (1 / 120)));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      this.v += (w * w * (target - this.x) - 2 * this.zeta * w * this.v) * h;
      this.x += this.v * h;
    }
    return this.x;
  }
}

const _f = new THREE.Vector3();
const _p = new THREE.Vector3();
const _pf = new THREE.Vector3();

/**
 * 只看网格自己的世界矩阵推出车在干什么（偏航角速度、横向加速度、竖直加速度），
 * 不需要车的状态对象，也就不用改 CarMesh 的 update。每次渲染前调一次（后视镜等多次渲染时 dt≈0，自动跳过）。
 */
class CrewMotion {
  private last = -1;
  private readonly prevPos = new THREE.Vector3();
  private readonly prevFwd = new THREE.Vector3(0, 0, 1);
  private prevVy = 0;
  private yawRate = 0;
  private latAcc = 0;
  private readonly look = new Spring1(1.6, 0.8);
  private readonly sway = new Spring1(2.2, 0.35);
  private readonly bob = new Spring1(3.5, 0.3);
  private readonly notes = new Spring1(1.4, 0.9);
  private phase = Math.random() * 6;
  private reading = true;

  constructor(private readonly mesh: THREE.Mesh) {}

  tick(): void {
    const now = performance.now() / 1000;
    if (this.last < 0) {
      this.last = now;
      this.snap();
      return;
    }
    const dt = now - this.last;
    if (dt < 0.004) return;
    this.last = now;
    const step = Math.min(dt, 0.1);
    const m = this.mesh.matrixWorld;
    _p.setFromMatrixPosition(m);
    _f.setFromMatrixColumn(m, 2).normalize();
    const moved = _p.distanceTo(this.prevPos);
    if (moved > 8 || dt > 0.5) {
      // 复位、换图、切回来：不算加速度。
      this.snap();
      return;
    }
    // 偏航角速度（左转为正）。
    const yaw0 = Math.atan2(this.prevFwd.x, this.prevFwd.z);
    const yaw1 = Math.atan2(_f.x, _f.z);
    let dy = yaw1 - yaw0;
    if (dy > Math.PI) dy -= Math.PI * 2;
    if (dy < -Math.PI) dy += Math.PI * 2;
    const yr = clamp(dy / dt, -4, 4);
    const speed = Math.min(moved / dt, 80);
    const vy = (_p.y - this.prevPos.y) / dt;
    const ay = clamp((vy - this.prevVy) / dt, -60, 60);
    this.prevVy = vy;
    this.prevPos.copy(_p);
    this.prevFwd.copy(_f);
    const k = Math.min(1, step * 10);
    this.yawRate += (yr - this.yawRate) * k;
    this.latAcc += (speed * yr - this.latAcc) * k;

    const inf = this.mesh.morphTargetInfluences;
    if (!inf || inf.length < N_TARGETS) return;
    // 车手：往弯里看。
    const look = this.look.step(clamp(this.yawRate * 0.9, -1, 1), step);
    inf[T_DRIVER_LOOK_L] = Math.max(0, look);
    inf[T_DRIVER_LOOK_R] = Math.max(0, -look);
    // 上身往弯外晃（左转 → 往右）。
    const sw = this.sway.step(clamp(this.latAcc / 14, -1, 1), step);
    inf[T_SWAY_R] = Math.max(0, sw);
    inf[T_SWAY_L] = Math.max(0, -sw);
    // 过坎：竖直加速度向上 → 往下一沉。
    inf[T_BOB] = clamp(this.bob.step(clamp(ay / 25, -1, 1), step), -0.6, 1);
    // 领航员：读 2–4 秒，抬头 0.7–1.2 秒；急弯里抬头。
    this.phase -= step;
    if (this.phase <= 0) {
      this.reading = !this.reading;
      this.phase = this.reading ? 2 + Math.random() * 2 : 0.7 + Math.random() * 0.5;
    }
    const hard = Math.abs(this.latAcc) > 9;
    inf[T_CODRIVER_DOWN] = clamp(this.notes.step(this.reading && !hard ? 1 : 0.1, step), 0, 1.1);
  }

  private snap(): void {
    _pf.setFromMatrixPosition(this.mesh.matrixWorld);
    this.prevPos.copy(_pf);
    this.prevFwd.setFromMatrixColumn(this.mesh.matrixWorld, 2).normalize();
    this.prevVy = 0;
    this.yawRate = 0;
    this.latAcc = 0;
    const inf = this.mesh.morphTargetInfluences;
    if (inf && inf.length >= N_TARGETS) inf[T_CODRIVER_DOWN] = this.notes.x = 1;
  }
}

/* ───────────────────────── 造型 ───────────────────────── */

export interface CrewPalette {
  suit: RGB;
  suitShade: RGB;
  navy: RGB;
  teal: RGB;
  coral: RGB;
  black: RGB;
  carbon: RGB;
  helmet: RGB;
  visor: RGB;
  visorHi: RGB;
  strap: RGB;
  glove: RGB;
  gloveBack: RGB;
}

export function crewPalette(hero: boolean, teal: number, coral: number, base?: number): CrewPalette {
  const suit = hero ? lin(0xe8ecf0) : lin(0x2b3340);
  return {
    suit,
    suitShade: hero ? lin(0xcfd6de) : lin(0x222833),
    navy: lin(0x1c2840),
    teal: lin(teal),
    coral: lin(coral),
    black: lin(0x15171c),
    carbon: lin(0x25282e),
    helmet: hero || base === undefined ? lin(0xf3f5f7) : lin(base),
    visor: lin(0x0b0f16),
    visorHi: lin(0x31465f),
    strap: lin(0x222a3a),
    glove: lin(0x16181d),
    gloveBack: lin(0xe6eaee),
  };
}

/**
 * 袖子 / 裤子外侧的三道纵条纹：u 是绕管子一圈的位置（0 = 外侧），w 是条纹总宽（一圈的比例）。
 * 顺序：青绿、深蓝细线、红。
 */
export function sleeveStripe(pal: CrewPalette, u: number, w: number, base: RGB): RGB {
  let d = u - Math.round(u);
  d /= w;
  if (d >= -0.5 && d < -0.15) return pal.teal;
  if (d >= -0.15 && d < 0.25) return pal.navy;
  if (d >= 0.25 && d < 0.5) return pal.coral;
  return base;
}

/** 头盔（全盔，局部坐标：原点在头心，+z 朝前）。driver 决定条纹配色。 */
export function addHelmet(acc: Acc, pal: CrewPalette, at: THREE.Matrix4, part: number, driver: boolean, detail = 1): void {
  const R = 0.135;
  const S = new THREE.Vector3(0.98, 1.04, 1.1);
  const ws = Math.round(16 * detail);
  const hs = Math.round(11 * detail);
  const shell = new THREE.SphereGeometry(R, ws, hs, 0, Math.PI * 2, 0, Math.PI * 0.8);
  shell.scale(S.x, S.y, S.z);
  acc.geo(shell, pal.helmet, at, part);
  // 下沿（脖子开口）：黑色内衬圆盘。
  const lip = new THREE.CircleGeometry(R * Math.sin(Math.PI * 0.8), ws);
  lip.rotateX(Math.PI / 2);
  lip.scale(S.x, 1, S.z);
  acc.geo(lip, pal.black, at.clone().multiply(mat(V(0, R * Math.cos(Math.PI * 0.8) * S.y + 0.002, 0))), part);
  // 下巴护罩：往前下方鼓出来。
  const chin = new THREE.SphereGeometry(R * 0.72, Math.round(10 * detail), Math.round(5 * detail), 0, Math.PI * 2, Math.PI * 0.35, Math.PI * 0.65);
  chin.scale(0.92, 0.7, 0.95);
  acc.geo(chin, (p) => (p.y < -R * 0.4 ? pal.carbon : pal.helmet), at.clone().multiply(mat(V(0, -0.055, 0.045))), part, true);
  // 护目镜：深色，上沿一道天空反光。
  const visor = new THREE.SphereGeometry(R * 1.02, Math.round(14 * detail), 4, Math.PI / 2 - 0.88, 1.76, 1.22, 0.5);
  visor.scale(S.x, S.y, S.z);
  acc.geo(visor, (p) => (p.y > R * 0.24 ? pal.visorHi : pal.visor), at, part, true);
  // 条纹：把球面的极轴转到 ±x，纬线带就是一条等宽的前后向条带。
  const band = (cx: number, halfW: number, col: RGB): void => {
    const r = R * 1.012;
    const th0 = Math.acos(clamp(cx / r, -1, 1));
    const d = halfW / r;
    const g = new THREE.SphereGeometry(r, Math.round(22 * detail), 1, -2.25, 3.45, th0 - d, 2 * d);
    g.rotateZ(-Math.PI / 2);
    g.scale(S.x, S.y, S.z);
    acc.geo(g, col, at, part);
  };
  const main = driver ? pal.teal : pal.coral;
  const pin = driver ? pal.coral : pal.teal;
  band(0, 0.017, main);
  band(0.031, 0.006, pin);
  band(-0.031, 0.006, pin);
  // 后脑的小扰流和顶上的进气口。
  acc.geo(new THREE.BoxGeometry(0.11, 0.012, 0.035), pal.carbon, at.clone().multiply(mat(V(0, 0.095, -0.115), eul(-0.7, 0, 0))), part);
  acc.geo(new THREE.BoxGeometry(0.035, 0.01, 0.03), pal.carbon, at.clone().multiply(mat(V(0, R * 1.03, 0.06), eul(0.35, 0, 0))), part);
}

/** 一只简化手套（车外远看用）：黑色，手背白色护片。out = 手背朝向。 */
function addMitt(acc: Acc, pal: CrewPalette, at: THREE.Vector3, out: THREE.Vector3, part: number): void {
  const g = new THREE.SphereGeometry(0.044, 7, 5);
  g.scale(1, 0.85, 1.25);
  const q = new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), out.clone().normalize());
  acc.geo(g, (_p, n) => (n.y > 0.45 ? pal.gloveBack : pal.glove), mat(at, q), part, true);
}

/** 坐着的一个人，写进 acc，返回转动用的支点。 */
function buildSeated(acc: Acc, o: SeatedCrewOpts, x: number, driver: boolean): PersonPivots {
  const F = o.frame;
  const pal = crewPalette(o.hero, o.teal, o.coral, o.base);
  const HEAD = driver ? P_D_HEAD : P_C_HEAD;
  const BODY = driver ? P_D_BODY : P_C_BODY;
  const head = V(x, F.eye.y + 0.035, F.eye.z - 0.035);
  const shY = head.y - 0.29;
  const shZ = head.z - 0.07;
  const hip = V(x, F.hipY, F.seatZ - 0.04);
  const neck = V(x, head.y - 0.12, head.z - 0.025);
  // 低档：头盔和躯干截面少一些（约省 30%）。
  const low = visQuality() === 'low';
  const suit = pal.suit;

  /* 躯干：放样。局部原点在胯，截面沿 胯→肩 插值。 */
  const sh = V(0, shY - hip.y, shZ - hip.z);
  const ringAt = (t: number, a: number, b: number, dz = 0, e = 2.6): { c: THREE.Vector3; a: number; b: number; e: number } => ({
    c: V(0, sh.y * t, sh.z * t + dz),
    a,
    b,
    e,
  });
  const rings = [
    ringAt(0.0, 0.155, 0.115),
    ringAt(0.14, 0.15, 0.11),
    ringAt(0.22, 0.148, 0.108),
    ringAt(0.42, 0.158, 0.116, 0.008),
    ringAt(0.6, 0.172, 0.124, 0.014),
    ringAt(0.66, 0.176, 0.125, 0.015),
    ringAt(0.71, 0.179, 0.124, 0.014),
    ringAt(0.86, 0.186, 0.114, 0.006),
    ringAt(0.96, 0.15, 0.095, 0, 2.2),
    ringAt(1.02, 0.075, 0.062, 0, 2),
  ];
  const torso = loft(rings, low ? 14 : 20, true, true);
  const ty = (p: THREE.Vector3): number => p.y / sh.y;
  acc.geo(
    torso,
    (p) => {
      const t = ty(p);
      const side = Math.abs(p.x) / 0.17;
      if (t > 0.14 && t < 0.22) return pal.navy; // 腰带
      if (t > 0.6 && t < 0.66) return pal.teal; // 胸前横条
      if (t > 0.66 && t < 0.71) return pal.coral;
      if (side > 0.8 && t < 0.86) return pal.navy; // 侧片
      return suit;
    },
    mat(hip),
    BODY,
    true,
  );
  // 胯下和大腿根接一段（坐垫上），不动。
  acc.geo(new THREE.CapsuleGeometry(0.12, 0.12, 2, 10).rotateZ(Math.PI / 2).scale(1.05, 0.8, 1.1), suit, mat(hip.clone().add(V(0, 0.01, 0.06))), P_STATIC);

  /* 肩：三角肌。 */
  const shoulders: THREE.Vector3[] = [];
  for (const s of [1, -1]) {
    const c = V(x + s * 0.17, shY - 0.025, shZ);
    shoulders.push(c);
    const g = new THREE.SphereGeometry(0.078, 9, 6);
    g.scale(1.0, 0.92, 1.0);
    acc.geo(g, (p) => (p.x * s > 0.035 && p.y > -0.03 && p.y < 0.02 ? pal.teal : suit), mat(c), BODY, true);
  }

  /* HANS：脖子后的 U 形领（后面高而厚），两头压在锁骨上。 */
  {
    const pts: THREE.Vector3[] = [];
    const rad: number[] = [];
    const N = 12;
    for (let i = 0; i <= N; i++) {
      const a = -1.25 + (2.5 * i) / N; // 0 = 正后
      const back = Math.cos(a);
      pts.push(V(x + Math.sin(a) * 0.105, shY + 0.03 + back * 0.035, shZ - 0.005 - Math.cos(a) * 0.09));
      rad.push(0.018 + back * 0.016);
    }
    // 两头往前下方延伸成压在胸前的板。
    const front = (s: number): THREE.Vector3[] => [V(x + s * 0.1, shY + 0.01, shZ + 0.06), V(x + s * 0.085, shY - 0.04, shZ + 0.115)];
    const path = [...front(-1).reverse(), ...pts.slice().reverse(), ...front(1)];
    const radii = [0.014, 0.016, ...rad.slice().reverse(), 0.016, 0.014];
    acc.geo(sweep(path, radii, 7, V(0, 1, 0)), pal.carbon, undefined, BODY);
  }

  /* 安全带：从肩后翻过来，斜到胯。 */
  for (const s of [1, -1]) {
    const a = V(x + s * 0.085, shY + 0.045, shZ - 0.06);
    const b = V(x + s * 0.085, shY + 0.03, shZ + 0.12);
    const c = V(x + s * 0.05, hip.y + 0.14, hip.z + 0.14);
    for (const [p, q] of [
      [a, b],
      [b, c],
    ] as const) {
      const { m, len } = between(p, q);
      acc.geo(new THREE.BoxGeometry(0.048, len, 0.01), pal.strap, m, BODY);
    }
  }
  // 腰带（横的一根）。
  acc.geo(new THREE.BoxGeometry(0.3, 0.045, 0.012), pal.strap, mat(V(x, hip.y + 0.1, hip.z + 0.14), eul(0.25, 0, 0)), BODY);

  /* 脖子（头套）。 */
  {
    const { m, len } = between(V(x, shY + 0.01, shZ - 0.005), neck.clone().add(V(0, 0.03, 0)));
    acc.geo(new THREE.CylinderGeometry(0.048, 0.052, len, 9, 1, true), pal.carbon, m, BODY);
  }

  /* 头盔。 */
  addHelmet(acc, pal, mat(head), HEAD, driver, low ? 0.7 : 1);

  /* 手臂：上臂随上身动（BODY），前臂和手不动。袖子外侧三道纵条纹。 */
  const arm = (s: number, sh0: THREE.Vector3, elbow: THREE.Vector3, hand: THREE.Vector3, handOut: THREE.Vector3): void => {
    const out = V(s, 0.35, -0.2).normalize();
    const up = [sh0, elbow];
    const fore = [elbow, hand];
    const col = (_p: THREE.Vector3, _n: THREE.Vector3, uv: THREE.Vector2): RGB => sleeveStripe(pal, uv.x, 0.22, suit);
    const p1 = [up[0], up[0].clone().lerp(up[1], 0.5), up[1]];
    acc.geo(sweep(p1, [0.056, 0.052, 0.046], 10, out, false, true), col, undefined, BODY, true);
    const p2 = [fore[0], fore[0].clone().lerp(fore[1], 0.5), fore[0].clone().lerp(fore[1], 0.82), fore[1]];
    acc.geo(sweep(p2, [0.047, 0.044, 0.04, 0.038], 10, out, true, false), (p, n, uv) => (uv.y > p2[0].distanceTo(p2[2]) - 0.005 ? pal.navy : col(p, n, uv)), undefined, P_STATIC, true);
    // 肘：圆顶（盖住两段管子的接缝）。
    acc.geo(new THREE.SphereGeometry(0.048, 7, 5), suit, mat(elbow), P_STATIC);
    addMitt(acc, pal, hand, handOut, P_STATIC);
  };
  if (driver) {
    for (const s of [1, -1]) {
      const sh0 = V(x + s * 0.18, shY - 0.03, shZ);
      const grip = F.wheel.clone().add(V(s * 0.145, 0.035, -0.01));
      const elbow = sh0.clone().lerp(grip, 0.5).add(V(s * 0.09, -0.12, -0.02));
      arm(s, sh0, elbow, grip, V(s * 0.6, 0.3, -0.75));
    }
  } else {
    // 路书：夹在板上，捧在胸前偏低。
    const book = V(x, hip.y + 0.22, hip.z + 0.34);
    acc.geo(new THREE.BoxGeometry(0.22, 0.012, 0.16), pal.navy, mat(book, eul(-0.75, 0, 0)), P_STATIC);
    acc.geo(new THREE.BoxGeometry(0.2, 0.004, 0.145), lin(0xf4f1e6), mat(book.clone().add(V(0, 0.006, -0.004)), eul(-0.75, 0, 0)), P_STATIC);
    for (const s of [1, -1]) {
      const sh0 = V(x + s * 0.18, shY - 0.03, shZ);
      const hand = book.clone().add(V(s * 0.115, 0.0, -0.025));
      const elbow = sh0.clone().lerp(hand, 0.5).add(V(s * 0.075, -0.1, -0.08));
      arm(s, sh0, elbow, hand, V(s * 0.8, 0.5, 0.2));
    }
  }

  /* 腿：大部分藏在仪表台下，便宜做。 */
  for (const s of [1, -1]) {
    const h0 = V(x + s * 0.09, hip.y + 0.03, hip.z + 0.06);
    const knee = V(x + s * 0.11, hip.y + 0.13, hip.z + 0.45);
    const foot = V(x + s * 0.1, F.floorY + 0.07, hip.z + 0.78);
    const p = [h0, knee, foot];
    acc.geo(sweep(p, [0.072, 0.062, 0.048], 6, V(s, 0, 0)), (_pp, _n, uv) => sleeveStripe(pal, uv.x, 0.3, mix(suit, pal.suitShade, 0.4)), undefined, P_STATIC, true);
    acc.geo(new THREE.BoxGeometry(0.08, 0.07, 0.2), pal.black, mat(foot.clone().add(V(0, -0.02, 0.06))), P_STATIC);
  }

  return { neck, hip, driver };
}
