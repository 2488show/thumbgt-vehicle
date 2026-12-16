/**
 * 对手：和玩家开同一套手感模型（AI_ASSISTS = 拇指模式，只是油门和刹车自己踩）。
 * 它看到的和玩家一样：前方的路、车速、车身角度。输出也和玩家一样：一个拇指位置，外加油门和刹车。
 *
 * 难度只改三样东西，都是“车手”的本事，不改车：
 *   line  走线：沿赛车线（RacingLine）的程度，0 = 路中间，1 = 完整的外–内–外
 *   pace  入弯速度：按可行驶的线能过的速度的多少倍入弯
 *   foot  直道上的油门（新手不敢踩满）
 * 三档目标（相对脚本拇指 pilotBot 的平均速度）：新手 0.85、熟练 0.95、老手 1.05。
 */
import * as THREE from 'three';
import { GRAVITY } from '../core/constants';
import { clamp, wrapAngle } from '../core/math';
import type { DriverInput, RacingLinePoint, World } from '../core/types';
import { carYaw, createDefaultInput } from '../core/world';
import { ARC, lineSpeed } from '../physics/Feel';

export interface DriverSkill {
  line: number;
  pace: number;
  foot: number;
}

/** 难度 0..1 → 车手本事。三档（0.12 / 0.62 / 1）各有一组标定过的值，中间线性插值。 */
export const skillFor = (d: number): DriverSkill => {
  const P: [number, DriverSkill][] = [
    [0.12, { line: 0.3, pace: 0.9, foot: 0.75 }],
    [0.62, { line: 0.7, pace: 1.03, foot: 0.95 }],
    [1, { line: 1, pace: 1.18, foot: 1 }],
  ];
  if (d <= P[0][0]) return { ...P[0][1] };
  for (let i = 1; i < P.length; i++) {
    if (d <= P[i][0]) {
      const u = (d - P[i - 1][0]) / (P[i][0] - P[i - 1][0]);
      const a = P[i - 1][1];
      const b = P[i][1];
      return { line: a.line + (b.line - a.line) * u, pace: a.pace + (b.pace - a.pace) * u, foot: a.foot + (b.foot - a.foot) * u };
    }
  }
  return { ...P[P.length - 1][1] };
};

const _t = new THREE.Vector3();

const lineAt = (line: RacingLinePoint[] | null, length: number, s: number): number => {
  if (!line || !line.length) return 0;
  const n = line.length;
  const i = Math.floor(((((s % length) + length) % length) / length) * n) % n;
  return line[i].lateral;
};

export class ThumbDriver {
  readonly input: DriverInput = createDefaultInput();
  private steer = 0;
  private dodge = 0;
  skill: DriverSkill;

  constructor(
    readonly carId: number,
    difficulty: number,
  ) {
    this.skill = skillFor(difficulty);
  }

  drive(world: World, dt: number): void {
    const car = world.cars[this.carId];
    const inp = this.input;
    inp.gearUp = false;
    inp.gearDown = false;
    inp.reset = false;
    if (!car || car.status === 'retired' || car.status === 'dnf') {
      inp.steer = 0;
      inp.throttle = 0;
      inp.brake = 1;
      return;
    }
    const track = world.track;
    const L = track.length;
    const v = Math.max(car.speedAbs, 3);
    const look = clamp(6 + 0.8 * v, 12, 42);
    const s = car.track.s;

    // 让车：前方近处有车挡在线上，就往空的一边偏。
    let dodgeWant = 0;
    for (const o of world.cars) {
      if (o.id === car.id || o.status === 'retired') continue;
      let ds = o.track.s - s;
      if (ds < -L / 2) ds += L;
      else if (ds > L / 2) ds -= L;
      const dl = o.track.lateral - car.track.lateral;
      if (Math.abs(dl) > 2.8) continue;
      // Ahead and in the way, or close behind and closing (let the quicker car through): move to the other side.
      const ahead = ds >= 2 && ds <= 28;
      const behind = ds <= -2 && ds >= -18 && o.track.forwardSpeed > car.track.forwardSpeed + 1;
      if (!ahead && !behind) continue;
      dodgeWant = dl >= 0 ? -3.2 : 3.2;
      break;
    }
    this.dodge += (dodgeWant - this.dodge) * Math.min(1, dt * 3);

    // 拇指：看着前方，把车头往那里拉（和 sim/bots.ts 的 pilotBot 同一个逻辑）。
    const half = 0.5 * (track.sample(s + look).width ?? 10) - 1.2;
    const lat = clamp(lineAt(world.racingLine, L, s + look) * this.skill.line + this.dodge, -half, half);
    track.trackToWorld(s + look, lat, _t);
    const going = car.speedAbs > 4 ? Math.atan2(car.velocity.x, car.velocity.z) : carYaw(car);
    const err = wrapAngle(Math.atan2(_t.x - car.position.x, _t.z - car.position.z) - going);
    const a = Math.abs(err) * 1.5;
    const grip = 0.1;
    const z = 0.55;
    const full = 0.72;
    const x = a <= grip ? (a / grip) * z : z + (1 - z) * Math.pow(clamp((a - grip) / Math.max(0.05, full - grip), 0, 1), 1 / 1.15);
    this.steer += (Math.sign(err) * x - this.steer) * Math.min(1, dt * 9);
    inp.steer = this.steer;

    // 脚：按自己的胆量刹车（自动刹车仍在下面兜底）。
    const fwd = car.track.forwardSpeed;
    const g = ARC.grip * ARC.entry;
    const aB = 0.95 * GRAVITY;
    let vAllow = 1e9;
    for (let dd = 0; dd <= 160; dd += 5) {
      const vc = lineSpeed(track, s + dd, g) * this.skill.pace;
      const va = Math.sqrt(vc * vc + 2 * aB * Math.max(0, dd - 8));
      if (va < vAllow) vAllow = va;
    }
    const over = fwd - vAllow;
    if (over > 0.3) {
      inp.throttle = 0;
      inp.brake = clamp(over * 0.4, 0.1, 1);
    } else {
      inp.brake = 0;
      inp.throttle = Math.min(this.skill.foot + (1 - this.skill.foot) * clamp(1 - fwd / 25, 0, 1), clamp((vAllow - fwd) * 1.5 + 0.2, 0, 1));
    }
    if (car.chassis.held) {
      inp.throttle = 1;
      inp.brake = 0;
    }
  }
}
