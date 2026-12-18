// 小工具包自测：模拟容器的 CSP（禁内联脚本、禁 eval、禁 fetch/XHR）和 window.xhs.miniTool，跑车库 → 开一局 → 重开页面看存档。
// 用法：node tools/minitool/check.mjs <dist-mini> <输出前缀>
import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
const [dist, out] = process.argv.slice(2);
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self'; font-src 'self'; connect-src 'none'; worker-src 'none'; object-src 'none'; frame-src 'none'";
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.webp': 'image/webp', '.png': 'image/png', '.json': 'application/json' };
const srv = http.createServer((req, res) => {
  const p = path.join(path.resolve(dist), decodeURIComponent(req.url.split('?')[0]).replace(/\/$/, '/index.html'));
  if (!p.startsWith(path.resolve(dist)) || !fs.existsSync(p)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(p)] || 'application/octet-stream', 'Content-Security-Policy': CSP });
  fs.createReadStream(p).pipe(res);
});
await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
const url = `http://127.0.0.1:${srv.address().port}/`;
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
const saved = {};
const mock = (initial) => {
  const mem = Object.assign({}, initial);
  const calls = (window.__xhsCalls = []);
  const ok = (name, extra) => Promise.resolve(Object.assign({ errMsg: name + ':ok' }, extra || {}));
  window.__xhsMem = mem;
  window.xhs = { miniTool: {
    getStorageInfo: () => (calls.push('getStorageInfo'), ok('getStorageInfo', { keys: Object.keys(mem), usedBytes: 0, limitBytes: 10485760 })),
    getStorage: ({ key }) => (calls.push('getStorage:' + key), ok('getStorage', { data: mem[key] || '' })),
    setStorage: ({ key, data }) => (calls.push('setStorage:' + key), (mem[key] = data), ok('setStorage')),
    vibrateShort: ({ type }) => (calls.push('vibrateShort:' + type), ok('vibrateShort')),
    getWindowInfo: () => (calls.push('getWindowInfo'), ok('getWindowInfo', { windowWidth: 390, windowHeight: 844, statusBarHeight: 47, safeArea: { top: 47, bottom: 810, left: 0, right: 390, width: 390, height: 763 }, menuButtons: { capsule: { top: 51, bottom: 83, left: 296, right: 382, width: 86, height: 32 } } })),
    setKeepScreenOn: ({ keepScreenOn }) => (calls.push('setKeepScreenOn:' + keepScreenOn), ok('setKeepScreenOn')),
  } };
  window.__csp = [];
  document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI));
};
const run = async (label, initial, steps) => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  const logs = [];
  page.on('console', (m) => { if (m.type() === 'error') logs.push('[error] ' + m.text().slice(0, 300)); });
  page.on('pageerror', (e) => logs.push('[pageerror] ' + String(e.stack || e).slice(0, 500)));
  page.on('request', (r) => { if (!r.url().startsWith(url) && !r.url().startsWith('data:') && !r.url().startsWith('blob:')) logs.push('[外部请求] ' + r.url()); });
  await page.addInitScript(mock, initial);
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__game, null, { timeout: 90000 });
  await page.waitForTimeout(1500);
  await steps(page);
  const r = await page.evaluate(() => ({ calls: [...new Set(window.__xhsCalls)], csp: window.__csp, mem: Object.keys(window.__xhsMem), top: getComputedStyle(document.documentElement).getPropertyValue('--safe-area-inset-top') }));
  Object.assign(saved, await page.evaluate(() => window.__xhsMem));
  console.log(`== ${label}`, JSON.stringify(r));
  console.log(logs.slice(0, 20).join('\n') || '（无报错）');
  await page.close();
};
await run('第一次打开', {}, async (page) => {
  await page.screenshot({ path: `${out}-1-garage.jpg`, type: 'jpeg', quality: 80 });
  await page.evaluate(() => { window.__game.debug.settings.carId = 'chisun'; window.__game.debug.settings.volume = 0.42; });
  await page.evaluate(() => { void window.__game.debug.start(); });
  await page.waitForFunction(() => (window.__game.debug.world?.time ?? 0) >= 9, null, { timeout: 240000 }).catch(() => console.log('超时：比赛没跑到 9 秒'));
  await page.screenshot({ path: `${out}-2-race.jpg`, type: 'jpeg', quality: 80 });
  console.log('音频素材', await page.evaluate(() => Object.keys(window.__THUMBGT_AUDIO__ || {}).length));
});
await run('重开（读存档）', saved, async (page) => {
  console.log('读回的设置', JSON.stringify(await page.evaluate(() => ({ car: window.__game.debug.settings.carId, vol: window.__game.debug.settings.volume }))));
  await page.screenshot({ path: `${out}-3-reopen.jpg`, type: 'jpeg', quality: 80 });
});
await browser.close();
srv.close();
