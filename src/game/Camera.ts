/**
 * [丙] The cameras: the low chase camera in a race, the sweep before the start, the orbit after the finish and the
 * turntable in the garage. Moved out of Game.ts; Game only calls in.
 *
 * Speed is sold here, not by running the clock fast. Every event has its own move, and every move is a damped spring
 * (never a jump, never a random per-frame shake) so nothing reads as a dropped frame:
 * - accelerating: the camera sinks, drops back and the view opens (the car pulls away);
 * - braking: it rides up over the tail, closes in, the view narrows and tips a little forward;
 * - a gear going in: a short check towards the car and a bob, a small roll wobble on a downshift;
 * - the push out of a slide: the view punches open, the car leaps away, the picture flashes (a perfect one more);
 * - cruising fast: a faint road buzz, the view a little wider, speed lines and things rushing past at the roadside.
 * All amounts are the `CAM` numbers below (tuned from the `camera.*` sliders).
 *
 * The camera is kept inside the road corridor on every course (not through a rail or into the trees) and follows
 * the ground on a spring: it rises with a crest and settles after a landing, but body bounce does not shake it.
 */
import * as THREE from 'three';
import type { CarState } from '../core/types';
import type { TrackSpline } from '../core/track/TrackSpline';

const DEG = Math.PI / 180;

/**
 * 车内机位的基准构图（⑤ 机位包，对着参考帧 v006.5 / v033 / v036 / v042 调的）。
 * - fov：竖直视场角（度）；fovSpeed：车速到顶时再加多少度。
 *   竖屏 92°（水平约 51°）：略抬头平视，方向盘和仪表落在画面下三分之一，风挡框住路面和远景；
 *   横屏 60°（水平约 102°，参考视频的视角）：车顶内衬和后视镜在上沿，左边侧视镜整只露出来，方向盘只占画面宽的四分之一。
 * - pitch：基准低头角（度，负 = 往下看）；yaw：往车中线（右）偏多少度，后视镜落在右上角。
 * - dyn：看弯、加减速俯仰、提速时视场角这些动态的幅度倍数（视场越窄，同样的转动在画面里越大，所以横屏缩一点）。
 */
export const COCKPIT_VIEW = {
  portrait: { fov: 92, fovSpeed: 3.5, pitch: 2.5, yaw: 2, dyn: 1 },
  landscape: { fov: 60, fovSpeed: 2.5, pitch: -6, yaw: 1.5, dyn: 0.7 },
};

/** Tunable amounts (1 = as designed). Written by the `camera.*` sliders through `Camera.set`. */
export const CAM = {
  dist: 1,
  height: 1,
  fov: 1,
  /** How much the camera follows the direction of travel rather than where the car points (1 = fully). */
  slide: 1,
  blur: 1,
  /** Accelerating and braking moves. */
  kick: 1,
  /** Gear-change jolt. */
  shift: 1,
  /** Exit-push punch and flash. */
  boost: 1,
  /** [视] Jumps: how far the camera floats back and up in the air, and the slam on landing. */
  air: 1,
  /** Lean into corners. */
  roll: 1,
  /** Road buzz at high speed. */
  buzz: 1,
  /** How quickly the camera follows the ground up and down (Hz). Lower = smoother over bumps, higher = closer. */
  vert: 2.4,
  /** Speed lines at the edge of the frame. */
  lines: 1,
  /** Streaks rushing past at the roadside. */
  near: 1,
};
export type CamKey = keyof typeof CAM;

/** What the camera drives in the picture (Post and Fx implement these). */
export interface CamPost {
  blur: number;
  flash: number;
  /** [视] 0..1 colour fringe at the edges (the push of a boost strip), optional. */
  aberr?: number;
}
export interface CamFx {
  shake: number;
}

const clamp = (x: number, a: number, b: number): number => Math.min(b, Math.max(a, x));
const smooth = (a: number, b: number, x: number): number => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const wrapPi = (a: number): number => {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
};
export const yawOf = (q: { w: number; x: number; y: number; z: number }): number => Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x));
/** Frame-rate independent easing factor. */
const ease = (rate: number, dt: number): number => 1 - Math.exp(-dt * rate);

/** A damped spring: x chases a target, an impulse kicks v. Sub-stepped so a long frame cannot blow it up. */
class Spring {
  x = 0;
  v = 0;
  constructor(
    private readonly hz: number,
    private readonly zeta: number,
  ) {}
  /** The output, eased once more so a kick (a jump in velocity) does not become a jolt in the picture. */
  out = 0;
  step(target: number, dt: number, hz = this.hz): number {
    const w = Math.PI * 2 * hz;
    const n = Math.max(1, Math.ceil(dt / (1 / 240)));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      const a = w * w * (target - this.x) - 2 * this.zeta * w * this.v;
      this.v += a * h;
      this.x += this.v * h;
      this.out += (this.x - this.out) * (1 - Math.exp(-h * 14));
    }
    return this.out;
  }
  set(x: number): void {
    this.x = x;
    this.v = 0;
    this.out = x;
  }
}

type Mode = 'none' | 'chase' | 'cockpit' | 'grid' | 'orbit' | 'garage';
export type CameraViewMode = 'cockpit' | 'chase';

export class Camera {
  /** Next chase frame places the camera outright (after a reset or a new race): a deliberate cut. */
  snap = true;
  /** User view preference: first-person rally cockpit or exterior chase. */
  viewMode: CameraViewMode = 'cockpit';
  /** The far view (key C). */
  far = false;
  /** 0..1 how hard the car is pulling forward, smoothed (the exhaust pops read it). */
  accFeel = 0;
  /** Pose of the camera relative to the car at the last chase frame, for tests. */
  readonly debug = { dist: 0, height: 0, fov: 0, roll: 0, corridor: 0, groundY: 0, floor: 0, baseY: 0, tuck: 0, air: 0, land: 0, landY: 0 };

  private mode: Mode = 'none';
  private yaw = 0;
  private dirPrev = 0;
  private turn = 0;
  private turnRaw = 0;
  private dirRate = 0;
  private simPrev = 0;
  private clockRatio = 1;
  private camAcc = 0;
  private push = 0;
  private fovNow = 72;
  private orbitT = 0;
  private buzzT = 0;
  private flash = 0;
  private boostOn = false;
  // Springs for the event moves.
  private readonly kickZ = new Spring(2.2, 0.55);
  private readonly kickY = new Spring(2.6, 0.5);
  private readonly kickFov = new Spring(1.8, 0.7);
  private readonly kickRoll = new Spring(2.4, 0.45);
  /** The height the camera rides at: the car's height through a spring (no body bounce, a felt crest and landing). */
  private readonly rideY = new Spring(2.4, 0.75);
  private readonly accSpring = new Spring(0.9, 1.0);
  private yPrev = 0;
  private vy = 0;
  // Blending from one camera to another (start lights → race, finish → orbit) instead of a cut.
  private readonly fromPos = new THREE.Vector3();
  private readonly fromQuat = new THREE.Quaternion();
  private fromFov = 60;
  private blendT = 1;
  private blendLen = 0.6;

  /** 0..1: the camera is near the barrier / trees at the side of the road; it closes in and drops a little. */
  private squeeze = 0;
  // [视] Jumps. airT: time off the ground; airK: 0..1 how much the airborne pose is in; airVy: last vertical speed in
  // the air (the sink rate the landing is judged by); land: 0..1 the slam, decaying; landY a short stiff spring.
  private airT = 0;
  private airK = 0;
  private airVy = 0;
  private land = 0;
  private landT = 0;
  private readonly landY = new Spring(5.5, 0.42);
  private aberr = 0;
  private cockpitLookYaw = 0;
  private cockpitPitch = 0;
  private cockpitRoll = 0;

  setViewMode(mode: CameraViewMode): void {
    this.viewMode = mode;
    this.snap = true;
  }

  getViewMode(): CameraViewMode {
    return this.viewMode;
  }

  constructor(
    readonly camera: THREE.PerspectiveCamera,
    private readonly post: CamPost,
    private readonly fx: CamFx,
  ) {}

  set(key: string, v: number): void {
    if (key in CAM) CAM[key as CamKey] = v;
  }

  /** A cut: after a reset, back in the garage, a new race. */
  cut(newRace = false): void {
    this.snap = true;
    if (newRace) {
      this.orbitT = 0;
      this.mode = 'none';
      this.blendT = 1;
      this.boostOn = false;
      this.push = 0;
      this.kickZ.set(0);
      this.kickY.set(0);
      this.kickFov.set(0);
      this.kickRoll.set(0);
      this.flash = 0;
      this.resetAir();
    }
  }

  private resetAir(): void {
    this.airT = 0;
    this.airK = 0;
    this.airVy = 0;
    this.land = 0;
    this.landY.set(0);
    this.aberr = 0;
  }

  /**
   * [视] Off the ground or not, once a frame: the float in the air and the slam on landing. Returns the landing
   * strength this frame (0 when nothing landed). A hop shorter than 0.12 s is not a jump (washboard, kerbs).
   */
  private air(car: CarState, dt: number): number {
    const off = car.chassis.airborne || car.wheels.every((w) => !w.contact);
    let landed = 0;
    if (off) {
      this.airT += dt;
      this.airVy = car.velocity.y;
    } else {
      if (this.airT > 0.12) {
        // Sink rate at touch-down (m/s), more for a long flight; 0..1.
        const sink = Math.max(0, -this.airVy);
        landed = clamp(sink / 7 + (this.airT - 0.12) * 0.35, 0.15, 1) * CAM.air;
        this.land = Math.max(this.land, landed);
        this.landT = 0;
        this.landY.v -= (1.1 + 2.6 * landed) * CAM.air;
      }
      this.airT = 0;
    }
    // The airborne pose comes in only for a real flight (after 0.15 s), eased; goes out fast on landing.
    const want = off && this.airT > 0.15 ? 1 : 0;
    this.airK += (want - this.airK) * ease(want ? 3.2 : 4.5, dt);
    this.land = Math.max(0, this.land - dt * 3.2);
    this.landT += dt;
    this.debug.air = this.airK;
    this.debug.land = this.land;
    return landed;
  }

  /** A gear went in. */
  onShift(down: boolean): void {
    const k = CAM.shift;
    // The car checks for an instant: the camera surges a little towards it and bobs; a downshift also rocks.
    this.kickZ.v -= (down ? 3.2 : 2.4) * k;
    this.kickY.v -= (down ? 0.5 : 0.35) * k;
    this.kickFov.v -= (down ? 14 : 10) * k;
    if (down) this.kickRoll.v += (Math.random() < 0.5 ? -1 : 1) * 0.09 * k;
  }

  /** The push out of a slide has started; `level` 0..1 (above 0.8 is a perfect one). Replaces the old slow motion. */
  onBoost(level: number): void {
    const k = CAM.boost;
    const perfect = level > 0.8;
    // The car leaps away from the camera, the view punches open and the picture flashes.
    this.kickZ.v += (perfect ? 9 : 5) * level * k;
    this.kickFov.v += (perfect ? 120 : 70) * level * k;
    this.kickY.v -= 0.6 * level * k;
    this.flash = Math.max(this.flash, (perfect ? 0.85 : 0.35) * level * Math.min(1, k));
    // [视] A short colour fringe at the edges with the punch.
    this.aberr = Math.max(this.aberr, (0.5 + 0.5 * level) * Math.min(1, k));
  }

  /** How much the speed lines should show, 0..1. */
  speedFeel(car: CarState, push: number, drifting: boolean): number {
    return clamp((smooth(18, 46, car.speedAbs) * 0.75 + Math.min(0.5, car.aero.slipstream * 1.8) + (drifting ? 0.12 : 0) + push * 0.6 + this.accFeel * 0.5) * CAM.lines, 0, 1.2);
  }

  /* ───────────────────────── chase ───────────────────────── */

  /**
   * Behind the car in a race. `lead` is how far ahead of the last physics step the picture is (seconds), so the
   * camera sits where the car is drawn.
   */
  chase(car: CarState, dtRaw: number, lead: number, spline: TrackSpline, simTime: number): void {
    if (Math.abs(this.camera.near - 0.35) > 0.01) {
      this.camera.near = 0.35;
      this.camera.far = 7000;
      this.camera.updateProjectionMatrix();
    }
    // A long frame must not let the camera catch up all at once: that reads as the picture jumping.
    const dt = Math.min(dtRaw, 1 / 30);
    const snap = this.snap;
    const cp = _cp.copy(car.position).addScaledVector(car.velocity, lead);
    // Heading and direction of travel, carried forward by `lead` like the position (one physics step more or less
    // in a frame must not show as a twitch of the camera).
    const yaw0 = yawOf(car.quaternion);
    const yaw = yaw0 + car.angularVelocity.y * lead;
    const moving = car.speedAbs > 5;
    const dir0 = moving ? Math.atan2(car.velocity.x, car.velocity.z) : yaw0;
    const dir = dir0 + (moving ? this.dirRate * lead : 0);
    const slip = clamp(wrapPi(dir - yaw), -1.2, 1.2);
    // How fast the direction of travel is turning: the camera looks a little way into the corner and leans.
    // Measured over simulation time (a frame holds one physics step or two: per frame it would flicker), then
    // turned into screen time with the running ratio of the two clocks.
    const dSim = simTime - this.simPrev;
    if (snap || dSim <= 0 || dSim > 0.5) {
      if (snap || dSim !== 0) {
        this.dirPrev = dir0;
        this.dirRate = 0;
      }
    } else {
      this.clockRatio += (clamp(dSim / Math.max(dtRaw, 1e-3), 0.2, 4) - this.clockRatio) * ease(2, dt);
      this.dirRate = moving ? clamp(wrapPi(dir0 - this.dirPrev) / dSim, -4, 4) : 0;
      this.turnRaw = clamp(this.dirRate * this.clockRatio, -2, 2);
      this.dirPrev = dir0;
    }
    this.simPrev = simTime;
    if (snap) this.turnRaw = 0;
    this.turn += (this.turnRaw - this.turn) * ease(3, dt);
    // Follow where the car is going, not where it points: in a slide the car turns under the camera.
    const want = yaw + slip * CAM.slide + this.turn * 0.22;
    if (snap) this.yaw = want;
    // Eased, and never swinging faster than 2.5 rad/s (a hit on a wall must not whip the picture round).
    const dy = wrapPi(want - this.yaw) * ease(5.5, dt);
    this.yaw += clamp(dy, -2.5 * dt, 2.5 * dt);

    // Longitudinal g from the physics (already smoothed there), smoothed again: the camera shows it.
    // (Capped, and through a spring rather than a plain lag: a wall hit reads as -15 g for a step and must not yank
    // the camera, and the moves it drives start and stop without a kink.)
    const g = snap ? 0 : clamp(car.localAccel.z / 9.81, -1.2, 1.2);
    if (snap) this.accSpring.set(0);
    this.camAcc = this.accSpring.step(g, dt);
    const surge = clamp(this.camAcc / 0.8, 0, 1);
    const dive = clamp(-this.camAcc / 0.8, 0, 1);
    this.accFeel = surge;
    const push = Math.min(1, car.engine.exitBoost ?? 0);
    this.push += (push - this.push) * ease(6, dt);
    if (push > 0.05 && !this.boostOn) this.onBoost(push);
    this.boostOn = push > 0.05;
    if (snap) this.resetAir();
    this.air(car, dt);
    const airK = this.airK * CAM.air;
    const far = this.far ? 1.5 : 1;
    const speedK = smooth(8, 42, car.speedAbs);
    const kick = CAM.kick;

    // Event springs.
    if (snap) {
      this.kickZ.set(0);
      this.kickY.set(0);
      this.kickFov.set(0);
      this.kickRoll.set(0);
    }
    const kz = clamp(this.kickZ.step(0, dt), -1.2, 2.2);
    const ky = clamp(this.kickY.step(0, dt), -0.4, 0.4);
    const kf = clamp(this.kickFov.step(0, dt), -5, 9);
    const kr = clamp(this.kickRoll.step(0, dt), -0.05, 0.05);
    this.flash = Math.max(0, this.flash - dt * 3.2);

    // Low and close behind the car: the road rushes past at eye level.
    // Near the barrier (trees beyond it) the camera tucks in closer and lower so branches stay out of the frame.
    const tuck = this.squeeze;
    // In the air the camera drifts back and up a little (the car hangs in the frame), then comes in on landing.
    const dist = (7.0 * CAM.dist * far * (1 + 0.06 * speedK + 0.16 * this.push * CAM.boost + 0.17 * surge * kick - 0.1 * dive * kick + 0.13 * airK) + kz) * (1 - 0.3 * tuck);
    // Accelerating, the camera drops and falls behind (the car squats and leaves); braking, it rides up over the tail.
    // (The spring's own position, not its smoothed output: the slam should land on the frame it happens.)
    this.landY.step(0, dt);
    const landDip = clamp(this.landY.x, -0.38, 0.2);
    const height = (2.5 * CAM.height * far * (1 - 0.1 * surge * kick + 0.12 * dive * kick + 0.16 * airK) + ky) * (1 - 0.16 * tuck) + landDip;
    const ahead = 7 + 5 * speedK;
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);

    // Ride height: the car's height on a spring, so a crest is felt and a landing settles, without the body's bounce.
    // On a long climb or descent a spring alone lags behind; the car's smoothed vertical speed is fed forward so the
    // spring only has the changes of slope (a crest, a dip, a landing) to soften, not the slope itself.
    if (snap) {
      this.rideY.set(cp.y);
      this.yPrev = cp.y;
      this.vy = 0;
    }
    // (Real frame time here, not the capped one: the car's height is not eased towards, it is followed.)
    const dtY = Math.min(dtRaw, 0.1);
    const vyNow = dtY > 0 ? (cp.y - this.yPrev) / dtY : 0;
    this.yPrev = cp.y;
    this.vy += (clamp(vyNow, -30, 30) - this.vy) * ease(Math.PI * 2 * CAM.vert * 0.8, dtY);
    // (In the air the ride height follows more slowly: the camera hangs back while the car rises and falls.)
    const vertHz = CAM.vert * (1 - 0.3 * airK);
    const ry = this.rideY.step(cp.y + (this.vy * 2 * 0.75 * (1 - 0.4 * airK)) / (Math.PI * 2 * vertHz), dtY, vertHz);
    // (Never much further than 1.6 m from the car's own height, whatever the spring is doing: a soft limit.)
    const baseY = cp.y + 1.6 * Math.tanh((ry - cp.y) / 1.6);

    const pos = _v1.set(cp.x - fx * dist, baseY + height, cp.z - fz * dist);
    // Never through a rail, a rock face or into the trees: keep the camera inside the road corridor, on every course.
    const proj = this.locate(spline, pos, car.track.s);
    spline.corridorAt(proj.s, proj.lateral, _corr);
    const margin = 1.5;
    const lo = _corr.minLateral + margin;
    const hi = _corr.maxLateral - margin;
    // How close the camera would be to the edge of the corridor (within 3 m): drives the tuck above.
    const edgeGap = Math.min(proj.lateral - _corr.minLateral, _corr.maxLateral - proj.lateral);
    const squeezeWant = clamp(1 - (edgeGap - margin) / 3, 0, 1);
    if (snap) this.squeeze = squeezeWant;
    else this.squeeze += (squeezeWant - this.squeeze) * ease(2.5, dt);
    let corr = 0;
    if (lo < hi) {
      const lim = clamp(proj.lateral, lo, hi);
      if (lim !== proj.lateral) {
        spline.trackToWorld(proj.s, lim, _v2);
        corr = Math.hypot(_v2.x - pos.x, _v2.z - pos.z);
        pos.x = _v2.x;
        pos.z = _v2.z;
      }
    }
    // Above the ground under the camera and halfway to the car (a crest between them), with a soft floor.
    const gCam = spline.heightAt(proj.s, proj.lateral);
    let ds = spline.distanceForward(proj.s, car.track.s);
    if (ds > spline.length / 2) ds -= spline.length;
    const midS = proj.s + ds * 0.5;
    const gMid = spline.heightAt(spline.wrapS(midS), 0);
    const floor = Math.max(gCam + 1.0, gMid + 0.8);
    pos.y = softMax(pos.y, floor, 0.25);

    // (In the air the look point follows the car's own height more, so a high flight stays in the frame.)
    const lookBase = baseY + (cp.y - baseY) * 0.6 * airK;
    const look = _v2.set(cp.x + fx * ahead, lookBase + 1.5 - 0.35 * dive * kick + 0.15 * surge * kick + landDip * 0.5, cp.z + fz * ahead);
    this.camera.position.copy(pos);

    // Shake: a hit (from Fx) and a faint road buzz at speed. Smooth noise, never a new random number per frame.
    this.buzzT += dt;
    const hit = this.fx.shake;
    const cruise = CAM.buzz * speedK * speedK * (1 - surge * 0.5);
    const b = this.buzzT;
    const nx = Math.sin(b * 37.1) * 0.6 + Math.sin(b * 23.3 + 1.3) * 0.4;
    const ny = Math.sin(b * 41.7 + 0.7) * 0.6 + Math.sin(b * 29.9 + 2.1) * 0.4;
    const nz = Math.sin(b * 33.3 + 2.9) * 0.5 + Math.sin(b * 19.1) * 0.5;
    // (A landing: a short, quickly fading judder on top of the slam, scaled by how hard it came down.)
    const landShake = this.land * this.land * 0.07 * CAM.air;
    const amp = 0.012 * cruise + 0.14 * hit + landShake;
    this.camera.position.x += nx * amp;
    this.camera.position.y += ny * amp * 0.8;
    this.camera.position.z += nz * amp;

    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(look);
    // Lean with the corner, like a drawn panel on a tilt (capped: never enough to upset a stomach).
    const roll = clamp(-this.turn * 0.045 * CAM.roll, -0.06, 0.06) + kr + ny * 0.0025 * cruise;
    this.camera.rotateZ(roll);

    // Blur with speed, a touch more under the push; the picture is sharp around the car.
    const blurWant = clamp(speedK * 0.85 + this.push * 0.6 * CAM.boost + surge * 0.55 * kick + Math.max(0, kf) * 0.03, 0, 1.6) * CAM.blur;
    this.post.blur += (blurWant - this.post.blur) * ease(4, dt);
    this.post.flash = this.flash;
    this.aberr = Math.max(0, this.aberr - dt * 2.6);
    this.post.aberr = this.aberr * this.aberr;
    // (Wide enough to feel the rush, capped so it never turns into a fish-eye.)
    const fovWant = 72 * CAM.fov + 12 * speedK + 6 * this.push * CAM.boost + 6 * surge * kick - 5 * dive * kick + 3 * Math.min(1, car.aero.slipstream / 0.25) + 3 * airK;
    if (snap) this.fovNow = fovWant;
    this.fovNow += (fovWant - this.fovNow) * ease(5, dt);
    this.setFov(clamp(this.fovNow + kf, 50, 100 * Math.max(1, CAM.fov)));

    this.debug.dist = dist;
    this.debug.height = height;
    this.debug.fov = this.camera.fov;
    this.debug.roll = roll;
    this.debug.corridor = corr;
    this.debug.groundY = gCam;
    this.debug.floor = floor;
    this.debug.baseY = baseY;
    this.debug.tuck = this.squeeze;
    this.debug.landY = landDip;
    this.snap = false;
    this.finish('chase', dtRaw, 0.6, cp);
  }

  /* ───────────────────────── cockpit (0.5x POV) ───────────────────────── */

  /**
   * 车内第一人称机位（⑤ 机位包按参考视频重新构图）。
   * 眼点 `eyeLocal` 由 CockpitRig 从 BodyFrame 推出来（vis/car/cockpit.ts 的 cockpitSeat）；这里只定朝向和视场角：
   * 竖屏和横屏各一套基准（COCKPIT_VIEW），在基准上叠转向看弯、加减速俯仰、侧倾、过坎和飞跃这些动态。
   */
  cockpit(car: CarState, dtRaw: number, lead: number, portrait: boolean, eyeIn: THREE.Vector3 & { wide?: THREE.Vector3 }): void {
    // 横屏用横屏眼点（比竖屏眼点靠后一点，车顶内衬和后视镜进到画面上沿，和参考视频一样）。
    const eyeLocal = !portrait && eyeIn.wide ? eyeIn.wide : eyeIn;
    const dt = Math.min(dtRaw || 0.016, 1 / 30);
    if (Math.abs(this.camera.near - 0.05) > 0.005 || this.camera.far < 3500) {
      this.camera.near = 0.05;
      this.camera.far = 4200;
      this.camera.updateProjectionMatrix();
    }

    const cp = _cp.copy(car.position).addScaledVector(car.velocity, lead);
    _carQ.copy(car.quaternion);
    const wv = car.angularVelocity;
    const wl = wv.length() * lead;
    if (wl > 1e-6) {
      _v1.copy(wv).multiplyScalar(lead / wl);
      _q.setFromAxisAngle(_v1, wl);
      _carQ.premultiply(_q);
    }

    const speedK = smooth(8, 44, car.speedAbs);
    const push = Math.min(1, car.engine.exitBoost ?? 0);
    this.push += (push - this.push) * ease(6, dt);
    if (push > 0.05 && !this.boostOn) this.onBoost(push);
    this.boostOn = push > 0.05;
    this.flash = Math.max(0, this.flash - dt * 3.2);
    if (this.snap) this.resetAir();
    this.air(car, dt);
    const airK = this.airK * CAM.air;
    // The head floats up a little in the air and is pressed down on landing (a short stiff spring).
    this.landY.step(0, dt);
    const headDip = clamp(this.landY.x, -0.38, 0.2) * 0.3;

    // Head suspension dynamics inside seat
    const gLong = clamp(car.localAccel.z / 9.81, -1.2, 1.2);
    const gLat = clamp(car.localAccel.x / 9.81, -1.5, 1.5);
    const yaw0 = yawOf(car.quaternion);
    const dir0 = car.speedAbs > 5 ? Math.atan2(car.velocity.x, car.velocity.z) : yaw0;
    const slip = clamp(wrapPi(dir0 - yaw0), -0.9, 0.9);
    const steer = car.wheels[0]?.steerAngle ?? 0;

    const view = portrait ? COCKPIT_VIEW.portrait : COCKPIT_VIEW.landscape;
    // 看弯：往滑移和打舵的方向转头（幅度按视场角缩：横屏视场窄，转得少一点）。
    const targetLookYaw = clamp(slip * 0.32 + steer * 0.18, -0.2, 0.2) * view.dyn;
    // 俯仰（弧度）：基准低头角 + 加速抬头 / 刹车点头 + 飞跃时略低头看落点。
    const targetPitchOff = DEG * (view.pitch - gLong * 0.9 * view.dyn - 1.4 * airK);
    const targetRoll = clamp(-gLat * 0.022, -0.04, 0.04);

    // 切镜头（开局、重置、车库固定机位）时直接到位，平时缓动。
    const k = this.snap ? 1 : ease(10, dt);
    this.cockpitLookYaw += (targetLookYaw - this.cockpitLookYaw) * k;
    this.cockpitPitch += (targetPitchOff - this.cockpitPitch) * k;
    this.cockpitRoll += (targetRoll - this.cockpitRoll) * k;

    // Gravel road micro-buzz
    this.buzzT += dt;
    const b = this.buzzT;
    const hit = this.fx.shake;
    const buzzAmp = (0.0025 * speedK + 0.02 * hit) * CAM.buzz;
    const bx = Math.sin(b * 43.1) * buzzAmp;
    const by = Math.sin(b * 51.7 + 0.8) * buzzAmp;
    const bz = -clamp(gLong * 0.015, -0.02, 0.02);

    const landBuzz = this.land * this.land * 0.012 * CAM.air * Math.sin(b * 61.3);
    _v1.set(eyeLocal.x + bx - gLat * 0.012, eyeLocal.y + by + 0.035 * airK + headDip + landBuzz, eyeLocal.z + bz);
    _v1.applyQuaternion(_carQ).add(cp);
    this.camera.position.copy(_v1);

    // 视线方向（车身坐标，+x 左）：往车中线偏 view.yaw 度，叠上看弯；低头 cockpitPitch。
    const yawL = this.cockpitLookYaw - view.yaw * DEG;
    const cpit = Math.cos(this.cockpitPitch);
    _v2.set(Math.sin(yawL) * cpit, Math.sin(this.cockpitPitch), Math.cos(yawL) * cpit).multiplyScalar(10);
    _v2.add(_v1.set(eyeLocal.x, eyeLocal.y, eyeLocal.z));
    _v2.applyQuaternion(_carQ).add(cp);
    _upVec.set(Math.sin(this.cockpitRoll), Math.cos(this.cockpitRoll), 0).applyQuaternion(_carQ);
    this.camera.up.copy(_upVec);
    this.camera.lookAt(_v2);

    const fovWant = clamp(view.fov * CAM.fov + view.fovSpeed * speedK + 3 * this.push * CAM.boost * view.dyn, 36, 112);
    this.fovNow = this.snap ? fovWant : this.fovNow + (fovWant - this.fovNow) * ease(7, dt);
    this.setFov(this.fovNow);

    const blurWant = clamp(speedK * 0.6 + this.push * 0.45 * CAM.boost, 0, 1.1) * CAM.blur;
    this.post.blur += (blurWant - this.post.blur) * ease(4, dt);
    this.post.flash = this.flash;
    this.aberr = Math.max(0, this.aberr - dt * 2.6);
    this.post.aberr = this.aberr * this.aberr;
    this.debug.landY = headDip;

    this.debug.dist = 0;
    this.debug.height = eyeLocal.y;
    this.debug.fov = this.camera.fov;
    this.debug.roll = this.cockpitRoll;
    this.mode = 'cockpit';
    this.blendT = 1;
    this.snap = false;
  }

  /* ───────────────────────── before the start ───────────────────────── */

  /** Before the start: a slow sweep from the front quarter round to exactly where the chase camera will start. */
  grid(car: CarState, dt: number): void {
    this.orbitT += dt;
    const yaw = yawOf(car.quaternion);
    const t = smooth(0.3, 3.6, this.orbitT);
    const a = yaw + Math.PI * (1 - t) * 0.82;
    // Ends on the chase camera's standing pose (distance, height, look point, view angle).
    const dist = (8.7 + (7.0 - 8.7) * t) * CAM.dist;
    const height = (5.7 * 0.4 + (2.5 - 5.7 * 0.4) * t) * CAM.height;
    const p = car.position;
    this.camera.position.set(p.x - Math.sin(a) * dist, p.y + height, p.z - Math.cos(a) * dist);
    this.camera.up.set(0, 1, 0);
    const lookY = p.y + 0.8 + (1.5 - 0.8) * t;
    const ahead = 7 * t;
    this.camera.lookAt(p.x + Math.sin(yaw) * ahead, lookY, p.z + Math.cos(yaw) * ahead);
    this.setFov((64 + (72 - 64) * t) * CAM.fov);
    this.yaw = yaw;
    this.snap = true;
    this.post.blur = 0;
    this.post.flash = 0;
    this.post.aberr = 0;
    this.finish('grid', dt, 0.5, car.position);
  }

  /** After the finish: round and round the car. */
  orbit(target: THREE.Vector3, dt: number, dist: number, height: number, rate: number): void {
    if (this.mode !== 'orbit') this.orbitT = Math.atan2(this.camera.position.x - target.x, this.camera.position.z - target.z);
    this.orbitT += dt * rate;
    this.camera.position.set(target.x + Math.sin(this.orbitT) * dist, target.y + height, target.z + Math.cos(this.orbitT) * dist);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(target.x, target.y + 0.7, target.z);
    this.post.blur *= 0.9;
    this.post.flash = 0;
    this.post.aberr = 0;
    this.finish('orbit', dt, 1.0, target);
  }

  /** The garage turntable. */
  garage(target: THREE.Vector3, portrait: boolean, angle: number): void {
    if (Math.abs(this.camera.near - 0.35) > 0.01) {
      this.camera.near = 0.35;
      this.camera.far = 7000;
      this.camera.updateProjectionMatrix();
    }
    const dist = portrait ? 9.2 : 7.6;
    this.camera.position.set(target.x + Math.sin(angle) * dist, target.y + (portrait ? 2.6 : 1.9), target.z + Math.cos(angle) * dist);
    this.camera.up.set(0, 1, 0);
    this.setFov(portrait ? 62 : 46);
    this.camera.lookAt(target.x, target.y + 0.55, target.z);
    this.post.blur = 0;
    this.post.flash = 0;
    this.post.aberr = 0;
    this.mode = 'garage';
    this.blendT = 1;
  }

  /**
   * Where a point is in road coordinates, consistent with `trackToWorld` (the spline's own projection is onto the
   * polyline of samples, so pushing a point back with trackToWorld would wobble it from frame to frame).
   */
  private locate(spline: TrackSpline, p: THREE.Vector3, hintS: number): { s: number; lateral: number } {
    const pr = spline.project(p.x, p.z, hintS);
    let s = pr.s;
    let lat = pr.lateral;
    this.sm ??= spline.sample(s);
    for (let i = 0; i < 3; i++) {
      const sm = spline.sample(s, this.sm);
      const dx = p.x - sm.position.x;
      const dz = p.z - sm.position.z;
      const tx = sm.tangent.x;
      const tz = sm.tangent.z;
      const t2 = tx * tx + tz * tz || 1;
      lat = dx * sm.left.x + dz * sm.left.z;
      // (The road bends: a point off to the side moves along it more slowly than one on the centre line.)
      const along = (dx * tx + dz * tz) / t2 / Math.max(0.3, 1 - sm.curvature * lat);
      if (Math.abs(along) < 1e-4) break;
      s = spline.wrapS(s + along);
    }
    _loc.s = s;
    _loc.lateral = lat;
    return _loc;
  }
  private sm: ReturnType<TrackSpline['sample']> | null = null;

  private setFov(f: number): void {
    if (Math.abs(f - this.camera.fov) > 0.01) {
      this.camera.fov = f;
      this.camera.updateProjectionMatrix();
    }
  }

  /**
   * Hand over from one camera to the next by blending poses (start lights → race, finish → orbit), so there is no
   * cut except where one is meant (a reset, a new race).
   */
  private finish(mode: Mode, dt: number, len: number, anchor: THREE.Vector3): void {
    // (Positions are blended relative to the car, which keeps moving during the hand-over.)
    this.camera.position.sub(anchor);
    if (mode !== this.mode) {
      const from = this.mode;
      this.mode = mode;
      if (from === 'grid' || from === 'chase' || from === 'orbit') {
        this.blendT = 0;
        this.blendLen = len;
      }
    }
    if (this.blendT < 1) {
      this.blendT = Math.min(1, this.blendT + dt / this.blendLen);
      const e = smooth(0, 1, this.blendT);
      this.camera.position.lerpVectors(this.fromPos, this.camera.position, e);
      _q.copy(this.camera.quaternion);
      this.camera.quaternion.slerpQuaternions(this.fromQuat, _q, e);
      this.setFov(this.fromFov + (this.camera.fov - this.fromFov) * e);
    }
    this.fromPos.copy(this.camera.position);
    this.camera.position.add(anchor);
    this.fromQuat.copy(this.camera.quaternion);
    this.fromFov = this.camera.fov;
  }
}

/** max(a, b) with the corner rounded over `k`, so a floor coming up under the camera does not kink its path. */
const softMax = (a: number, b: number, k: number): number => {
  const h = clamp(0.5 + (0.5 * (a - b)) / k, 0, 1);
  return a * h + b * (1 - h) + k * h * (1 - h) * 0.5;
};

const _cp = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _carQ = new THREE.Quaternion();
const _upVec = new THREE.Vector3();
const _loc = { s: 0, lateral: 0 };
const _corr = { kind: 'track' as 'track' | 'pit' | 'merged', minLateral: 0, maxLateral: 0 };
