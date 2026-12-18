/**
 * 运行平台差异：网页版（浏览器 / Claude 产物页）和小红书小工具版（`npm run build:mini`）。
 *
 * 小工具容器禁用 fetch / localStorage 回退 / 剪贴板 / navigator.vibrate，改用 window.xhs.miniTool 的端能力
 * （本地缓存 Storage、vibrateShort、getWindowInfo、setKeepScreenOn）。`__MINITOOL__` 是构建时常量：
 * 网页版构建里小工具分支整段被删掉，小工具构建里浏览器存储那一支整段被删掉（包里不留 localStorage 调用）。
 */
declare const __MINITOOL__: boolean;
export const MINI: boolean = typeof __MINITOOL__ !== 'undefined' && __MINITOOL__;

type Res = { errMsg?: string; data?: string; keys?: string[] } & Record<string, unknown>;
type MiniTool = Record<string, ((arg?: Record<string, unknown>) => Promise<Res>) | undefined>;

const mt = (): MiniTool | null => {
  const x = (window as unknown as { xhs?: { miniTool?: MiniTool } }).xhs;
  return (x && x.miniTool) || null;
};
const call = async (name: string, arg?: Record<string, unknown>): Promise<Res | null> => {
  const m = mt();
  const f = m && m[name];
  if (typeof f !== 'function') return null;
  try {
    return await f.call(m, arg);
  } catch {
    return null;
  }
};

// ---------------------------------------------------------------- 键值存储
/** 小工具版：启动时一次读进内存，之后同步读、异步写回容器缓存。没有容器 Storage 时只存在内存里（不回退到浏览器存储）。 */
const mem = new Map<string, string>();
const PREFIX = 'thumb-gt';

export const initStore = async (): Promise<void> => {
  if (!MINI) return;
  const info = await call('getStorageInfo');
  const keys = info && Array.isArray(info.keys) ? info.keys.filter((k) => typeof k === 'string' && k.startsWith(PREFIX)) : [];
  await Promise.all(
    keys.map(async (key) => {
      const r = await call('getStorage', { key });
      if (r && typeof r.data === 'string' && r.data) mem.set(key, r.data);
    }),
  );
};

export const store = {
  get(key: string): string | null {
    if (MINI) return mem.get(key) ?? null;
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  /** 写入；返回 false 表示这台设备上没能保存。 */
  set(key: string, value: string): boolean {
    if (MINI) {
      mem.set(key, value);
      if (!mt()?.setStorage) return false;
      void call('setStorage', { key, data: value });
      return true;
    }
    try {
      window.localStorage.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  },
};

// ---------------------------------------------------------------- 震动
export type Strength = 'light' | 'medium' | 'heavy';
/** 小工具版的震动：容器只有三档短震和一个长震，不能自定义时长。返回 false 表示没有这项能力。 */
export const miniBuzz = (s: Strength): boolean => {
  const m = mt();
  if (!m || typeof m.vibrateShort !== 'function') return false;
  void call('vibrateShort', { type: s });
  return true;
};

// ---------------------------------------------------------------- 窗口与常亮
type Rect = { top: number; bottom: number; left: number; right: number } | null;

/** 小工具版：顶部安全区取「胶囊 / 返回等宿主按钮的下沿」和系统安全区的较大值，写进 --safe-area-inset-top。 */
export const fitWindow = async (): Promise<void> => {
  if (!MINI) return;
  const w = await call('getWindowInfo');
  if (!w) return;
  const safe = w.safeArea as Rect;
  const btns = (w.menuButtons || {}) as Record<string, Rect>;
  const cap = btns.capsule;
  let top = safe ? safe.top : 0;
  const hostBtns = cap ? [cap] : [btns.back, btns.me, btns.share];
  for (const b of hostBtns) if (b && b.bottom > top) top = b.bottom + 4;
  const root = document.documentElement.style;
  root.setProperty('--safe-area-inset-top', `${Math.round(top)}px`);
  const wh = typeof w.windowHeight === 'number' ? w.windowHeight : 0;
  if (safe && wh) root.setProperty('--safe-area-inset-bottom', `${Math.max(0, Math.round(wh - safe.bottom))}px`);
};

let screenOn = false;
/** 比赛中保持屏幕常亮（9.55+），离开比赛时撤销。 */
export const keepScreenOn = (on: boolean): void => {
  if (!MINI || on === screenOn) return;
  screenOn = on;
  void call('setKeepScreenOn', { keepScreenOn: on });
};
