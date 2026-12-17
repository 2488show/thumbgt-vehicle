// Usage: node shot.mjs <distDir> <outPrefix> <w> <h> [steps...]   steps: garage | race:<seconds> | steer:<-1..1>:<seconds> | key:<Key>:<seconds> | eval:<js>
import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
import { spawn } from 'node:child_process';
const [dist, out, Ws, Hs, ...steps] = process.argv.slice(2);
const W = Number(Ws || 1280), H = Number(Hs || 720);
// 端口由系统分一个空闲的（以前在 5300–5599 随机，几个工作目录同时截图会连到别人的服务器）。
import { createServer } from 'node:net';
const port = await new Promise((ok) => { const t = createServer(); t.listen(0, '127.0.0.1', () => { const p = t.address().port; t.close(() => ok(p)); }); });
const srv = spawn('node', [''+new URL('./serve.mjs', import.meta.url).pathname+'', dist, String(port)], { stdio: 'ignore' });
await new Promise(r => setTimeout(r, 400));
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1, hasTouch: false });
const logs = [];
page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${m.text().slice(0, 300)}`); });
page.on('pageerror', e => logs.push('[pageerror] ' + String(e.stack || e).slice(0, 600)));
let n = 0;
const shot = async (name) => { await page.screenshot({ path: `${out}-${String(n++).padStart(2, '0')}-${name}.jpg`, type: 'jpeg', quality: 82 }); };
const state = () => page.evaluate(() => { const d = window.__game?.debug; if (!d) return null; const w = d.world; const c = w ? w.cars[0] : null; return { phase: d.phase, fps: +d.fps.toFixed(1), tris: d.triangles, calls: d.calls, race: w ? w.race.phase : null, t: w ? +w.time.toFixed(1) : 0, v: c ? Math.round(c.speedAbs * 3.6) : 0, s: c ? Math.round(c.track.s) : 0, lat: c ? +c.track.lateral.toFixed(1) : 0, gear: c ? c.engine.gear : 0, rpm: c ? Math.round(c.engine.rpm) : 0, pos: w ? w.race.entryByCar[0]?.position : 0 }; });
try {
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__game, null, { timeout: 60000 });
  await page.waitForTimeout(1500);
  for (const step of steps) {
    const [kind, a, b] = step.split(':');
    if (kind === 'garage') { await shot('garage'); console.log('garage', JSON.stringify(await state())); }
    else if (kind === 'start') { await page.evaluate(() => { void window.__game.debug.start(); }); await page.waitForFunction(() => window.__game.debug.phase !== 'loading' && window.__game.debug.phase !== 'garage', null, { timeout: 90000 }); }
    else if (kind === 'wait') { await page.waitForTimeout(Number(a) * 1000); }
    else if (kind === 'until') { await page.waitForFunction((ph) => window.__game.debug.phase === ph, a, { timeout: Number(b || 120) * 1000 }).catch(() => console.log('timeout waiting for', a)); }
    else if (kind === 'simtime') { await page.waitForFunction((t) => (window.__game.debug.world?.time ?? 0) >= t, Number(a), { timeout: 600000 }).catch(() => console.log('timeout simtime', a)); }
    else if (kind === 'shot') { await shot(a || 'shot'); console.log(a || 'shot', JSON.stringify(await state())); }
    else if (kind === 'steer') { const x = W * 0.3, y = H * 0.6; await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x - Number(a) * 70, y, { steps: 3 }); await page.waitForTimeout(Number(b) * 1000); await page.mouse.up(); }
    else if (kind === 'key') { await page.keyboard.down(a); await page.waitForTimeout(Number(b) * 1000); await page.keyboard.up(a); }
    else if (kind === 'eval') { console.log('eval', JSON.stringify(await page.evaluate(step.slice(5)))); }
    else if (kind === 'click') { await page.click(step.slice(6)).catch(e => console.log('click fail', String(e).slice(0, 120))); await page.waitForTimeout(300); }
  }
} catch (e) { console.log('ERR', String(e).slice(0, 600)); }
console.log(logs.slice(0, 30).join('\n'));
await browser.close();
srv.kill();
