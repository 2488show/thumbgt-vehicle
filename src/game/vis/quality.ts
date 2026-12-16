/**
 * 画质档：所有视觉包共用的一个开关（渲染管线包负责实现自动降档，其他包只读）。
 *
 * - 'high'：桌面 / 新旗舰手机，全部效果打开；
 * - 'mid' ：主流手机，默认档；
 * - 'low' ：旧手机，关阴影、减半植被、关光柱等。
 *
 * 用法：import { visQuality, onQualityChange } from './vis/quality';
 *   const n = visQuality() === 'low' ? 400 : 1200;
 * 场景是在开局时搭好的，所以大多数包只在搭场景时读一次即可；需要实时切换的（后期、阴影）用 onQualityChange。
 *
 * [光] 自动降档：
 * - 开局按设备粗猜一个档（`guessQuality`）：触屏小屏 → mid，其余 → high。以后由专门的性能团队换成真正的设备识别。
 * - 设置里的「画面精细度」（settings.quality，0.5..1）同时是上限：≥ 0.9 最高 high，≥ 0.7 最高 mid，更低只有 low。
 * - 比赛中每 2 秒左右看一次：超过 35% 的帧慢于 1/45 秒就降一档；连续 20 秒稳定（慢帧 < 3%）且低于上限就试着升一档，
 *   升上去以后 6 秒内又慢就退回并锁住，不再来回跳。
 * - 降档以后 Game 原有的「降分辨率」照常起作用（先降效果，再降像素）。
 */
export type VisQuality = 'high' | 'mid' | 'low';

let current: VisQuality = 'high';
const listeners = new Set<(q: VisQuality) => void>();

export const visQuality = (): VisQuality => current;

/** 0..1 的密度系数：high 1，mid 0.7，low 0.4。给植被、碎石、物品数量乘用。 */
export const visDensity = (): number => (current === 'high' ? 1 : current === 'mid' ? 0.7 : 0.4);

export const setVisQuality = (q: VisQuality): void => {
  if (q === current) return;
  current = q;
  for (const f of listeners) f(q);
};

export const onQualityChange = (f: (q: VisQuality) => void): (() => void) => {
  listeners.add(f);
  return () => listeners.delete(f);
};

/* ───────── [光] 自动降档 ───────── */

const RANK: Record<VisQuality, number> = { low: 0, mid: 1, high: 2 };
const BY_RANK: VisQuality[] = ['low', 'mid', 'high'];

let cap: VisQuality = 'high';
let slow = 0;
let fast = 0;
let goodFor = 0;
let sinceUp = 99;
let locked = false;
/** 地址里带 #q=high / #q=mid / #q=low 时固定档位（测试、截图用），不自动调。 */
let pinned: VisQuality | null = null;

/** 开局粗猜：触屏且短边小于 900 像素的当手机（mid），其余 high。 */
export const guessQuality = (): VisQuality => {
  if (typeof window === 'undefined') return 'high';
  const m = /[#&]q=(high|mid|low)/.exec(window.location.hash);
  if (m) {
    pinned = m[1] as VisQuality;
    return pinned;
  }
  const touch = 'ontouchstart' in window || (navigator.maxTouchPoints ?? 0) > 0;
  const short = Math.min(window.screen?.width ?? 1920, window.screen?.height ?? 1080);
  return touch && short < 900 ? 'mid' : 'high';
};

/** 设置里的「画面精细度」（0.5..1）→ 档位上限，并把当前档压到上限以内。 */
export const setQualityCap = (fine: number): void => {
  cap = fine >= 0.9 ? 'high' : fine >= 0.7 ? 'mid' : 'low';
  if (pinned) return;
  if (RANK[current] > RANK[cap]) setVisQuality(cap);
};

/** 开局：猜一个档，压到上限以内。 */
export const initQuality = (fine: number): void => {
  const g = guessQuality();
  cap = fine >= 0.9 ? 'high' : fine >= 0.7 ? 'mid' : 'low';
  setVisQuality(pinned ?? (RANK[g] > RANK[cap] ? cap : g));
};

/** 比赛中每帧报一次帧时间（秒）。前几秒（着色器编译）由调用方跳过。 */
export const reportFrame = (dt: number): void => {
  if (pinned || dt <= 0 || dt > 0.25) return;
  if (dt > 1 / 45) slow++;
  else fast++;
  sinceUp += dt;
  const n = slow + fast;
  if (n < 120) return;
  const share = slow / n;
  const span = n / 60;
  slow = 0;
  fast = 0;
  const r = RANK[current];
  if (share > 0.35 && r > 0) {
    // 刚升上去就又慢：退回并锁住。
    if (sinceUp < 6) locked = true;
    goodFor = 0;
    setVisQuality(BY_RANK[r - 1]);
    return;
  }
  if (share < 0.03) {
    goodFor += span;
    if (!locked && goodFor > 20 && r < RANK[cap]) {
      goodFor = 0;
      sinceUp = 0;
      setVisQuality(BY_RANK[r + 1]);
    }
  } else goodFor = 0;
};

/** 测试、截图用：window.__visQuality('low') 手动换档（同时固定，不再自动调）。 */
if (typeof window !== 'undefined') {
  (window as unknown as { __visQuality?: (q: VisQuality) => void }).__visQuality = (q: VisQuality) => {
    pinned = q;
    setVisQuality(q);
  };
}
