/**
 * 双指 GT — entry point. The simulation core (physics, AI, race director, track spline) descends from
 * APEX FORMULA (MIT © 2026 BridgeMind); everything the player sees, hears and touches is in src/game.
 */
import { Game } from './game/Game';
import { HUD_CSS } from './game/Hud';
import { MENU_CSS } from './game/Menu';

const style = document.createElement('style');
style.textContent = HUD_CSS + MENU_CSS;
document.head.appendChild(style);

const canvas = document.getElementById('view') as HTMLCanvasElement;
const touch = document.getElementById('touch') as HTMLElement;
const ui = document.getElementById('ui') as HTMLElement;

const boot = (): void => {
  try {
    const game = new Game(canvas, touch, ui);
    // Handle for automated playtests; the game itself never reads it.
    (window as unknown as { __game: Game }).__game = game;
    document.getElementById('boot')?.remove();
  } catch (err) {
    const b = document.getElementById('boot');
    if (b) b.textContent = `启动失败：这台设备的浏览器可能不支持 WebGL。(${err instanceof Error ? err.message : String(err)})`;
    throw err;
  }
};
// One frame for the "loading" line to paint before the course is built.
requestAnimationFrame(() => setTimeout(boot, 20));
