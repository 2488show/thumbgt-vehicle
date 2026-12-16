/**
 * Typed global event bus. Owned by Lead.
 *
 * Emitters (who fires what) are documented per event. Anyone may subscribe.
 * Subscribe in your constructor / createSession and unsubscribe in dispose().
 */
import type * as THREE from 'three';
import type { QualityLevel } from './constants';
import type {
  CameraMode,
  RacePhase,
  SessionConfig,
  SessionResults,
  SurfaceType,
} from './types';

export interface GameEvents {
  /* ── Stage director (src/race/StageDirector.ts) ── */
  'race:phase': { phase: RacePhase; previous: RacePhase };
  /** Countdown: 1..5 as each step comes up; 0 = go. */
  'race:lights': { lightsOn: number };
  'race:lap': { carId: number; lap: number; time: number; personalBest: boolean; fastestOverall: boolean; position: number };
  /** A split line passed: cumulative time from the start, and against the reference run (NaN without one). */
  'race:split': { carId: number; index: number; time: number; delta: number };
  'race:position-change': { carId: number; from: number; to: number };
  'race:finish': { carId: number; position: number };

  /* ── Physics (src/physics) ── */
  'car:collision': { carId: number; withCar: number; impulse: number; point: THREE.Vector3; normal: THREE.Vector3 };
  'car:offtrack': { carId: number; surface: SurfaceType; wheelsOff: number };
  'car:ontrack': { carId: number };
  'car:gear': { carId: number; gear: number; up: boolean };
  'car:lockup': { carId: number; wheel: number; active: boolean };
  'car:wheelspin': { carId: number; active: boolean };
  'car:damage': { carId: number; part: 'frontWing' | 'rearWing' | 'floor' | 'suspension' | 'engine'; amount: number };
  'car:bottoming': { carId: number; intensity: number };
  'car:reset': { carId: number };
  'car:limiter': { carId: number; active: boolean };
  'car:airborne': { carId: number; airborne: boolean };
  'car:engine-failure': { carId: number };
  /** Back on the ground after `airtime` s in the air (all four wheels off). quality: how it came down; boost: a landing push was given. */
  'car:landing': { carId: number; airtime: number; quality: 'perfect' | 'ok' | 'rough'; boost: boolean };
  /** The stored drift charge was released on a boost strip: `charge` 0..3 (how many cells were stored). */
  'car:boost-zone': { carId: number; charge: number };
}

type Handler<T> = (payload: T) => void;

class EventBus {
  private handlers = new Map<keyof GameEvents, Set<Handler<unknown>>>();

  on<K extends keyof GameEvents>(type: K, handler: Handler<GameEvents[K]>): () => void {
    let set = this.handlers.get(type);
    if (!set) {
      set = new Set();
      this.handlers.set(type, set);
    }
    set.add(handler as Handler<unknown>);
    return () => this.off(type, handler);
  }

  once<K extends keyof GameEvents>(type: K, handler: Handler<GameEvents[K]>): () => void {
    const off = this.on(type, (p) => {
      off();
      handler(p);
    });
    return off;
  }

  off<K extends keyof GameEvents>(type: K, handler: Handler<GameEvents[K]>): void {
    this.handlers.get(type)?.delete(handler as Handler<unknown>);
  }

  emit<K extends keyof GameEvents>(type: K, payload: GameEvents[K]): void {
    const set = this.handlers.get(type);
    if (!set || set.size === 0) return;
    for (const h of Array.from(set)) {
      try {
        h(payload);
      } catch (err) {
        console.error(`[events] handler for "${String(type)}" threw`, err);
      }
    }
  }

  clear(): void {
    this.handlers.clear();
  }
}

export const events = new EventBus();
