// 固定机位截图（报告 9 画面对比）：node tools/perf/shots.mjs <dist> <输出目录> [机位...]
// 机位用游戏自带的 debug.setVisualShot（秋林 front / rear34 / chase_high / jump_air / garage_grid / cockpit_*，雪林 snow_*）。
// 每张前等贴图都下载完（网络空闲）并多画几帧。对比：python3 tools/perf/ssim.py <目录A> <目录B>
import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const [distArg, out, ...names] = process.argv.slice(2);
const dist = path.resolve(distArg);
const shots = names.length ? names : ['garage_grid', 'front', 'rear34', 'chase_high', 'cockpit_straight', 'cockpit_left', 'snow_front', 'snow_rear34', 'snow_cockpit_straight', 'snow_village'];
fs.mkdirSync(out, { recursive: true });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.mp3': 'audio/mpeg' };
const srv = http.createServer((q, r) => { let p = decodeURIComponent(new URL(q.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html'; const f = path.join(dist, p); if (!f.startsWith(dist) || !fs.existsSync(f)) { r.writeHead(404); r.end(); return; } r.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); });
await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox'] });
const page = await b.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
// 冻结 performance.now：植被风摆（sceneUniforms.uTime）、Post 的帧间隔都按它走，冻住以后两次截图的时间相位一致。
await page.addInitScript(() => { const t0 = performance.now(); performance.now = () => t0; });
await page.addInitScript(() => { Math.random = (() => { let s = 12345; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); })(); try { localStorage.setItem('thumb-gt.v6', JSON.stringify({ seenHelp: true, taught: ['tap'], taughtBoost: true, carId: 'jifeng' })); } catch {} });
const errs = [];
page.on('pageerror', (e) => errs.push(String(e)));
await page.goto(`http://127.0.0.1:${srv.address().port}/`);
await page.waitForFunction(() => window.__game?.debug?.phase === 'garage', null, { timeout: 300000 });
for (const n of shots) {
  await page.evaluate((n) => window.__game.debug.setVisualShot(n), n);
  await page.waitForLoadState('networkidle');
  // 至少画 4 帧（贴图到了以后的切换、阴影、环境图都要更新）
  await page.evaluate(() => new Promise((ok) => { let k = 0; const f = () => (++k >= 4 ? ok() : requestAnimationFrame(f)); requestAnimationFrame(f); }));
  await page.screenshot({ path: path.join(out, `${n}.png`) });
  console.log('shot', n);
}
console.log(errs.join('\n'));
await b.close(); srv.close();
