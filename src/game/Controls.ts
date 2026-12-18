/**
 * One thumb. Two ways to say how much the tail should swing (the player picks one in the garage):
 *
 *  - 滑动 (swipe): anywhere on the screen. Where the thumb lands is "straight"; dragging it sideways from there is the
 *    whole control: how far across says how much angle the car should carry, and letting go says "gather it up".
 *  - 点按 (tap): two round pads, ◀ bottom left and ▶ bottom right. Holding one swings the tail that way, more the
 *    longer it is held: a quick dab only steers, about half a second reaches the middle of the sweet zone, holding on
 *    creeps up to its top edge and no further. Letting go (or sliding off the pad, or both pads at once) gathers it up.
 *
 * Keyboard for a desk: ← → or A D (in the tap scheme the keys press the pads).
 */
import { createDefaultInput } from '../core/world';
import type { DriverInput } from '../core/types';
import { TAP, touchScheme, type TouchScheme } from './settings';

export interface ControlsView {
  /** Which scheme is live. */
  mode: TouchScheme;
  /** The thumb is down (swipe scheme: dragging; tap scheme: a pad is held). */
  held: boolean;
  /** What is being asked for, -1..1 (positive = left). */
  drag: number;
  /** Swipe: screen px (CSS): where "straight" is for the thumb, where the thumb is now, and the travel for a full input. */
  x0: number;
  x: number;
  y: number;
  px: number;
  /** Seconds the present touch (or pad press) has lasted; 0 when nothing is held. */
  heldFor: number;
  /** Tap: which pad is held: 1 = ◀ (left), -1 = ▶ (right), 0 = none (or both). */
  pad: number;
  /**
   * Written by the HUD each frame (it knows the car): the thumb shares where steering ends and where the sweet zone
   * starts and ends. The pads ramp into, and draw, these stretches.
   */
  zone: [number, number, number];
}

const MOUSE = -2;
const clamp = (x: number, a: number, b: number): number => Math.min(b, Math.max(a, x));

/** Pads: drawn in this layer (under the HUD, which lets touches through), so their touches are ours. */
export const PAD_CSS = /* css */ `
.pads{position:absolute;top:0;right:0;bottom:0;left:0;pointer-events:none;display:none}
.pads.on{display:block}
.pad{position:absolute;bottom:calc(12px + var(--safe-area-inset-bottom));width:96px;height:96px;pointer-events:auto;touch-action:none;-webkit-touch-callout:none;-webkit-user-select:none;user-select:none;-webkit-tap-highlight-color:transparent}
.pad.l{left:calc(4px + var(--safe-area-inset-left))}
.pad.r{right:calc(4px + var(--safe-area-inset-right))}
.pad svg{position:absolute;left:50%;top:50%;width:100px;height:100px;margin:-50px 0 0 -50px;overflow:visible;transition:transform .07s ease-out}
.pad .body{fill:rgba(244,236,216,.5);stroke:#1a1420;stroke-width:3.5}
.pad .shade{fill:rgba(26,20,32,.42)}
.pad .arrow{fill:#1a1420;stroke:#f4ecd8;stroke-width:2.5;stroke-linejoin:round;paint-order:stroke fill}
.pad .lines{stroke:#1a1420;stroke-width:3;stroke-linecap:round;opacity:.55}
.pad .track{fill:none;stroke:rgba(26,20,32,.5);stroke-width:8;stroke-linecap:round}
.pad .track2{fill:none;stroke:rgba(244,236,216,.75);stroke-width:3.5;stroke-linecap:round}
.pad .sweet{fill:none;stroke:#2bd3b3;stroke-width:5;stroke-linecap:butt;opacity:.85}
.pad .amt{fill:none;stroke:#f4ecd8;stroke-width:5;stroke-linecap:round}
.pad .amt.in{stroke:#2bd3b3}
.pad .amt.steer{stroke:#ffc65a}
.pad .knob{fill:#f4ecd8;stroke:#1a1420;stroke-width:2.5}
.pad.down svg{transform:translate(2.5px,2.5px) scale(.93)}
.pad.down .body{fill:rgba(255,198,90,.88)}
.pad.down .shade{opacity:0}
.pad.down .lines{opacity:.9}
@media (orientation:landscape){.pad{bottom:calc(10px + var(--safe-area-inset-bottom));width:112px;height:112px}.pad.l{left:calc(14px + var(--safe-area-inset-left))}.pad.r{right:calc(14px + var(--safe-area-inset-right))}.pad svg{width:108px;height:108px;margin:-54px 0 0 -54px}}
`;

/** The amount gauge over the top of a pad: an arc from 200° to 340° (SVG angles, y down) around (50,50). */
const RING_R = 45;
const RING_A0 = (200 * Math.PI) / 180;
const RING_A1 = (340 * Math.PI) / 180;
const ringAt = (f: number): [number, number] => {
  const a = RING_A0 + (RING_A1 - RING_A0) * clamp(f, 0, 1);
  return [50 + Math.cos(a) * RING_R, 50 + Math.sin(a) * RING_R];
};
const ringPath = (f0: number, f1: number): string => {
  if (f1 - f0 < 0.004) return '';
  const [x0, y0] = ringAt(f0);
  const [x1, y1] = ringAt(f1);
  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${RING_R} ${RING_R} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
};

const SVG = (right: boolean): string => {
  // Drawn for ▶; the ◀ pad is the same picture mirrored (the gauge then fills right to left, the way it points).
  const flip = right ? '' : ' transform="translate(100 0) scale(-1 1)"';
  return `<svg viewBox="0 0 100 100" aria-hidden="true"><g${flip}>
<circle class="shade" cx="54" cy="55" r="33"/>
<circle class="body" cx="50" cy="51" r="33"/>
<path class="lines" d="M24 43h9M21 51h12M24 59h9"/>
<path class="arrow" d="M38 34 L66 51 L38 68 L43 51 Z" transform="skewX(-8) translate(7 0)"/>
<path class="track" d="${ringPath(0, 1)}"/><path class="track2" d="${ringPath(0, 1)}"/>
<path class="sweet" d=""/><path class="amt" d=""/><circle class="knob" r="4.2" cx="${ringAt(0)[0].toFixed(2)}" cy="${ringAt(0)[1].toFixed(2)}" style="display:none"/>
</g></svg>`;
};

interface Pad {
  el: HTMLElement;
  sweet: SVGPathElement;
  amt: SVGPathElement;
  knob: SVGCircleElement;
  /** Pointers holding this pad. */
  ids: Set<number>;
  key: string;
  shown: boolean;
}

export class Controls {
  readonly input: DriverInput = createDefaultInput();
  readonly view: ControlsView = { mode: 'swipe', held: false, drag: 0, x0: 0, x: 0, y: 0, px: 80, heldFor: 0, pad: 0, zone: [0.4, 0.62, 0.86] };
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
  private heldFor = 0;
  private readonly off: (() => void)[] = [];
  // Tap scheme.
  private readonly padsEl: HTMLDivElement;
  private readonly pads: [Pad, Pad];
  private tapDir = 0;
  private tapT = 0;
  /** When a pad or key last went down or up (ms, performance.now): the ramp counts from the press, not the frame. */
  private tapChange = 0;
  private tapSteer = 0;

  constructor(el: HTMLElement) {
    this.el = el;
    if (!document.getElementById('thumb-gt-pads')) {
      const st = document.createElement('style');
      st.id = 'thumb-gt-pads';
      st.textContent = PAD_CSS;
      document.head.appendChild(st);
    }
    this.padsEl = document.createElement('div');
    this.padsEl.className = 'pads';
    el.appendChild(this.padsEl);
    const mk = (right: boolean): Pad => {
      const p = document.createElement('div');
      p.className = `pad ${right ? 'r' : 'l'}`;
      p.setAttribute('role', 'button');
      p.setAttribute('aria-label', right ? '向右甩（按住）' : '向左甩（按住）');
      p.innerHTML = SVG(right);
      this.padsEl.appendChild(p);
      return { el: p, sweet: p.querySelector('.sweet') as SVGPathElement, amt: p.querySelector('.amt') as SVGPathElement, knob: p.querySelector('.knob') as SVGCircleElement, ids: new Set(), key: '', shown: false };
    };
    this.pads = [mk(false), mk(true)];

    const on = (target: HTMLElement | Window, type: string, fn: (e: never) => void, opts?: AddEventListenerOptions): void => {
      target.addEventListener(type, fn as EventListener, opts);
      this.off.push(() => target.removeEventListener(type, fn as EventListener, opts));
    };
    // Swipe: fingers are read from touch events, tracked by identifier on the whole window: a touch stays ours until
    // that same finger lifts, whatever it slides over, and a browser that drops pointer capture cannot cut it off.
    on(el, 'touchstart', (e: TouchEvent) => this.touchStart(e), { passive: false });
    on(window, 'touchmove', (e: TouchEvent) => this.touchMove(e), { passive: false });
    on(window, 'touchend', (e: TouchEvent) => this.touchEnd(e), { passive: false });
    on(window, 'touchcancel', (e: TouchEvent) => this.touchEnd(e), { passive: false });
    // Mouse (desk testing) goes through pointer events.
    on(el, 'pointerdown', (e: PointerEvent) => e.pointerType === 'mouse' && this.down(e), { passive: false });
    on(window, 'pointermove', (e: PointerEvent) => e.pointerType === 'mouse' && this.move(e), { passive: false });
    on(window, 'pointerup', (e: PointerEvent) => e.pointerType === 'mouse' && this.up(e));
    // Tap: pads take pointer events (each finger its own pointerId). A finger that slides off its pad lets go of it.
    this.pads.forEach((p, i) => {
      on(p.el, 'pointerdown', (e: PointerEvent) => this.padDown(i, e), { passive: false });
      on(p.el, 'pointerleave', (e: PointerEvent) => this.padUp(e.pointerId));
      on(p.el, 'contextmenu', (e: Event) => e.preventDefault());
    });
    on(window, 'pointermove', (e: PointerEvent) => this.padMove(e));
    on(window, 'pointerup', (e: PointerEvent) => this.padUp(e.pointerId));
    on(window, 'pointercancel', (e: PointerEvent) => this.padUp(e.pointerId));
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
    this.padsEl.remove();
  }

  private get tap(): boolean {
    return touchScheme() === 'tap';
  }

  private px(): number {
    return Math.max(40, (this.el.clientWidth || window.innerWidth) * this.range);
  }

  private release(): void {
    this.pointer = -1;
    this.touch = 0;
  }

  private begin(id: number, x: number, keep: boolean, y = this.lastY): void {
    if (!keep || this.pointer === -1) this.heldFor = 0;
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
    // The tap scheme only listens to its pads (pointer events, below).
    if (this.tap) return;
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
    if (!this.enabled || this.tap) return;
    e.preventDefault();
    this.begin(MOUSE, e.clientX, false, e.clientY);
  }

  private move(e: PointerEvent): void {
    if (this.pointer === MOUSE) this.drag(e.clientX, e.clientY);
  }

  private up(_e: PointerEvent): void {
    if (this.pointer === MOUSE) this.release();
  }

  /* ── tap pads ── */

  private padDown(i: number, e: PointerEvent): void {
    if (!this.enabled || !this.tap) return;
    e.preventDefault();
    e.stopPropagation();
    const p = this.pads[i];
    // A touch is captured by the element it starts on; let go of that, so sliding off the pad fires pointerleave.
    try {
      if (p.el.hasPointerCapture(e.pointerId)) p.el.releasePointerCapture(e.pointerId);
    } catch {
      /* not captured */
    }
    p.ids.add(e.pointerId);
    this.tapChange = performance.now();
  }

  private padMove(e: PointerEvent): void {
    // Belt and braces for browsers that keep the capture: a finger well outside its pad has let go of it.
    for (const p of this.pads) {
      if (!p.ids.has(e.pointerId)) continue;
      const r = p.el.getBoundingClientRect();
      const m = 10;
      if (e.clientX < r.left - m || e.clientX > r.right + m || e.clientY < r.top - m || e.clientY > r.bottom + m) {
        p.ids.delete(e.pointerId);
        this.tapChange = performance.now();
      }
    }
  }

  private padUp(id: number): void {
    for (const p of this.pads) if (p.ids.delete(id)) this.tapChange = performance.now();
  }

  /** The tap ramp: thumb share after holding one pad for `t` seconds. */
  private ramp(t: number): number {
    const [, lo, hi] = this.view.zone;
    const mid = (lo + hi) / 2;
    const top = Math.max(mid, hi - 0.02);
    const rise = Math.max(0.05, TAP.rise);
    if (t <= rise) {
      // Ease out: moves at once (a dab steers), arrives softly in the middle of the sweet zone.
      const u = t / rise;
      return mid * (1 - (1 - u) * (1 - u));
    }
    if (!(TAP.creep > 0)) return mid;
    const u = clamp((t - rise) / TAP.creep, 0, 1);
    return mid + (top - mid) * u * u * (3 - 2 * u);
  }

  private key(e: KeyboardEvent, down: boolean): void {
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (down && e.repeat) return;
    if (down) this.keys.add(k);
    else this.keys.delete(k);
    this.tapChange = performance.now();
    if (!down) return;
    if (k === 'Escape' || k === 'p') this.onPause?.();
    if (!this.enabled) return;
    if (k === 'r') this.onReset?.();
    if (k === 'c') this.onCamera?.();
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' '].includes(k)) e.preventDefault();
  }

  /** Call once per rendered frame. */
  update(dt: number): void {
    const tap = this.tap;
    const left = this.keys.has('a') || this.keys.has('ArrowLeft');
    const right = this.keys.has('d') || this.keys.has('ArrowRight');
    const keyWant = (left ? 1 : 0) - (right ? 1 : 0);
    const inp = this.input;
    const view = this.view;
    let v = 0;
    let held = false;
    let pad = 0;
    if (tap) {
      // Pads (and, at a desk, the keys pressing them). Both at once = straight.
      if (this.pointer !== -1) this.release();
      const l = this.pads[0].ids.size > 0 || left;
      const r = this.pads[1].ids.size > 0 || right;
      const dir = this.enabled ? (l ? 1 : 0) - (r ? 1 : 0) : 0;
      const now = performance.now();
      if (dir !== this.tapDir) {
        this.tapDir = dir;
        // The ramp starts at the press itself (a slow frame does not make it jump), if that was just now.
        const since = (now - this.tapChange) / 1000;
        this.tapT = since >= 0 && since < 0.25 ? since : 0;
      } else if (dir !== 0) this.tapT += dt;
      held = this.enabled && (l || r);
      pad = dir;
      if (dir !== 0) {
        this.tapSteer = dir * this.ramp(this.tapT);
      } else this.tapSteer = 0;
      this.heldFor = held ? this.heldFor + dt : 0;
      v = this.tapSteer;
      this.keySteer = 0;
    } else {
      for (const p of this.pads) p.ids.clear();
      this.tapDir = 0;
      this.tapSteer = 0;
      // Keys are on/off: ease them in the way a thumb travels, and let go quickly.
      const rate = keyWant === 0 ? 6 : Math.sign(keyWant) !== Math.sign(this.keySteer) && this.keySteer !== 0 ? 7 : 2.6;
      this.keySteer += Math.max(-rate * dt, Math.min(rate * dt, keyWant - this.keySteer));
      held = this.pointer !== -1;
      this.heldFor = held ? this.heldFor + dt : 0;
      // Screen x grows to the right; the input is positive to the left.
      v = held ? -this.touch : this.keySteer;
    }
    v = this.enabled ? clamp(v, -1, 1) : 0;
    inp.steer = v;
    inp.throttle = 0;
    inp.brake = 0;
    inp.handbrake = false;
    inp.gearUp = false;
    inp.gearDown = false;
    view.mode = tap ? 'tap' : 'swipe';
    view.held = held && this.enabled;
    view.drag = v;
    view.heldFor = view.held ? this.heldFor : 0;
    view.pad = pad;
    // (The touch layer fills the window, so client coordinates are already its own.)
    view.px = this.px();
    view.x0 = this.originX;
    view.x = this.lastX;
    view.y = this.lastY;
    this.drawPads(tap && this.enabled, pad, v);
  }

  /** The pads' look: shown in the tap scheme during a run, pressed state, and the gauge of how much is asked. */
  private drawPads(show: boolean, pad: number, v: number): void {
    this.padsEl.classList.toggle('on', show);
    if (!show) return;
    const [steerEnd, lo, hi] = this.view.zone;
    this.pads.forEach((p, i) => {
      const side = i === 0 ? 1 : -1;
      const down = pad === side;
      const a = down ? Math.abs(v) : 0;
      const key = `${down}|${p.ids.size > 0}|${a.toFixed(3)}|${lo.toFixed(3)}|${hi.toFixed(3)}`;
      if (key === p.key) return;
      p.key = key;
      p.el.classList.toggle('down', down || (p.ids.size > 0 && pad === 0));
      p.sweet.setAttribute('d', ringPath(lo, hi));
      p.amt.setAttribute('d', ringPath(0, a));
      p.amt.classList.toggle('in', a >= lo && a <= hi + 0.01);
      p.amt.classList.toggle('steer', a > steerEnd && a < lo);
      const [kx, ky] = ringAt(a);
      p.knob.setAttribute('cx', kx.toFixed(2));
      p.knob.setAttribute('cy', ky.toFixed(2));
      p.knob.style.display = down ? '' : 'none';
    });
  }
}
