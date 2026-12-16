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
import { Batch, bodyFrame, eul, mat, type RGB } from './CarMesh';
import { buildCockpitInterior, ClusterDisplay, CockpitMirrors, WHEEL_R } from './vis/car/cockpit';
import { lin } from './toon';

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

function placeSpan(mesh: THREE.Object3D, a: THREE.Vector3, b: THREE.Vector3): void {
  _dir.subVectors(b, a);
  const len = _dir.length();
  mesh.position.addVectors(a, b).multiplyScalar(0.5);
  if (len > 1e-5) mesh.quaternion.setFromUnitVectors(_upY, _dir.multiplyScalar(1 / len));
  mesh.scale.set(1, Math.max(1e-4, len), 1);
}

/** Fire-suit sleeve: white with teal / dark / coral stripes along it and a seam. */
function makeSleeveTex(): THREE.CanvasTexture {
  const cv = document.createElement('canvas');
  cv.width = 256;
  cv.height = 128;
  const g = cv.getContext('2d') as CanvasRenderingContext2D;
  g.fillStyle = '#e8ecf1';
  g.fillRect(0, 0, 256, 128);
  g.fillStyle = 'rgba(20, 26, 36, 0.07)';
  for (let y = 10; y < 128; y += 22) g.fillRect(0, y, 256, 3);
  g.fillStyle = '#18a6a4';
  g.fillRect(104, 0, 26, 128);
  g.fillStyle = '#181c22';
  g.fillRect(130, 0, 8, 128);
  g.fillStyle = '#e84630';
  g.fillRect(138, 0, 18, 128);
  g.fillStyle = 'rgba(20, 26, 36, 0.25)';
  g.fillRect(0, 0, 3, 128);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** A gloved hand, one geometry: palm, four curled fingers, thumb, cuff with a coral strap. Local +z = knuckles, +y = back of the hand. */
function buildGlove(side: number): THREE.BufferGeometry {
  const b = new Batch();
  const black: RGB = lin(0x16181d);
  const grey: RGB = lin(0x2c3038);
  b.geo(new THREE.CapsuleGeometry(0.03, 0.035, 2, 8), black, mat(V(0, 0, -0.005), eul(Math.PI / 2, 0, 0), V(1.45, 1, 0.75)));
  // Back-of-hand panel.
  b.geo(new THREE.BoxGeometry(0.06, 0.008, 0.05), grey, mat(V(0, 0.022, 0)));
  // Fingers: two segments each, curled down round the rim / knob.
  for (let k = 0; k < 4; k++) {
    const x = (k - 1.5) * 0.019;
    const a = V(x, 0.008, 0.035);
    const m = V(x, 0.0, 0.065);
    const t = V(x, -0.03, 0.075);
    for (const [p, q] of [
      [a, m],
      [m, t],
    ] as const) {
      const d = new THREE.Vector3().subVectors(q, p);
      const len = d.length();
      const qq = new THREE.Quaternion().setFromUnitVectors(_upY, d.normalize());
      b.geo(new THREE.CapsuleGeometry(0.0085, len, 2, 6), black, mat(p.clone().add(q).multiplyScalar(0.5), qq));
    }
  }
  // Thumb, on the inside of the hand (towards the other hand).
  {
    const p = V(-side * 0.035, -0.008, 0.005);
    const q = V(-side * 0.03, -0.028, 0.045);
    const d = new THREE.Vector3().subVectors(q, p);
    b.geo(new THREE.CapsuleGeometry(0.01, d.length(), 2, 6), black, mat(p.clone().add(q).multiplyScalar(0.5), new THREE.Quaternion().setFromUnitVectors(_upY, d.normalize())));
  }
  // Cuff and strap.
  b.geo(new THREE.CylinderGeometry(0.034, 0.031, 0.05, 10), black, mat(V(0, 0, -0.05), eul(Math.PI / 2, 0, 0)));
  b.geo(new THREE.BoxGeometry(0.066, 0.012, 0.016), lin(0xe84630), mat(V(0, 0.024, -0.045)));
  b.geo(new THREE.BoxGeometry(0.02, 0.004, 0.02), lin(0xe6ecf2), mat(V(0, 0.027, 0.01)));
  return b.build();
}

export class CockpitRig {
  readonly group = new THREE.Group();
  readonly eyeLocal = new THREE.Vector3();

  private readonly wheelSpin = new THREE.Group();
  private readonly gripL = new THREE.Object3D();
  private readonly gripR = new THREE.Object3D();
  private readonly lever = new THREE.Group();
  private readonly knob = new THREE.Object3D();
  private readonly hbLever = new THREE.Group();

  private readonly arm: { upper: THREE.Mesh; fore: THREE.Mesh; elbow: THREE.Mesh; glove: THREE.Mesh; shoulder: THREE.Vector3; side: number }[] = [];

  private readonly cluster: ClusterDisplay;
  private readonly mirrors: CockpitMirrors;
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
    const F = bodyFrame(spec);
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

    const track = <T extends { dispose(): void }>(x: T): T => {
      this.disposables.push(x);
      return x;
    };
    // 仪表台、仪表、方向盘、换挡杆、手刹、防滚架、镜子、门板：③ 车包的 vis/car/cockpit.ts。
    const interior = buildCockpitInterior(spec, F, { group: this.group, wheelSpin: this.wheelSpin, lever: this.lever, knob: this.knob, hbLever: this.hbLever, track });
    this.cluster = interior.cluster;
    this.mirrors = interior.mirrors;
    const wheelMount = new THREE.Group();
    wheelMount.position.set(wheelX, wheelY, wheelZ);
    wheelMount.rotation.x = 0.22;
    this.group.add(wheelMount);
    wheelMount.add(this.wheelSpin);
    const wR = WHEEL_R;
    // Grips at a quarter to three (slightly above the spokes).
    this.gripL.position.set(wR * 0.97, 0.04, -0.004);
    this.gripR.position.set(-wR * 0.97, 0.04, -0.004);
    this.wheelSpin.add(this.gripL, this.gripR);

    /* ── 6. Arms and gloves ── */
    const sleeveTex = track(makeSleeveTex());
    const sleeveMat = track(new THREE.MeshStandardMaterial({ map: sleeveTex, roughness: 0.8, metalness: 0.03 }));
    const gloveMat = track(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0.06 }));
    const upperGeo = track(new THREE.CylinderGeometry(0.046, 0.054, 1, 14, 1, true));
    const foreGeo = track(new THREE.CylinderGeometry(0.036, 0.046, 1, 14, 1, true));
    const elbowGeo = track(new THREE.SphereGeometry(0.047, 12, 8));
    for (const side of [1, -1]) {
      const upper = new THREE.Mesh(upperGeo, sleeveMat);
      const fore = new THREE.Mesh(foreGeo, sleeveMat);
      const elbow = new THREE.Mesh(elbowGeo, sleeveMat);
      const glove = new THREE.Mesh(track(buildGlove(side)), gloveMat);
      this.group.add(upper, fore, elbow, glove);
      this.arm.push({ upper, fore, elbow, glove, side, shoulder: V(wheelX + side * 0.22, F.eye.y - 0.34, F.eye.z + 0.0) });
    }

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
    const targetWheelRot = clamp(-(car.wheels[0]?.steerAngle ?? 0) * 2.6, -1.25, 1.25);
    this.steerSmooth += (targetWheelRot - this.steerSmooth) * Math.min(1, step * 16);
    this.wheelSpin.rotation.z = this.steerSmooth;

    this.group.updateMatrixWorld(true);
    _inv.copy(this.group.matrixWorld).invert();
    for (const a of this.arm) {
      const left = a.side > 0;
      // Where the hand wants to be: on the rim, or (right hand) on the shift knob, blended along an arc.
      _gripW.setFromMatrixPosition((left ? this.gripL : this.gripR).matrixWorld).applyMatrix4(_inv);
      wheelHandBasis(this.wheelSpin, _inv, a.side, _qWheel);
      let r = 0;
      if (!left) {
        r = clamp(reach, -0.1, 1.1);
        _knob.setFromMatrixPosition(this.knob.matrixWorld).applyMatrix4(_inv);
        _grip.lerpVectors(_gripW, _knob, r);
        const arc = Math.sin(Math.PI * clamp(r, 0, 1));
        _grip.y += arc * 0.07;
        _grip.z -= arc * 0.06;
        // Lever grip: knuckles forward-up, back of the hand outwards.
        _m.makeBasis(_bx.set(0, 0, -1), _by.set(-1, 0.25, 0).normalize(), _bz.set(-0.1, 0.55, 0.83).normalize());
        _bx.crossVectors(_by, _bz).normalize();
        _by.crossVectors(_bz, _bx).normalize();
        _m.makeBasis(_bx, _by, _bz);
        _qLever.setFromRotationMatrix(_m);
        _qHand.slerpQuaternions(_qWheel, _qLever, clamp(r, 0, 1));
      } else {
        _grip.copy(_gripW);
        _qHand.copy(_qWheel);
      }
      a.glove.position.copy(_grip);
      a.glove.quaternion.copy(_qHand);
      // Wrist a little behind the knuckles.
      _wrist.set(0, 0, -0.075).applyQuaternion(_qHand).add(_grip);
      // Two-bone IK, elbow out and down.
      _pole.set(a.side * 0.9, -1, -0.15);
      solveIK(a.shoulder, _wrist, 0.3, 0.29, _pole, _elbow);
      placeSpan(a.upper, a.shoulder, _elbow);
      placeSpan(a.fore, _elbow, _wrist);
      a.elbow.position.copy(_elbow);
    }
  }

  dispose(): void {
    this.mirrors.dispose();
    for (const d of this.disposables) d.dispose();
  }
}

/** Orientation of a hand gripping the rim at its grip object: knuckles round the rim, back of the hand outwards. */
function wheelHandBasis(spin: THREE.Object3D, inv: THREE.Matrix4, side: number, out: THREE.Quaternion): void {
  // Rim frame in rig space: spin's local axes.
  _m.extractRotation(spin.matrixWorld);
  _m2.extractRotation(inv);
  _m.premultiply(_m2);
  // Local: +x left along the spokes, +y up the wheel, +z out of the wheel face towards the dash.
  _ax.set(1, 0, 0).applyMatrix4(_m);
  _ay.set(0, 1, 0).applyMatrix4(_m);
  _az.set(0, 0, 1).applyMatrix4(_m);
  // Knuckles point up the rim and a little forward; the back of the hand faces out and back.
  _bz.copy(_ay).multiplyScalar(0.75).addScaledVector(_az, 0.66).normalize();
  _by.copy(_ax).multiplyScalar(side).addScaledVector(_az, -0.35).normalize();
  _bx.crossVectors(_by, _bz).normalize();
  _by.crossVectors(_bz, _bx).normalize();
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
