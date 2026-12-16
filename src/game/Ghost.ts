/**
 * 最佳成绩影子车：跑的时候每 0.1 秒记一次车身位置和朝向，冲线后如果是这台车在这条赛段的最好成绩，连同
 * 分段时间和实时差值表（StageRun）一起存进本机。下一次跑，影子车按同样的时间轴在路上半透明地跑一遍。
 *
 * 存储：localStorage，每条赛段每台车一份，位置按厘米、朝向按四元数万分之一取整，一份约 20–30 KB。
 */
import * as THREE from 'three';
import type { CarState } from '../core/types';
import type { StageRun } from '../race/StageDirector';

const KEY = 'thumb-gt.stage.v1';
/** 记录间隔（秒）。 */
export const GHOST_DT = 0.1;
/** 影子车最长记录时间（秒），防止停在路上忘了走一直记。 */
const MAX_SECONDS = 600;

export interface StageBest extends StageRun {
  /** 每帧 7 个整数：x,y,z（厘米），qx,qy,qz,qw（万分之一）。 */
  frames: number[];
  /** 存下的日期（毫秒）。 */
  at: number;
}

/** 最好成绩按手感分开记：拟真和次拟真的影子车不混在一起（次拟真沿用原来的键，老成绩还在）。 */
const keyOf = (trackId: string, carId: string, feel = 'grippy'): string => `${KEY}:${trackId}:${carId}${feel === 'grippy' ? '' : `:${feel}`}`;

export const loadBest = (trackId: string, carId: string, feel = 'grippy'): StageBest | null => {
  try {
    const raw = localStorage.getItem(keyOf(trackId, carId, feel));
    if (!raw) return null;
    const b = JSON.parse(raw) as StageBest;
    return b && b.time > 0 && Array.isArray(b.frames) && Array.isArray(b.trace) ? b : null;
  } catch {
    return null;
  }
};

export const saveBest = (trackId: string, carId: string, best: StageBest, feel = 'grippy'): boolean => {
  try {
    localStorage.setItem(keyOf(trackId, carId, feel), JSON.stringify(best));
    return true;
  } catch {
    return false;
  }
};

/** 跑的时候记录。 */
export class GhostRecorder {
  private frames: number[] = [];
  private next = 0;

  reset(): void {
    this.frames = [];
    this.next = 0;
  }

  /** `t` 是本次计时（秒）；每过 GHOST_DT 记一帧。 */
  sample(car: CarState, t: number): void {
    if (t < this.next || t > MAX_SECONDS) return;
    // 跳过的帧（卡顿时）用当前姿态补上，时间轴保持等距。
    while (this.next <= t) {
      const p = car.position;
      const q = car.quaternion;
      this.frames.push(Math.round(p.x * 100), Math.round(p.y * 100), Math.round(p.z * 100), Math.round(q.x * 1e4), Math.round(q.y * 1e4), Math.round(q.z * 1e4), Math.round(q.w * 1e4));
      this.next += GHOST_DT;
    }
  }

  take(): number[] {
    return this.frames.slice();
  }
}

const _qa = new THREE.Quaternion();
const _qb = new THREE.Quaternion();

/** 影子车：一个半透明的车身，按时间放在记录的位置上。 */
export class GhostCar {
  readonly root: THREE.Object3D;
  private frames: number[] = [];
  private readonly mat: THREE.MeshBasicMaterial;

  /** `body` 是一个车模（会被改成半透明的影子材质）。 */
  constructor(body: THREE.Object3D) {
    this.mat = new THREE.MeshBasicMaterial({ color: 0x9fe8ff, transparent: true, opacity: 0.32, depthWrite: false });
    body.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const old = m.material as THREE.Material;
      // 描边（背面朝外的那层）和发光件不要：影子只留一个干净的车身轮廓。
      if (old && ((old as THREE.ShaderMaterial).isShaderMaterial || old.side === THREE.BackSide)) {
        m.visible = false;
        return;
      }
      m.material = this.mat;
      m.castShadow = false;
      m.receiveShadow = false;
      m.renderOrder = 2;
    });
    this.root = body;
    this.root.visible = false;
  }

  setRun(frames: number[] | null): void {
    this.frames = frames ?? [];
    this.root.visible = false;
  }

  get hasRun(): boolean {
    return this.frames.length >= 14;
  }

  /** 放到计时 `t` 秒时的位置；`fade` 0..1（离玩家太近时淡掉，免得挡视线）。 */
  place(t: number, fade = 1): void {
    const n = this.frames.length / 7;
    if (n < 2 || t < 0) {
      this.root.visible = false;
      return;
    }
    const x = Math.min(t / GHOST_DT, n - 1);
    const i = Math.min(Math.floor(x), n - 2);
    const f = x - i;
    const a = i * 7;
    const b = a + 7;
    const F = this.frames;
    this.root.position.set((F[a] + (F[b] - F[a]) * f) / 100, (F[a + 1] + (F[b + 1] - F[a + 1]) * f) / 100, (F[a + 2] + (F[b + 2] - F[a + 2]) * f) / 100);
    _qa.set(F[a + 3], F[a + 4], F[a + 5], F[a + 6]).normalize();
    _qb.set(F[b + 3], F[b + 4], F[b + 5], F[b + 6]).normalize();
    this.root.quaternion.slerpQuaternions(_qa, _qb, f);
    this.mat.opacity = 0.32 * fade;
    this.root.visible = fade > 0.02 && t / GHOST_DT <= n;
  }

  dispose(): void {
    this.mat.dispose();
    this.root.removeFromParent();
  }
}
