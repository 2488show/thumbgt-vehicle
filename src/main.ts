/**
 * 双指 GT — entry point. The simulation core (physics, AI, race director, track spline) descends from
 * APEX FORMULA (MIT © 2026 BridgeMind); everything the player sees, hears and touches is in src/game.
 *
 * [报告 9] 分步启动：这个入口只带车库界面（Menu + 设置 + 车 / 赛道数据，几十 KB），先把车库画出来、能点；
 * three.js、场景、物理、声音在 game.ts 这个异步包里，下载完再分几帧建赛道、预编译着色器，期间顶上一条细进度条。
 * 启动途中点了「出发」：显示「装车中…」，建好直接开这一局。
 */
import './polyfills';
import { MENU_CSS, Menu, type MenuCallbacks } from './game/Menu';
import { applyTunable, loadSettings, saveSettings } from './game/settings';
import { MINI, fitWindow, initStore, keepScreenOn } from './platform';

const style = document.createElement('style');
style.textContent = MENU_CSS + LOADBAR_CSS();
document.head.appendChild(style);

const canvas = document.getElementById('view') as HTMLCanvasElement;
const touch = document.getElementById('touch') as HTMLElement;
const ui = document.getElementById('ui') as HTMLElement;

function LOADBAR_CSS(): string {
  return '#loadbar{position:absolute;left:0;right:0;top:0;height:3px;z-index:50;pointer-events:none;transition:opacity .4s}#loadbar i{display:block;height:100%;width:0;background:var(--sun);box-shadow:0 0 6px var(--sun);transition:width .25s}#loadbar b{position:absolute;right:8px;top:5px;font:700 11px var(--zh);color:var(--sun);opacity:.85;text-shadow:1px 1px 0 var(--ink)}';
}

const bar = document.createElement('div');
bar.id = 'loadbar';
bar.innerHTML = '<i></i><b></b>';
const progress = (label: string, frac: number): void => {
  performance.mark(`boot:${label || '完成'}:${Math.round(frac * 100)}`); // 测量脚本（tools/perf）按这些标记分段
  (bar.firstChild as HTMLElement).style.width = `${Math.round(Math.max(0.03, frac) * 100)}%`;
  (bar.lastChild as HTMLElement).textContent = label ? `${label}…` : '';
  if (frac >= 1) {
    bar.style.opacity = '0';
    setTimeout(() => bar.remove(), 500);
  }
};

// 小工具版：先把容器缓存里的存档读进内存、按宿主按钮调好顶部安全区，再画车库。网页版这两步什么也不做。
const start = (): void => {
  const settings = loadSettings();
  // Game 到之前，车库界面的回调先在这里接住：换车 / 选项照样存档，「出发」记下来。
  let target: MenuCallbacks | null = null;
  let pendingStart = false;
  const cb: MenuCallbacks = {
    onCar: (id) => target?.onCar(id),
    onRev: () => target?.onRev(),
    onStart: () => {
      if (target) target.onStart();
      else {
        pendingStart = true;
        menu.showLoading(true);
      }
    },
    onChange: () => (target ? target.onChange() : saveSettings(settings)),
    onResume: () => target?.onResume(),
    onRestart: () => target?.onRestart(),
    onQuit: () => target?.onQuit(),
    onEndEndless: () => target?.onEndEndless(),
    onTune: (id, v) => {
      if (target) return target.onTune(id, v);
      applyTunable(id, v, null);
      settings.tuning[id] = v;
      saveSettings(settings);
    },
    onUi: () => target?.onUi(),
  };
  const menu = new Menu(ui, settings, cb);
  menu.showGarage();
  ui.appendChild(bar);
  progress('载入', 0.04);
  document.getElementById('boot')?.remove();

  const fail = (err: unknown): void => {
    const b = document.createElement('div');
    b.id = 'boot';
    b.textContent = `启动失败：这台设备的浏览器可能不支持 WebGL。(${err instanceof Error ? err.message : String(err)})`;
    document.getElementById('app')?.appendChild(b);
  };

  const boot = async (): Promise<void> => {
    const mod = await import('./game/boot/gameEntry');
    style.textContent += mod.HUD_CSS;
    progress('铺赛道', 0.08);
    let game: InstanceType<typeof mod.Game>;
    try {
      game = new mod.Game(canvas, touch, ui, {
        settings,
        attachMenu: (c) => {
          target = c;
          if (pendingStart) {
            pendingStart = false;
            setTimeout(() => c.onStart(), 0);
          }
          return menu;
        },
        progress,
      });
    } catch (err) {
      fail(err);
      throw err;
    }
    await game.ready;
    // Handle for automated playtests; the game itself never reads it.
    (window as unknown as { __game: typeof game }).__game = game;
  };
  void boot().catch((err) => {
    console.error(err);
    if (!document.getElementById('boot')) fail(err);
  });
};
void Promise.all([initStore(), fitWindow()]).then(start, start);
if (MINI) {
  keepScreenOn(true);
  document.addEventListener('visibilitychange', () => keepScreenOn(document.visibilityState === 'visible'));
}
