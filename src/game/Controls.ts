/**
 * One thumb, anywhere on the screen. Where it lands is "straight"; dragging it sideways from there is the whole
 * control: how far across says how much angle the car should carry, and letting go says "gather it up".
 * Keyboard for a desk: ← → or A D.
 */
import { createDefaultInput } from '../core/world';
import type { DriverInput } from '../core/types';

export interface ControlsView {
  /** The thumb is down. */
  held: boolean;
  /** What is being asked for, -1..1 (positive = left). */
  drag: number;
  /** Screen px (CSS): where "straight" is for the thumb, where the thumb is now, and the travel for a full input. */
  x0: number;
  x: number;
  y: number;
  px: number;
}

const MOUSE = -2;

export class Controls {
  readonly input: DriverInput = createDefaultInput();
  readonly view: ControlsView = { held: false, drag: 0, x0: 0, x: 0, y: 0, px: 80 };
  /** Thumb travel for a full input, as a share of the width of the screen. */
  range = 0.22;
  enabled = false;
  onPause: (() => void) | null = null;
  onReset: (() => void) | null = null;
  onCamera: (() => void) | null = null;

  private readonly el: HTMLElement;
  private pointer = -1;
  private originX = 0;
  private touch = 0;
  private lastX = 0;
  private lastY = 0;
  private keys = new Set<string>();
  private keySteer = 0;
  private readonly off: (() => void)[] = [];

  constructor(el: HTMLElement) {
    this.el = el;
    const on = (target: HTMLElement | Window, type: string, fn: (e: never) => void, opts?: AddEventListenerOptions): void => {
      target.addEventListener(type, fn as EventListener, opts);
      this.off.push(() => target.removeEventListener(type, fn as EventListener, opts));
    };
    // Fingers are read from touch events, tracked by identifier on the whole window: a touch stays ours until
    // that same finger lifts, whatever it slides over, and a browser that drops pointer capture cannot cut it off.
    on(el, 'touchstart', (e: TouchEvent) => this.touchStart(e), { passive: false });
    on(window, 'touchmove', (e: TouchEvent) => this.touchMove(e), { passive: false });
    on(window, 'touchend', (e: TouchEvent) => this.touchEnd(e), { passive: false });
    on(window, 'touchcancel', (e: TouchEvent) => this.touchEnd(e), { passive: false });
    // Mouse (desk testing) goes through pointer events.
    on(el, 'pointerdown', (e: PointerEvent) => e.pointerType === 'mouse' && this.down(e), { passive: false });
    on(window, 'pointermove', (e: PointerEvent) => e.pointerType === 'mouse' && this.move(e), { passive: false });
    on(window, 'pointerup', (e: PointerEvent) => e.pointerType === 'mouse' && this.up(e));
    on(el, 'contextmenu', (e: Event) => e.preventDefault());
    on(window, 'gesturestart', (e: Event) => e.preventDefault());
    on(window, 'keydown', (e: KeyboardEvent) => this.key(e, true));
    on(window, 'keyup', (e: KeyboardEvent) => this.key(e, false));
    on(window, 'blur', () => {
      // (Keys only: a finger that is down stays down, even if the page loses focus for a moment.)
      this.keys.clear();
      if (this.pointer === MOUSE) this.release();
    });
  }

  dispose(): void {
    for (const f of this.off) f();
  }

  private px(): number {
    return Math.max(40, (this.el.clientWidth || window.innerWidth) * this.range);
  }

  private release(): void {
    this.pointer = -1;
    this.touch = 0;
  }

  private begin(id: number, x: number, keep: boolean, y = this.lastY): void {
    this.pointer = id;
    this.lastX = x;
    this.lastY = y;
    // Taking over from another finger keeps what was being asked for; a fresh touch starts from straight.
    this.originX = keep ? x - this.touch * this.px() : x;
    if (!keep) this.touch = 0;
  }

  private drag(x: number, y = this.lastY): void {
    this.lastX = x;
    this.lastY = y;
    const range = this.px();
    let d = (x - this.originX) / range;
    // Past the end of the travel the origin follows the thumb, so coming back responds at once.
    if (d > 1) {
      this.originX = x - range;
      d = 1;
    } else if (d < -1) {
      this.originX = x + range;
      d = -1;
    }
    this.touch = d;
  }

  private touchStart(e: TouchEvent): void {
    if (!this.enabled) return;
    e.preventDefault();
    // The first finger down drives; a second one (a palm, the other thumb) is ignored while the first is still on.
    if (this.pointer !== -1 && this.pointer !== MOUSE) return;
    const t = e.changedTouches[0];
    if (t) this.begin(t.identifier, t.clientX, false, t.clientY);
  }

  private touchMove(e: TouchEvent): void {
    if (this.pointer === -1 || this.pointer === MOUSE) return;
    if (e.cancelable) e.preventDefault();
    for (let i = 0; i < e.touches.length; i++) {
      const t = e.touches[i];
      if (t.identifier === this.pointer) {
        this.drag(t.clientX, t.clientY);
        return;
      }
    }
    // Our finger is not in the list but the screen is still being touched: carry on with that finger.
    const other = e.touches[0];
    if (other) this.begin(other.identifier, other.clientX, true, other.clientY);
  }

  private touchEnd(e: TouchEvent): void {
    if (this.pointer === -1 || this.pointer === MOUSE) return;
    for (let i = 0; i < e.touches.length; i++) if (e.touches[i].identifier === this.pointer) return;
    // Our finger is gone. If another is still on the screen it takes over without a jolt.
    const other = this.enabled ? e.touches[0] : undefined;
    if (other) this.begin(other.identifier, other.clientX, true, other.clientY);
    else this.release();
  }

  private down(e: PointerEvent): void {
    if (!this.enabled) return;
    e.preventDefault();
    this.begin(MOUSE, e.clientX, false, e.clientY);
  }

  private move(e: PointerEvent): void {
    if (this.pointer === MOUSE) this.drag(e.clientX, e.clientY);
  }

  private up(_e: PointerEvent): void {
    if (this.pointer === MOUSE) this.release();
  }

  private key(e: KeyboardEvent, down: boolean): void {
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (down && e.repeat) return;
    if (down) this.keys.add(k);
    else this.keys.delete(k);
    if (!down) return;
    if (k === 'Escape' || k === 'p') this.onPause?.();
    if (!this.enabled) return;
    if (k === 'r') this.onReset?.();
    if (k === 'c') this.onCamera?.();
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' '].includes(k)) e.preventDefault();
  }

  /** Call once per rendered frame. */
  update(dt: number): void {
    const left = this.keys.has('a') || this.keys.has('ArrowLeft');
    const right = this.keys.has('d') || this.keys.has('ArrowRight');
    const want = (left ? 1 : 0) - (right ? 1 : 0);
    // Keys are on/off: ease them in the way a thumb travels, and let go quickly.
    const rate = want === 0 ? 6 : Math.sign(want) !== Math.sign(this.keySteer) && this.keySteer !== 0 ? 7 : 2.6;
    this.keySteer += Math.max(-rate * dt, Math.min(rate * dt, want - this.keySteer));

    const inp = this.input;
    const held = this.pointer !== -1;
    // Screen x grows to the right; the input is positive to the left.
    const v = this.enabled ? Math.max(-1, Math.min(1, held ? -this.touch : this.keySteer)) : 0;
    inp.steer = v;
    inp.throttle = 0;
    inp.brake = 0;
    inp.handbrake = false;
    inp.gearUp = false;
    inp.gearDown = false;
    this.view.held = held && this.enabled;
    this.view.drag = v;
    // (The touch layer fills the window, so client coordinates are already its own.)
    this.view.px = this.px();
    this.view.x0 = this.originX;
    this.view.x = this.lastX;
    this.view.y = this.lastY;
  }
}
