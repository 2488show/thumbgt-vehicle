/**
 * What the player chose, kept between visits, and the feel numbers that can be turned while the game runs.
 *
 * The tunables follow the ohmygame "game-tuning" convention: a flat list of { id, label, value, min, max, step }
 * (the same list is shipped as public/tuning.json) and a global `window.__OHMYGAME_TUNING__.set(id, value)`.
 */
import { CONTROL_PRESETS } from '../core/controls';
import { ARC, PILOT } from '../physics/CarSim';
import { FEEL_PRESETS, type FeelPreset } from '../physics/feelPresets';

export interface Settings {
  carId: string;
  trackId: string;
  laps: number;
  rivals: number;
  /** 0 新手, 1 熟练, 2 老手 */
  level: number;
  volume: number;
  muted: boolean;
  /** Render scale 0.6..1 (multiplies the device pixel ratio, itself capped at 2). */
  quality: number;
  best: Record<string, number>;
  /** Only the sliders that differ from the chosen feel preset (see `baseValues`). */
  tuning: Record<string, number>;
  seenHelp: boolean;
  /** Id of the chosen feel preset (src/physics/feelPresets.ts); '' = none chosen, the sliders' own defaults. */
  feel: string;
  /** Buzz the phone (Android vibrate; the iPhone switch trick). */
  vibrate: boolean;
  /** A short flash at the screen edge and a jolt of the gauge in place of (or with) the buzz. */
  flash: boolean;
  /** The little chassis gauge (suspension, tyre loads, weight). */
  chassis: boolean;
  /** The thumb guide: where the thumb landed, where it is, the steering and sweet stretches. */
  thumbGuide: boolean;
  /** Best drift total per course:car. */
  driftBest: Record<string, number>;
}

const KEY = 'thumb-gt.v5';

export const defaultSettings = (): Settings => ({ carId: 'jifeng', trackId: 'brands-touge', laps: 2, rivals: 3, level: 1, volume: 0.8, muted: false, quality: 1, best: {}, tuning: {}, seenHelp: false, feel: '', vibrate: true, flash: true, chassis: true, thumbGuide: true, driftBest: {} });

export const loadSettings = (): Settings => {
  const s = defaultSettings();
  try {
    const raw = window.localStorage.getItem(KEY);
    if (raw) Object.assign(s, JSON.parse(raw) as Partial<Settings>);
  } catch {
    /* private mode or sandbox without storage: play with defaults */
  }
  return s;
};

export const saveSettings = (s: Settings): void => {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* nothing to do */
  }
};

export const LEVELS = [
  { name: '新手', ai: 0.12 },
  { name: '熟练', ai: 0.62 },
  { name: '老手', ai: 1 },
];

export interface Tunable {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
}

/** Things outside the driver aids that a tunable can reach. */
export interface TuningTargets {
  range(share: number): void;
  camera(key: 'dist' | 'height' | 'fov' | 'slide', v: number): void;
}

export const TUNABLES: Tunable[] = [
  { id: 'touch.range', label: '拇指行程（占屏幕宽度的比例，越小越灵敏）', value: 0.22, min: 0.15, max: 0.6, step: 0.01 },
  { id: 'pilot.gripZone', label: '行程里有多少是“只转向不甩尾”', value: 0.55, min: 0.15, max: 0.7, step: 0.01 },
  { id: 'pilot.driftMax', label: '拉到底的甩尾角（弧度，0.72 ≈ 41°）', value: 0.72, min: 0.4, max: 1.05, step: 0.01 },
  { id: 'arc.kb', label: '车头跟手的快慢（越大越跟手）', value: 120, min: 40, max: 260, step: 5 },
  { id: 'arc.kd', label: '车头的稳重感（越大越不晃）', value: 20, min: 8, max: 40, step: 1 },
  { id: 'arc.grip', label: '转弯能力（g，越大弯越好过）', value: 2.2, min: 0.7, max: 2.6, step: 0.05 },
  { id: 'arc.gripDrift', label: '甩尾时多出来的转弯能力', value: 0.35, min: 0, max: 1, step: 0.05 },
  { id: 'arc.scrub', label: '甩尾掉速（g，0 = 不掉）', value: 0.03, min: 0, max: 0.6, step: 0.01 },
  { id: 'arc.sweetPush', label: '甜区里甩尾时的加速（g）', value: 0.22, min: 0, max: 0.6, step: 0.01 },
  { id: 'arc.thrust', label: '额外加速（g，0 = 只靠发动机）', value: 0.5, min: 0, max: 0.8, step: 0.01 },
  { id: 'arc.entry', label: '自动入弯速度（越大进弯越快，越要自己收）', value: 0.84, min: 0.5, max: 1.3, step: 0.01 },
  { id: 'pilot.exitBoost', label: '出弯助推（0 = 关）', value: 1, min: 0, max: 1.5, step: 0.05 },
  { id: 'pilot.edgeHelp', label: '路边回拉（快碰边时往路中间带；0 = 关）', value: 1, min: 0, max: 1.2, step: 0.05 },
  { id: 'game.arcade', label: '手感模型（1 = 开；0 = 硬核模式，真实轮胎物理）', value: 1, min: 0, max: 1, step: 1 },
  { id: 'game.timeScale', label: '整体速度（1 = 真实时间）', value: 1.3, min: 1, max: 2.5, step: 0.05 },
  { id: 'camera.dist', label: '镜头·距离（倍数）', value: 1, min: 0.6, max: 1.8, step: 0.02 },
  { id: 'camera.height', label: '镜头·高度（倍数）', value: 1, min: 0.5, max: 3, step: 0.02 },
  { id: 'camera.fov', label: '镜头·视角（倍数）', value: 1, min: 0.75, max: 1.3, step: 0.01 },
  { id: 'camera.blur', label: '速度模糊的强度', value: 1, min: 0, max: 2, step: 0.05 },
  { id: 'body.motion', label: '车身动作的夸张程度（1 = 真实幅度）', value: 2.2, min: 1, max: 4, step: 0.1 },
];

/** Numbers the picture reads directly. */
export const LOOK = { bodyMotion: 2.2, timeScale: 1.3, blur: 1 };

export const applyTunable = (id: string, value: number, targets: TuningTargets | null): void => {
  const t = TUNABLES.find((x) => x.id === id);
  if (!t || !Number.isFinite(value)) return;
  t.value = Math.min(t.max, Math.max(t.min, value));
  const v = t.value;
  const thumb = CONTROL_PRESETS.thumb;
  switch (id) {
    case 'touch.range':
      targets?.range(v);
      break;
    case 'pilot.gripZone':
      PILOT.gripZone = v;
      break;
    case 'pilot.driftMax':
      thumb.driftMax = v;
      break;
    case 'arc.kb':
      ARC.kb = v;
      break;
    case 'arc.kd':
      ARC.kd = v;
      break;
    case 'arc.grip':
      ARC.grip = v;
      break;
    case 'arc.gripDrift':
      ARC.gripDrift = v;
      break;
    case 'arc.scrub':
      ARC.scrub = v;
      break;
    case 'arc.sweetPush':
      ARC.sweetPush = v;
      break;
    case 'arc.thrust':
      ARC.thrust = v;
      break;
    case 'arc.entry':
      ARC.entry = v;
      break;
    case 'pilot.exitBoost':
      thumb.exitBoost = v;
      break;
    case 'pilot.edgeHelp':
      thumb.edgeHelp = v;
      break;
    case 'game.arcade':
      thumb.arcade = v >= 0.5;
      break;
    case 'game.timeScale':
      LOOK.timeScale = v;
      break;
    case 'camera.dist':
      targets?.camera('dist', v);
      break;
    case 'camera.height':
      targets?.camera('height', v);
      break;
    case 'camera.fov':
      targets?.camera('fov', v);
      break;
    case 'camera.blur':
      LOOK.blur = v;
      break;
    case 'body.motion':
      LOOK.bodyMotion = v;
      break;
  }
};

/** Expose the tunables the way the ohmygame tuning panel expects, and re-apply anything saved earlier. */
export const installTuning = (settings: Settings, targets: TuningTargets, onChange: () => void): void => {
  targetsRef = targets;
  // Nothing is applied until the player picks a preset: the game starts as the sliders' defaults say.
  if (!presetOf(settings.feel)) settings.feel = '';
  prune(settings);
  applyAll(settings, targets);
  (window as unknown as { __OHMYGAME_TUNING__: unknown }).__OHMYGAME_TUNING__ = {
    schemaVersion: 1,
    values: TUNABLES,
    set(id: string, value: number): void {
      setTunable(settings, id, value, targets);
      onChange();
    },
    get(id: string): number | undefined {
      return TUNABLES.find((x) => x.id === id)?.value;
    },
  };
};

/* ───────────── [丁] storage, presets and "restore defaults" ───────────── */

/** The slider values as shipped (read before anything is applied). public/tuning.json is generated from TUNABLES. */
export const TUNABLE_DEFAULTS: Readonly<Record<string, number>> = Object.freeze(Object.fromEntries(TUNABLES.map((t) => [t.id, t.value])));

let targetsRef: TuningTargets | null = null;

export const presetOf = (id: string): FeelPreset | undefined => FEEL_PRESETS.find((p) => p.id === id);

/** What every slider is with no change of the player's own: the defaults, overlaid by the chosen feel preset. */
export const baseValues = (s: Settings): Record<string, number> => ({ ...TUNABLE_DEFAULTS, ...(presetOf(s.feel)?.values ?? {}) });

const same = (t: Tunable, a: number, b: number): boolean => Math.abs(a - b) < t.step * 0.5;

/** Drop stored sliders that equal the baseline, so a later change of a default reaches this player too. */
const prune = (s: Settings): void => {
  const base = baseValues(s);
  for (const [id, v] of Object.entries(s.tuning)) {
    const t = TUNABLES.find((x) => x.id === id);
    if (!t || !Number.isFinite(v) || (id in base && same(t, v, base[id]))) delete s.tuning[id];
  }
};

/** Apply baseline + the player's own changes to every slider. */
export const applyAll = (s: Settings, targets: TuningTargets | null = targetsRef): void => {
  const base = baseValues(s);
  for (const t of TUNABLES) applyTunable(t.id, s.tuning[t.id] ?? base[t.id] ?? t.value, targets);
};

/** One slider moved: apply it, and keep it in storage only if it differs from the baseline. */
export const setTunable = (s: Settings, id: string, value: number, targets: TuningTargets | null = targetsRef): void => {
  applyTunable(id, value, targets);
  const t = TUNABLES.find((x) => x.id === id);
  if (!t) return;
  const base = baseValues(s)[id] ?? t.value;
  if (same(t, t.value, base)) delete s.tuning[id];
  else s.tuning[id] = t.value;
};

/** Switch feel preset: the preset's numbers win over the player's own changes to the same sliders. */
export const choosePreset = (s: Settings, id: string, targets: TuningTargets | null = targetsRef): string => {
  const p = presetOf(id);
  if (!p) return '';
  s.feel = p.id;
  for (const k of Object.keys(p.values)) delete s.tuning[k];
  for (const q of FEEL_PRESETS) for (const k of Object.keys(q.values)) delete s.tuning[k];
  applyAll(s, targets);
  return p.note;
};

/** Every slider back to the chosen preset (or the shipped default where the preset says nothing). */
export const resetTuning = (s: Settings, targets: TuningTargets | null = targetsRef): void => {
  s.tuning = {};
  applyAll(s, targets);
};
