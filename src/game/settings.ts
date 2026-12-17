/**
 * What the player chose, kept between visits, and the feel numbers that can be turned while the game runs.
 *
 * The tunables follow the ohmygame "game-tuning" convention: a flat list of { id, label, value, min, max, step }
 * (the same list is shipped as public/tuning.json) and a global `window.__OHMYGAME_TUNING__.set(id, value)`.
 */
import { CONTROL_PRESETS } from '../core/controls';
import { ARC, PILOT } from '../physics/feelParams';
import { FEEL_PRESETS, type FeelPreset } from '../physics/feelPresets';
import { COURSES } from '../core/courses';
import type { TrackDefinition } from '../core/types';

/** [界声] Courses offered in the garage: the rally stages. Flat circuits and the test mountain road are hidden. */
export const inGarage = (c: TrackDefinition): boolean => !c.flat && c.id !== 'brands-touge';
export const GARAGE_COURSES: TrackDefinition[] = COURSES.filter(inGarage);

export interface Settings {
  /** 赛段（一条赛段计时、奖牌、影子车）或无限公路（不停地开，记里程）。 */
  mode: 'stage' | 'endless';
  carId: string;
  trackId: string;
  /** Laps, rivals and their level belonged to circuit races; a stage is one run alone. Kept so old saves load. */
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
  /** Sound with the iPhone's silent switch on (true), at the cost of pausing other apps' music; or mix with it (false). */
  loud: boolean;
  /** A short flash at the screen edge and a jolt of the gauge in place of (or with) the buzz. */
  flash: boolean;
  /** The little chassis gauge (suspension, tyre loads, weight). */
  chassis: boolean;
  /** The thumb guide: where the thumb landed, where it is, the steering and sweet stretches. */
  thumbGuide: boolean;
  /** Best drift total per course:car. */
  driftBest: Record<string, number>;
  /** Endless road: longest distance (km) and best drift total per course:car. */
  endlessBestKm: Record<string, number>;
  endlessBestDrift: Record<string, number>;
  /** Default view in a stage: behind the car, or the first-person cockpit (where the camera has one). */
  view: 'chase' | 'cockpit';
  /** [界] How the thumb drives on a touch screen: 'swipe' = hold anywhere and drag sideways; 'tap' = hold the ◀ ▶ pads. */
  control: TouchScheme;
  /** [界] Control schemes whose first-race tip has been shown. */
  taught: TouchScheme[];
  /** [界声] The first-race tip on the stored drift charge (漂移攒能量 · 开进加速带自动放) has been shown. */
  taughtBoost: boolean;
}

/** [界] The two touch schemes (see Controls.ts). */
export type TouchScheme = 'swipe' | 'tap';
export const SCHEME_NAME: Record<TouchScheme, string> = { swipe: '滑动', tap: '点按' };
/** [界] The first-race tip for each scheme. */
export const SCHEME_TIP: Record<TouchScheme, string> = {
  swipe: '按住屏幕任意处，左右拉 = 车尾甩多少 · 松手回正',
  tap: '按住 ◀ ▶ 甩尾：按得越久甩得越多 · 松手回正',
};

const KEY = 'thumb-gt.v6';

export const defaultSettings = (): Settings => ({ mode: 'stage', endlessBestKm: {}, endlessBestDrift: {}, carId: 'jifeng', trackId: 'rally-test', laps: 2, rivals: 3, level: 1, volume: 0.8, muted: false, quality: 1, best: {}, tuning: {}, seenHelp: false, feel: 'grippy', vibrate: true, loud: true, flash: true, chassis: true, thumbGuide: true, driftBest: {}, view: 'cockpit', control: 'tap', taught: [], taughtBoost: false });

export const loadSettings = (): Settings => {
  const s = defaultSettings();
  try {
    const raw = window.localStorage.getItem(KEY);
    if (raw) Object.assign(s, JSON.parse(raw) as Partial<Settings>);
  } catch {
    /* private mode or sandbox without storage: play with defaults */
  }
  // Only two feel presets are left (拟真, 次拟真): a save that points at one that was removed gets 次拟真.
  if (s.feel !== 'rally' && s.feel !== 'grippy') s.feel = 'grippy';
  if (s.mode !== 'stage' && s.mode !== 'endless') s.mode = 'stage';
  // [界] Saves from before the two touch schemes: dragging, and its tip already seen if the old help was.
  if (s.control !== 'swipe' && s.control !== 'tap') s.control = 'swipe';
  if (!Array.isArray(s.taught)) s.taught = s.seenHelp ? ['swipe'] : [];
  if (typeof s.taughtBoost !== 'boolean') s.taughtBoost = false;
  // [界声] The garage lists rally stages only: a save pointing at a hidden course (flat circuits, the test mountain
  // road) starts on 秋林砂石 instead. (The courses stay in the code for the regression tests.)
  if (!GARAGE_COURSES.some((c) => c.id === s.trackId)) s.trackId = 'rally-test';
  live = s;
  return s;
};

/** [界] The settings object the game plays with (the one loadSettings handed out), read by Controls each frame. */
let live: Settings | null = null;
export const touchScheme = (): TouchScheme => (live?.control === 'tap' ? 'tap' : 'swipe');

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
  /** [丙] Any `camera.*` slider: the key is the part after `camera.` (see CAM in Camera.ts). */
  camera(key: string, v: number): void;
}

export const TUNABLES: Tunable[] = [
  { id: 'touch.range', label: '拇指行程（占屏幕宽度的比例，越小越灵敏）', value: 0.22, min: 0.15, max: 0.6, step: 0.01 },
  { id: 'tap.rise', label: '点按：按住多久从转向升到甜区中间（秒）', value: 0.45, min: 0.15, max: 1.2, step: 0.05 },
  { id: 'tap.creep', label: '点按：再按住多久升到甜区上沿（秒，0 = 停在甜区中间）', value: 1, min: 0, max: 3, step: 0.1 },
  { id: 'pilot.gripZone', label: '行程里有多少是“只转向不甩尾”', value: 0.55, min: 0.15, max: 0.7, step: 0.01 },
  { id: 'pilot.driftMax', label: '拉到底的甩尾角（弧度，0.72 ≈ 41°）', value: 0.72, min: 0.4, max: 1.05, step: 0.01 },
  { id: 'arc.kb', label: '车头跟手的快慢（越大越跟手）', value: 90, min: 40, max: 260, step: 5 },
  { id: 'arc.kd', label: '车头的稳重感（越大越不晃）', value: 16, min: 8, max: 40, step: 1 },
  { id: 'arc.grip', label: '柏油上的转弯能力（g，砂石泥雪按路面摩擦打折）', value: 2.1, min: 0.7, max: 2.6, step: 0.05 },
  { id: 'arc.gripDrift', label: '甩尾时多出来的转弯能力', value: 0.35, min: 0, max: 1, step: 0.05 },
  { id: 'arc.scrub', label: '甩尾掉速（g，0 = 不掉）', value: 0.03, min: 0, max: 0.6, step: 0.01 },
  { id: 'arc.sweetPush', label: '甜区里甩尾时的加速（g）', value: 0.22, min: 0, max: 0.6, step: 0.01 },
  { id: 'arc.entry', label: '自动入弯速度（越大进弯越快，越要自己收）', value: 0.84, min: 0.5, max: 1.3, step: 0.01 },
  { id: 'pilot.exitBoost', label: '出弯助推（0 = 关）', value: 1, min: 0, max: 1.5, step: 0.05 },
  { id: 'pilot.edgeHelp', label: '护栏救险（贴近护栏还往外走时拉回；0 = 关）', value: 1, min: 0, max: 1.2, step: 0.05 },
  { id: 'arc.rollCentre', label: '侧向力作用高度（米，越高侧倾越小、越不容易抬轮；真车 0.16 到 0.22）', value: 0.21, min: 0, max: 0.4, step: 0.01 },
  { id: 'arc.circle', label: '驱动和刹车占用转弯抓地的比例（0 = 不占，驱动形式差异来自这里）', value: 0.6, min: 0, max: 1, step: 0.05 },
  { id: 'game.timeScale', label: '整体速度（1 = 真实时间）', value: 1, min: 1, max: 2.5, step: 0.05 },
  { id: 'camera.dist', label: '镜头·距离（倍数）', value: 0.84, min: 0.6, max: 1.8, step: 0.02 },
  { id: 'camera.height', label: '镜头·高度（倍数）', value: 0.84, min: 0.5, max: 3, step: 0.02 },
  { id: 'camera.fov', label: '镜头·视角（倍数）', value: 1, min: 0.75, max: 1.3, step: 0.01 },
  { id: 'camera.blur', label: '速度模糊的强度', value: 1.7, min: 0, max: 2, step: 0.05 },
  // [丙] 镜头动作和画面反馈（1 = 设计值，0 = 关）
  { id: 'camera.slide', label: '镜头·跟行进方向（1）还是跟车头（0）', value: 1, min: 0, max: 1, step: 0.05 },
  { id: 'camera.kick', label: '镜头·加速下沉后拉、刹车抬起前压', value: 2, min: 0, max: 2, step: 0.05 },
  { id: 'camera.shift', label: '镜头·换挡顿一下', value: 2, min: 0, max: 2, step: 0.05 },
  { id: 'camera.boost', label: '镜头·出弯助推冲刺和闪光', value: 0.3, min: 0, max: 2, step: 0.05 },
  { id: 'camera.roll', label: '镜头·过弯侧倾', value: 1.55, min: 0, max: 2, step: 0.05 },
  { id: 'camera.buzz', label: '镜头·高速路面震动', value: 2, min: 0, max: 2, step: 0.05 },
  { id: 'camera.vert', label: '镜头·跟起伏的快慢（赫兹，小 = 更稳）', value: 4.6, min: 0.8, max: 6, step: 0.1 },
  { id: 'camera.lines', label: '画面·速度线', value: 1.65, min: 0, max: 2, step: 0.05 },
  { id: 'camera.near', label: '画面·路边近景掠过', value: 2, min: 0, max: 2, step: 0.05 },
  { id: 'body.motion', label: '车身动作的夸张程度（1 = 真实幅度）', value: 1, min: 1, max: 4, step: 0.1 },
  // [收尾] 第 7 轮美术项（vis/artTune.ts 写进各模块，运行中立刻生效）
  { id: 'lens.dof', label: '画面·景深强度（远近处柔化，0 = 关）', value: 0.15, min: 0, max: 2, step: 0.05 },
  { id: 'lens.dofRange', label: '画面·对焦清楚范围（米，追车时车前后这么远都清楚）', value: 4.7, min: 0.5, max: 8, step: 0.1 },
  { id: 'lens.vol', label: '画面·体积光强度（穿过树缝的光柱和逆光尘雾）', value: 2.4, min: 0, max: 3, step: 0.05 },
  { id: 'lens.lut', label: '画面·调色查找表强度（0 = 不用拟合的调色）', value: 0.85, min: 0, max: 1, step: 0.05 },
  { id: 'lens.ao', label: '画面·环境光遮蔽强度（贴地、墙角的接触暗部）', value: 1, min: 0, max: 2, step: 0.05 },
  { id: 'lens.grain', label: '画面·胶片颗粒', value: 0.026, min: 0, max: 0.05, step: 0.002 },
  { id: 'lens.mblur', label: '画面·相机动态模糊（快门比例）', value: 0.8, min: 0, max: 1.5, step: 0.05 },
  { id: 'sky.cloudAmount', label: '天空·云量（倍数）', value: 1, min: 0, max: 1.6, step: 0.05 },
  { id: 'sky.cloudSpeed', label: '天空·云速（倍数）', value: 1, min: 0, max: 4, step: 0.1 },
  { id: 'sky.cloudShadow', label: '天空·地面云影强度（倍数）', value: 1, min: 0, max: 2, step: 0.05 },
  { id: 'sky.glare', label: '天空·日轮眩光（倍数）', value: 1, min: 0, max: 3, step: 0.05 },
  { id: 'mountain.haze', label: '远山·雾化（倍数，越大越淡越蓝）', value: 1, min: 0.5, max: 1.6, step: 0.05 },
  { id: 'veg.backlight', label: '植被·树冠逆光透亮', value: 0.35, min: 0, max: 1.5, step: 0.05 },
  { id: 'veg.windAmp', label: '植被·风力', value: 1, min: 0, max: 3, step: 0.05 },
  { id: 'car.dirtMax', label: '车身·脏污上限（0 = 一直干净）', value: 0.6, min: 0, max: 1, step: 0.05 },
  { id: 'car.dirtRate', label: '车身·变脏速度（每 30 米向上限靠近的比例）', value: 0.024, min: 0, max: 0.1, step: 0.002 },
  { id: 'car.reflStrength', label: '车身·车漆动态反射强度', value: 0.8, min: 0, max: 2, step: 0.05 },
  { id: 'fx.softDist', label: '尘雾·贴地软边距离（团大小的倍数）', value: 0.3, min: 0.05, max: 1, step: 0.05 },
  { id: 'cockpit.portraitFov', label: '车内·竖屏视场角（度）', value: 96, min: 88, max: 104, step: 1 },
  { id: 'cockpit.landPitch', label: '车内·横屏俯仰（度，负数往下看）', value: -8, min: -12, max: -2, step: 0.5 },
  { id: 'fx.tailFlare', label: '加速·尾灯爆亮倍数（放能那一下，相对平时）', value: 5, min: 1, max: 8, step: 0.5 },
  { id: 'fx.tailHaze', label: '加速·尾灯光雾强度（雾和扬尘里更明显）', value: 1, min: 0, max: 2.5, step: 0.05 },
  { id: 'fx.tailTrail', label: '加速·尾焰拖影长度（倍数，0 = 关）', value: 1, min: 0, max: 2.5, step: 0.05 },
  { id: 'fx.heat', label: '加速·尾灯后方热浪强度（0 = 关）', value: 1, min: 0, max: 3, step: 0.1 },
  { id: 'audio.codriverVol', label: '声音·领航员音量', value: 1, min: 0, max: 2, step: 0.05 },
  { id: 'audio.codriverLead', label: '声音·领航员提前量（秒）', value: 2.6, min: 1.5, max: 4.5, step: 0.1 },
  { id: 'audio.fxVol', label: '声音·音效总音量（不含领航员）', value: 1, min: 0, max: 1.5, step: 0.05 },
];

/** [收尾] 美术调参的落点：Game 在装调参面板之前挂上 vis/artTune.ts（本文件不引用画面代码，物理测试也读它）。 */
export const ART_TUNE: { apply: ((id: string, v: number) => boolean) | null } = { apply: null };

/** [报告 8] 声音调参：Sound.ts 每帧读。 */
export const AUDIO_TUNE = { codriverVol: 1, codriverLead: 2.6, fxVol: 1 };

/** [界] The tap pads' ramp (Controls.ts): seconds from straight to the middle of the sweet zone, then on to its top. */
export const TAP = { rise: 0.45, creep: 1 };

/** Numbers the picture reads directly. */
export const LOOK = { bodyMotion: 2.2, timeScale: 1, blur: 1 };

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
    case 'tap.rise':
      TAP.rise = v;
      break;
    case 'tap.creep':
      TAP.creep = v;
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
    case 'arc.rollCentre':
      ARC.rollCentre = v;
      break;
    case 'arc.circle':
      ARC.circle = v;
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
      targets?.camera('blur', v);
      break;
    case 'body.motion':
      LOOK.bodyMotion = v;
      break;
    case 'audio.codriverVol':
      AUDIO_TUNE.codriverVol = v;
      break;
    case 'audio.codriverLead':
      AUDIO_TUNE.codriverLead = v;
      break;
    case 'audio.fxVol':
      AUDIO_TUNE.fxVol = v;
      break;
    default:
      // [丙] the camera sliders added with Camera.ts
      if (id.startsWith('camera.')) targets?.camera(id.slice(7), v);
      else ART_TUNE.apply?.(id, v);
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
