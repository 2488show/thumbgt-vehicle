/**
 * 车内视角（第一人称）驾驶舱：挂在玩家车 root 上，只在车内视角显示。
 *
 * - 仪表台、风挡下沿的黑色导流板（盖住机盖和仪表台之间的缝）、雨刮、A 柱软包、防滚架、后视镜、门板；
 * - 仪表：一块画布屏，上沿 10 颗换挡灯，左边大号挡位，中间大号数字车速（km/h）；
 * - 三辐麂皮方向盘（12 点红标），按 steer 转；
 * - 序列式换挡杆 + 液压手刹杆，都能动：换挡时杆前后摆，拉手刹时手刹杆后拉；
 * - 驾驶员双臂（两段 IK，肘部朝外下）和手套（手掌、四指、拇指）。
 *
 * 换挡动作：检测 car.engine.gear 变化。右手离开方向盘 → 握住换挡杆 → 升挡向后拉 / 降挡向前推 → 回到方向盘。
 * 伸手 0.10 s（缓入缓出，手走一条略向上、向后的弧线绕过轮圈），拉杆 0.09 s，回手 0.12 s；手的位置和杆的角度
 * 都再过一个欠阻尼弹簧，所以落位有一点过冲。连续换挡时手留在杆上，等杆回中后直接拉下一挡，不会抽搐。
 * 手离开方向盘时方向盘照常按 steer 转（左手跟着转）。
 */
import * as THREE from 'three';
import type { CarSpec } from '../core/cars';
import type { CarState } from '../core/types';
import { Batch, bodyFrame, eul, mat, type BodyFrame, type RGB } from './CarMesh';
import { buildCockpitInterior, ClusterDisplay, type Collider, CockpitEye, CockpitMirrors, cockpitSeat, RearMirror, WHEEL_R, WHEEL_T, WHEEL_TILT } from './vis/car/cockpit';
import { lin } from './toon';
import { CockpitArms } from './vis/crew/arms';
import { visQuality } from './vis/quality';

const clamp = (x: number, a: number, b: number): number => Math.min(b, Math.max(a, x));
const smoothstep = (x: number): number => {
  const t = clamp(x, 0, 1);
  return t * t * (3 - 2 * t);
};
const V = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z);

/** Timing of the shift (seconds). */
export const SHIFT = { reach: 0.1, pull: 0.09, back: 0.12, throw: 0.24 };

/** A damped spring (sub-stepped). */
class Spring {
  x = 0;
  v = 0;
  constructor(
    private readonly hz: number,
    private readonly zeta: number,
  ) {}
  step(target: number, dt: number): number {
    const w = Math.PI * 2 * this.hz;
    const n = Math.max(1, Math.ceil(dt / (1 / 240)));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      const a = w * w * (target - this.x) - 2 * this.zeta * w * this.v;
      this.v += a * h;
      this.x += this.v * h;
    }
    return this.x;
  }
  set(x: number): void {
    this.x = x;
    this.v = 0;
  }
}


/* 双臂和手套（袖子贴图、手套几何体）由 vis/crew/arms.ts 生成。 */

/**
 * 握方向盘的姿势（第七轮重新对齐）：
 * - `angle`：握点在水平辐条上方多少弧度（0.40 ≈ 23°，即 9:20 / 2:40）。原来 0.26，小指压到辐条端的加宽块。
 * - `beta`：手背朝向，在轮圈截面里从「径向朝外」往「朝车手」转多少弧度（手转到上半圈时手腕往外翻，逐渐变成 `betaTop`）。手背基本朝外（车手看到手背和小臂从外侧伸过来，
 *   和参考 v006.5 / v033 一样），四指从外侧经过前面卷到内侧，指尖从轮圈内侧露出来。原来约 0.67，腕在轮圈里侧，
 *   方向盘打到底时小臂横在仪表前面。
 * 握点在轮圈管的中心线上，手套按轮圈尺寸卷手指（vis/crew/arms.ts 的 buildGloveGeo），所以不会插进轮圈。
 */
export const GRIP = { angle: 0.4, beta: 0.35, betaTop: 0.05 };
/** 方向盘最多转多少弧度（前轮角 × 2.6 再限位）。第七轮从 1.25 收到 1.12（64°）：再多辐条会扫过挡位数字。 */
export const WHEEL_LOCK = 1.12;

/** 穿模检查（tools/test/cockpit-clip）要的几何，全部在 CockpitRig 的局部坐标（= 车身坐标）里。 */
export interface CockpitClipGeometry {
  /** 轮圈：wheelSpin → rig 的矩阵（局部 xy 是轮盘面，z 朝仪表台），中心线半径 R，管半径 T。 */
  rim: { m: THREE.Matrix4; R: number; T: number };
  /** 辐条、喇叭盖（已经乘上 wheelSpin 的矩阵，局部 → rig）。 */
  wheel: { c: Collider; m: THREE.Matrix4 }[];
  /** 仪表台、仪表罩、防滚架、门板、扶手箱等。 */
  colliders: Collider[];
  arms: ReturnType<CockpitArms['probe']>[];
  /** 挡位数字的四个角、换挡灯条的四个角。 */
  digit: THREE.Vector3[];
  leds: THREE.Vector3[];
  /** 最近一次渲染驾驶舱时的相机（局部矩阵、视场角、宽高比）；还没渲染过是 null。 */
  cam: { m: THREE.Matrix4; fov: number; aspect: number } | null;
  /** 后视镜现在用的是哪套摆位（竖屏 = true），镜面中心和宽高。 */
  portrait: boolean;
  mirror: { center: THREE.Vector3; width: number; height: number };
  /** 换挡：右手离开方向盘的程度 0..1、换挡杆角度。 */
  reach: number;
  lever: number;
  steer: number;
}

export class CockpitRig {
  readonly group = new THREE.Group();
  /** 车内机位眼点（竖屏）；`eyeLocal.wide` 是横屏眼点。 */
  readonly eyeLocal = new CockpitEye();
  /** 车身框架（眼点、方向盘已经换成 cockpitSeat 推出来的），穿模检查算构图用。 */
  readonly frame: BodyFrame;

  private readonly wheelSpin = new THREE.Group();
  private readonly gripL = new THREE.Object3D();
  private readonly gripR = new THREE.Object3D();
  private readonly lever = new THREE.Group();
  private readonly knob = new THREE.Object3D();
  private readonly hbLever = new THREE.Group();

  private readonly arm: { shoulder: THREE.Vector3; side: number }[] = [];
  private readonly arms: CockpitArms;

  private readonly cluster: ClusterDisplay;
  private readonly mirrors: CockpitMirrors;
  private readonly rearMirror: RearMirror;
  private readonly colliders: Collider[];
  private readonly wheelColliders: Collider[];
  /** 最近一次渲染驾驶舱用的相机（主画面；镜子渲染时驾驶舱是藏起来的）。 */
  private lastCam: THREE.PerspectiveCamera | null = null;
  /** 测试用：活着的驾驶舱（浏览器里挂在 window.__cockpitRigs，截图脚本靠它摆姿势）。 */
  static readonly instances = new Set<CockpitRig>();
  private clusterAge = 1;

  private readonly disposables: { dispose(): void }[] = [];
  private steerSmooth = 0;

  // Shift state.
  private lastGear = Number.NaN;
  private readonly queue: number[] = [];
  private reachLin = 0;
  private reachTarget = 0;
  private pullT = -1;
  private pullDir = 0;
  private readonly reachSpring = new Spring(7.5, 0.55);
  private readonly leverSpring = new Spring(13, 0.42);
  private readonly hbSpring = new Spring(9, 0.6);
  /** Shifts animated so far (for tests). */
  shifts = 0;
  /** Revs near the limiter in a gear that can still go up: the hand goes to the lever ahead of the shift. */
  private anticipate = 0;
  private hover = 0;
  private hoverBlocked = false;
  private readonly topGear: number;

  constructor(spec: CarSpec) {
    // 车内机位（⑤）：眼点和方向盘从 BodyFrame 的风挡位置推出来（vis/car/cockpit.ts 的 cockpitSeat），
    // 换成这两个字段后，仪表台、方向盘、肩点（手臂按 F.eye / F.wheel 摆）都跟着走。
    const F: BodyFrame = { ...bodyFrame(spec), ...cockpitSeat(bodyFrame(spec)) };
    this.frame = F;
    this.topGear = spec.gearbox.ratios.length;
    const hw = spec.width * 0.5;
    const cowlZ = F.cowlZ;
    const hoodTop = F.hoodTop;
    const roofTop = F.roofTop;
    const dashTopY = hoodTop - 0.015;
    const wheelX = F.wheel.x;
    const wheelY = F.wheel.y;
    const wheelZ = F.wheel.z;
    this.eyeLocal.copy(F.eye);
    this.eyeLocal.wide.copy((F.eye as CockpitEye).wide);

    const track = <T extends { dispose(): void }>(x: T): T => {
      this.disposables.push(x);
      return x;
    };
    // 仪表台、仪表、方向盘、换挡杆、手刹、防滚架、镜子、门板：③ 车包的 vis/car/cockpit.ts。
    const interior = buildCockpitInterior(spec, F, { group: this.group, wheelSpin: this.wheelSpin, lever: this.lever, knob: this.knob, hbLever: this.hbLever, track });
    this.cluster = interior.cluster;
    this.mirrors = interior.mirrors;
    this.rearMirror = interior.rearMirror;
    this.colliders = interior.colliders;
    this.wheelColliders = interior.wheelColliders;
    const wheelMount = new THREE.Group();
    wheelMount.position.set(wheelX, wheelY, wheelZ);
    wheelMount.rotation.x = WHEEL_TILT;
    this.group.add(wheelMount);
    wheelMount.add(this.wheelSpin);
    const wR = WHEEL_R;
    // 握点：轮圈管中心线上，水平辐条上方 GRIP.angle。
    this.gripL.position.set(wR * Math.cos(GRIP.angle), wR * Math.sin(GRIP.angle), 0);
    this.gripR.position.set(-wR * Math.cos(GRIP.angle), wR * Math.sin(GRIP.angle), 0);
    this.wheelSpin.add(this.gripL, this.gripR);

    /* ── 6. 双臂和手套（vis/crew/arms.ts），两条胳膊 + 两只手套一个网格 ── */
    this.arms = new CockpitArms({ teal: 0x18a6a4, coral: 0xe84630, detail: visQuality() === 'low' ? 0.6 : 1, grip: { rimR: WHEEL_R, rimT: WHEEL_T, beta: GRIP.beta } });
    track(this.arms);
    this.group.add(this.arms.mesh);
    // 记下主画面的相机：横竖屏切后视镜的摆位、穿模检查算屏幕遮挡都要用。
    this.arms.mesh.onBeforeRender = (_r, _s, cam) => {
      const c = cam as THREE.PerspectiveCamera;
      if (!c.isPerspectiveCamera) return;
      this.lastCam = c;
      this.rearMirror.setPortrait(c.aspect < 1);
    };
    CockpitRig.instances.add(this);
    if (typeof window !== 'undefined') (window as unknown as { __cockpitRigs?: Set<CockpitRig> }).__cockpitRigs = CockpitRig.instances;
    // 肩点：眼下 0.30 m（第七轮从 0.36 抬高：手转到上半圈时小臂不再从下往上横在仪表前面）。
    for (const side of [1, -1]) this.arm.push({ side, shoulder: V(wheelX + side * 0.23, F.eye.y - 0.3, F.eye.z - 0.02) });

    this.drawCluster(4, 118, 0.72);
  }

  private drawCluster(gear: number, kmh: number, rpmRatio: number): void {
    this.cluster.draw(gear, kmh, rpmRatio);
  }

  /**
   * 后视镜和侧视镜的实时画面（低分辨率渲染到纹理，两面镜子轮流更新；画质 low 时什么都不做）。
   * 每帧在主画面渲染之前调用一次；车内视角没开时直接返回。
   */
  renderMirrors(renderer: THREE.WebGLRenderer, scene: THREE.Scene): void {
    if (!this.group.visible) return;
    this.mirrors.render(renderer, scene, this.group);
  }

  /** 性能记录：上一次镜子渲染的绘制次数和三角形数。 */
  get mirrorStats(): { calls: number; triangles: number } {
    return this.mirrors.stats;
  }

  setVisible(on: boolean): void {
    if (on && !this.group.visible) {
      // Coming back to the cockpit: gears changed while hidden are not replayed.
      this.lastGear = Number.NaN;
      this.queue.length = 0;
    }
    this.mirrors.setInside(on, this.group.parent);
    this.group.visible = on;
  }

  /** Test hook: start a shift now (+1 up, −1 down), as if the gear had changed. */
  debugShift(dir: number): void {
    this.queue.push(dir > 0 ? 1 : -1);
  }

  /** Test hook: where the shift is: 0..1 reach of the right hand towards the lever, and the lever angle. */
  get shiftState(): { reach: number; lever: number; queue: number } {
    return { reach: this.reachSpring.x, lever: this.leverSpring.x, queue: this.queue.length };
  }

  update(car: CarState, dt: number): void {
    if (!this.group.visible) return;
    const step = Math.min(Math.max(dt || 0.016, 0), 0.1);
    const eng = car.engine;
    const rpmRatio = clamp(eng.rpm / Math.max(1000, eng.maxRpm), 0, 1.05);
    const kmh = Math.round(car.speedAbs * 3.6);
    // The screen refreshes at ~15 Hz (like a real logger display), at once on a gear change.
    this.clusterAge += step;
    const gearChanged = eng.gear !== this.lastGear;
    if (this.clusterAge >= 1 / 15 || gearChanged) {
      this.clusterAge = 0;
      this.drawCluster(eng.gear, kmh, rpmRatio);
    }

    /* Gear changes → the right hand goes to the lever. */
    if (gearChanged) {
      if (!Number.isNaN(this.lastGear)) {
        const dir = Math.sign(eng.gear - this.lastGear);
        if (dir !== 0 && this.queue.length < 3) this.queue.push(dir);
      }
      this.lastGear = eng.gear;
    }
    if (this.pullT >= 0) {
      this.pullT += step;
      if (this.pullT >= SHIFT.pull) this.pullT = -1;
    }
    // Anticipation: an upshift is coming (revs high, throttle on, not top gear) → reach for the lever now, so the
    // pull lands with the gear change rather than a tenth of a second after it. Never hovers for long.
    const throttle = (eng as { throttle?: number }).throttle ?? 1;
    const near = eng.gear >= 1 && eng.gear < this.topGear && rpmRatio > 0.93 && throttle > 0.5;
    if (!near && rpmRatio < 0.85) this.hoverBlocked = false;
    if (near && !this.hoverBlocked && this.queue.length === 0 && this.pullT < 0) this.anticipate = 0.25;
    this.anticipate = Math.max(0, this.anticipate - step);
    this.hover = this.anticipate > 0 && this.queue.length === 0 ? this.hover + step : 0;
    if (this.hover > 1.2) {
      this.hoverBlocked = true;
      this.anticipate = 0;
    }
    if (this.pullT < 0) {
      if (this.queue.length > 0) {
        this.reachTarget = 1;
        // Hand on the knob and the lever back in the middle: pull the next one.
        if (this.reachLin >= 1 && this.reachSpring.x > 0.9 && Math.abs(this.leverSpring.x) < 0.07) {
          this.pullDir = this.queue.shift() ?? 0;
          this.pullT = 0;
          this.shifts++;
        }
      } else this.reachTarget = this.anticipate > 0 ? 1 : 0;
    }
    const rate = this.reachTarget > this.reachLin ? 1 / SHIFT.reach : 1 / SHIFT.back;
    this.reachLin = clamp(this.reachLin + Math.sign(this.reachTarget - this.reachLin) * rate * step, 0, 1);
    const reach = this.reachSpring.step(smoothstep(this.reachLin), step);
    // Up = pull back towards the driver (−z), down = push forward; sequential levers spring back to the middle.
    const leverTarget = this.pullT >= 0 ? -this.pullDir * SHIFT.throw : 0;
    this.lever.rotation.x = this.leverSpring.step(leverTarget, step);
    this.hbLever.rotation.x = this.hbSpring.step(eng.handbrake ? -0.45 : 0, step);

    // Steering wheel turns with the front wheels (hands follow it).
    const targetWheelRot = clamp(-(car.wheels[0]?.steerAngle ?? 0) * 2.6, -WHEEL_LOCK, WHEEL_LOCK);
    this.steerSmooth += (targetWheelRot - this.steerSmooth) * Math.min(1, step * 16);
    this.rearMirror.setPortrait(this.portraitNow());
    this.pose(reach);
  }

  /** 横竖屏：看上一次渲染驾驶舱的相机；还没渲染过就看窗口。 */
  private portraitNow(): boolean {
    if (this.lastCam) return this.lastCam.aspect < 1;
    return typeof window !== 'undefined' ? window.innerHeight > window.innerWidth : false;
  }

  /** 按现在的方向盘角度、右手伸向换挡杆的程度摆方向盘、换挡杆、两条胳膊。 */
  private pose(reach: number): void {
    this.wheelSpin.rotation.z = this.steerSmooth;

    this.group.updateMatrixWorld(true);
    _inv.copy(this.group.matrixWorld).invert();
    _wheelC.setFromMatrixPosition(this.wheelSpin.matrixWorld).applyMatrix4(_inv);
    for (const a of this.arm) {
      const left = a.side > 0;
      // Where the hand wants to be: on the rim, or (right hand) on the shift knob, blended along an arc.
      _gripW.setFromMatrixPosition((left ? this.gripL : this.gripR).matrixWorld).applyMatrix4(_inv);
      // 手在上半圈时手腕往外翻（小臂从外侧过来，不横在仪表前面）：β 从 GRIP.beta 渐变到 GRIP.betaTop。
      _gripC.copy(_gripW).sub(_wheelC);
      const hi = smoothstep((_gripC.y / WHEEL_R - 0.3) / 0.6);
      wheelHandBasis(this.wheelSpin, _inv, a.side, GRIP.beta + (GRIP.betaTop - GRIP.beta) * hi, _qWheel);
      let r = 0;
      if (!left) {
        r = clamp(reach, -0.1, 1.1);
        _knob.setFromMatrixPosition(this.knob.matrixWorld).applyMatrix4(_inv);
        _grip.lerpVectors(_gripW, _knob, r);
        // 离开方向盘分三段（返回时倒过来）：先在原地张开手指（0–0.1），再顺着手背方向抬离轮圈 4 cm（0.1–0.25），
        // 然后沿一条往车手这边弯的弧线到杆上，快到杆时再握拢。手指只在贴着轮圈不动的时候开合，所以不会穿过轮圈。
        const rc = clamp(r, 0, 1);
        const go = smoothstep((rc - 0.25) / 0.75);
        _grip.lerpVectors(_gripW, _knob, go);
        _lift.set(0, 1, 0).applyQuaternion(_qWheel);
        _grip.addScaledVector(_lift, 0.04 * smoothstep((rc - 0.1) / 0.15) * (1 - smoothstep((rc - 0.6) / 0.3)));
        // 弧线往外鼓（离方向盘中心越来越远的方向），手从轮圈外面绕过去，不从方向盘中间、仪表前面横穿。
        const arc = Math.sin(Math.PI * go);
        _gripC.subVectors(_grip, _wheelC).setZ(0);
        if (_gripC.lengthSq() > 1e-6) _grip.addScaledVector(_gripC.normalize(), arc * 0.07);
        _grip.y += arc * 0.02;
        _grip.z -= arc * 0.08;
        // Lever grip: knuckles forward-up, back of the hand outwards.
        _m.makeBasis(_bx.set(0, 0, -1), _by.set(-1, 0.25, 0).normalize(), _bz.set(-0.1, 0.55, 0.83).normalize());
        _bx.crossVectors(_by, _bz).normalize();
        _by.crossVectors(_bz, _bx).normalize();
        _m.makeBasis(_bx, _by, _bz);
        _qLever.setFromRotationMatrix(_m);
        _qHand.slerpQuaternions(_qWheel, _qLever, go);
      } else {
        _grip.copy(_gripW);
        _qHand.copy(_qWheel);
      }
      // Wrist behind the knuckles, on the back-of-hand side of the rim.
      _wrist.copy(this.arms.wrist).applyQuaternion(_qHand).add(_grip);
      // Two-bone IK, elbow out and down；手转到上半圈时手肘往外抬（小臂从侧面过来，不横在仪表前面）。
      _gripC.copy(_grip).sub(_wheelC);
      const up = clamp(_gripC.y / WHEEL_R, 0, 1);
      // 左手肘抬得少一点：左边有防滚架前腿（A 柱），抬高了会撞上去。
      _pole.set(a.side * 0.7, -1 + (left ? 0.6 : 1.15) * smoothstep((up - 0.3) / 0.6), -0.15);
      solveIK(a.shoulder, _wrist, 0.3, 0.29, _pole, _elbow);
      // 换挡：手离开方向盘时先张开手指（不然卷着的手指会穿过轮圈），落到换挡杆上再握回去。
      const open = left ? 0 : smoothstep(r / 0.1) * (1 - smoothstep((r - 0.8) / 0.2));
      this.arms.setArm(left ? 0 : 1, a.shoulder, _elbow, _wrist, _grip, _qHand, open);
    }
    this.arms.commit();
  }

  /* ───────────── 测试用（tools/test/cockpit-clip）───────────── */

  /** 现在的姿势（方向盘角度、右手伸向换挡杆的程度、换挡杆角度），截图脚本用 debugSetPose 原样摆回来。 */
  get debugPoseState(): { steer: number; reach: number; lever: number } {
    return { steer: this.steerSmooth, reach: this.reachSpring.x, lever: this.leverSpring.x };
  }

  /** 直接摆一个姿势（不走弹簧和换挡计时）。 */
  debugSetPose(p: { steer: number; reach: number; lever: number }): void {
    this.steerSmooth = p.steer;
    this.reachSpring.set(p.reach);
    this.reachLin = clamp(p.reach, 0, 1);
    this.leverSpring.set(p.lever);
    this.lever.rotation.x = p.lever;
    this.pose(p.reach);
  }

  /** 无头测试没有渲染：直接告诉驾驶舱主画面用的是哪个相机（横竖屏、穿模检查的屏幕遮挡都按它算）。 */
  debugSetCamera(cam: THREE.PerspectiveCamera): void {
    this.lastCam = cam;
    this.rearMirror.setPortrait(cam.aspect < 1);
  }

  /** 穿模检查要的全部几何（CockpitRig 局部坐标）。`cam` 不给就用最近一次渲染驾驶舱的相机。 */
  clipGeometry(cam?: THREE.PerspectiveCamera): CockpitClipGeometry {
    this.group.updateMatrixWorld(true);
    _inv.copy(this.group.matrixWorld).invert();
    const local = (o: THREE.Object3D): THREE.Matrix4 => new THREE.Matrix4().multiplyMatrices(_inv, o.matrixWorld);
    const spin = local(this.wheelSpin);
    const c = cam ?? this.lastCam;
    if (c) c.updateMatrixWorld(true);
    const cl = local(this.cluster.group);
    return {
      rim: { m: spin, R: WHEEL_R, T: WHEEL_T },
      wheel: this.wheelColliders.map((w) => ({ c: w, m: spin })),
      colliders: this.colliders,
      arms: [this.arms.probe(0), this.arms.probe(1)],
      digit: ClusterDisplay.DIGIT.map((p) => p.clone().applyMatrix4(cl)),
      leds: ClusterDisplay.LEDS.map((p) => p.clone().applyMatrix4(cl)),
      cam: c ? { m: local(c), fov: c.fov, aspect: c.aspect } : null,
      portrait: c ? c.aspect < 1 : this.portraitNow(),
      mirror: this.rearMirror.current,
      reach: this.reachSpring.x,
      lever: this.leverSpring.x,
      steer: this.steerSmooth,
    };
  }

  dispose(): void {
    CockpitRig.instances.delete(this);
    this.mirrors.dispose();
    for (const d of this.disposables) d.dispose();
  }
}

/**
 * 握方向盘的手的朝向（② 人）：手的局部 x 沿轮圈、y = 手背、z = 指节。
 * 手背朝外、朝后（车手视角看到的是手背护片），指节越过轮圈前沿，四指绕到轮圈内侧；拇指在上（靠近辐条）。
 */
function wheelHandBasis(spin: THREE.Object3D, inv: THREE.Matrix4, side: number, beta: number, out: THREE.Quaternion): void {
  // Rim frame in rig space: spin's local axes.
  _m.extractRotation(spin.matrixWorld);
  _m2.extractRotation(inv);
  _m.premultiply(_m2);
  // Local: +x left along the spokes, +y up the wheel, +z out of the wheel face towards the dash.
  _ax.set(1, 0, 0).applyMatrix4(_m);
  _ay.set(0, 1, 0).applyMatrix4(_m);
  _az.set(0, 0, 1).applyMatrix4(_m);
  // 握点：径向朝外、沿轮圈向上。
  const ca = Math.cos(GRIP.angle);
  const sa = Math.sin(GRIP.angle);
  _bz.copy(_ax).multiplyScalar(side * ca).addScaledVector(_ay, sa); // 径向（暂存）
  _by.copy(_bz).multiplyScalar(Math.cos(beta)).addScaledVector(_az, -Math.sin(beta)).normalize(); // 手背：朝外、朝车手
  _bx.copy(_ax).multiplyScalar(side * sa).addScaledVector(_ay, -ca).multiplyScalar(side); // = −side × 沿轮圈向上
  _bx.addScaledVector(_by, -_bx.dot(_by)).normalize();
  _bz.crossVectors(_bx, _by).normalize();
  _m3.makeBasis(_bx, _by, _bz);
  out.setFromRotationMatrix(_m3);
}

/** Two-bone IK: elbow for a shoulder→target reach with the given bone lengths, bent towards `pole`. */
function solveIK(s: THREE.Vector3, t: THREE.Vector3, l1: number, l2: number, pole: THREE.Vector3, out: THREE.Vector3): void {
  _d.subVectors(t, s);
  let d = _d.length();
  if (d < 1e-5) {
    out.copy(s);
    return;
  }
  _d.multiplyScalar(1 / d);
  d = clamp(d, Math.abs(l1 - l2) + 1e-3, l1 + l2 - 1e-3);
  const a = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
  _p.copy(pole).addScaledVector(_d, -pole.dot(_d));
  if (_p.lengthSq() < 1e-8) _p.set(0, -1, 0);
  _p.normalize();
  out.copy(s).addScaledVector(_d, a).addScaledVector(_p, h);
}

const _dir = new THREE.Vector3();
const _upY = new THREE.Vector3(0, 1, 0);
const _inv = new THREE.Matrix4();
const _m = new THREE.Matrix4();
const _m2 = new THREE.Matrix4();
const _m3 = new THREE.Matrix4();
const _grip = new THREE.Vector3();
const _gripW = new THREE.Vector3();
const _knob = new THREE.Vector3();
const _wrist = new THREE.Vector3();
const _elbow = new THREE.Vector3();
const _pole = new THREE.Vector3();
const _d = new THREE.Vector3();
const _p = new THREE.Vector3();
const _ax = new THREE.Vector3();
const _ay = new THREE.Vector3();
const _az = new THREE.Vector3();
const _bx = new THREE.Vector3();
const _by = new THREE.Vector3();
const _bz = new THREE.Vector3();
const _qWheel = new THREE.Quaternion();
const _qLever = new THREE.Quaternion();
const _qHand = new THREE.Quaternion();
const _lift = new THREE.Vector3();
const _wheelC = new THREE.Vector3();
const _gripC = new THREE.Vector3();
