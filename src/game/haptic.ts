/**
 * A buzz in the hand, and a flash for when there is no buzz.
 *
 * Android has navigator.vibrate. iPhones do not: there the only thing a web page can do is toggle a native switch
 * control, which the system answers with a light tap (Safari 17.4+ / iOS 18). Whether that tap also fires inside the
 * Claude app's web view, and whether it fires outside a tap of the finger (a gear change comes from the game loop,
 * not from a touch), is NOT verified: 待真机确认. That is why every event also has a visual stand-in (`HAPTIC.onFlash`:
 * a short flash at the screen edge and a jolt of the gauge), which the settings can switch on or off separately.
 */
import { MINI, miniBuzz } from '../platform';
let label: HTMLLabelElement | null = null;

const iosTick = (): void => {
  if (!label) {
    label = document.createElement('label');
    label.style.cssText = 'position:fixed;left:-99px;top:-99px;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.setAttribute('switch', '');
    label.appendChild(input);
    document.body.appendChild(label);
  }
  label.click();
};

/** True where the page has a real vibration interface (Android Chrome and friends). */
export const canVibrate = (): boolean => !MINI && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function';

/** Raw buzz: a pattern in ms (on, off, on…). On an iPhone each "on" becomes one tap, 70 ms apart. */
export const haptic = (pattern: number | number[] = 12): void => {
  try {
    if (MINI) {
      // 小工具容器：只有三档短震。按每一下的时长分档，多下的间隔 70 ms。
      const on = Array.isArray(pattern) ? pattern.filter((_, i) => i % 2 === 0) : [pattern];
      on.forEach((ms, i) => setTimeout(() => miniBuzz(ms <= 16 ? 'light' : ms <= 30 ? 'medium' : 'heavy'), i * 70));
      return;
    }
    if (canVibrate()) {
      navigator.vibrate(pattern);
      return;
    }
    const n = Array.isArray(pattern) ? Math.ceil(pattern.length / 2) : 1;
    for (let i = 0; i < n; i++) setTimeout(iosTick, i * 70);
  } catch {
    /* no haptics here */
  }
};

/** The events the hand should feel. */
export type Buzz = 'shiftUp' | 'shiftDown' | 'wall' | 'perfect' | 'boost' | 'test';

/** Upshift light, downshift heavy (two knocks), wall long and scaled by the hit, perfect slide a rising triple. */
const PATTERN: Record<Buzz, (k: number) => number | number[]> = {
  shiftUp: () => 14,
  shiftDown: () => [28, 34, 28],
  wall: (k) => Math.round(25 + 45 * Math.min(1, k)),
  perfect: () => [16, 28, 24, 28, 44],
  boost: () => 18,
  test: () => [20, 60, 20],
};

export const HAPTIC = {
  vibrate: true,
  flash: true,
  /** Set by the HUD: draws the visual stand-in. `k` 0..1 is the strength. */
  onFlash: null as ((kind: Buzz, k: number) => void) | null,
};

/** One game event: buzz and/or flash, as the settings say. */
export const buzz = (kind: Buzz, k = 1): void => {
  if (HAPTIC.vibrate) haptic(PATTERN[kind](k));
  if (HAPTIC.flash) HAPTIC.onFlash?.(kind, k);
};
