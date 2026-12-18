// 三张地图各开一局，确认贴图、声音都在：node tools/perf/maps.mjs <dist> [赛道...]
import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const [distArg, ...tracks0] = process.argv.slice(2);
const dist = path.resolve(distArg);
const tracks = tracks0.length ? tracks0 : ['rally-test', 'alpine-snow', 'sella-ronda'];
const types = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.mp3': 'audio/mpeg' };
const srv = http.createServer((q, r) => { let p = decodeURIComponent(new URL(q.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html'; const f = path.join(dist, p); if (!f.startsWith(dist) || !fs.existsSync(f)) { r.writeHead(404); r.end(); return; } r.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); });
await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
const manifest = JSON.parse(fs.readFileSync(path.join(dist, 'assets/audio/manifest.json'), 'utf8')).files;
const stems = new Set(manifest.map((f) => f.replace(/(?:_\d+)?\.mp3$/, '')));
for (const tr of tracks) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.addInitScript((tr) => localStorage.setItem('thumb-gt.v6', JSON.stringify({ trackId: tr, seenHelp: true, taught: ['tap'], taughtBoost: true })), tr);
  const page = await ctx.newPage();
  const bad = [], errs = [], got = [];
  page.on('response', (r) => { const u = r.url(); if (r.status() >= 400) bad.push(`${r.status()} ${u}`); else if (/assets\/(tex|lut|audio)\//.test(u)) got.push(u.split('/assets/')[1]); });
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 200)));
  page.on('console', (m) => { if (m.type() === 'error' || /加载失败/.test(m.text())) errs.push(m.text().slice(0, 200)); });
  await page.goto(`http://127.0.0.1:${srv.address().port}/`);
  await page.waitForSelector('.menu .go', { state: 'visible', timeout: 300000 });
  const box = await page.locator('.menu .go').boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForFunction(() => window.__game?.debug?.phase === 'race', null, { timeout: 600000, polling: 200 });
  await page.waitForLoadState('networkidle');
  // 声音分两批在后台下载解码：等素材库齐了（或 20 秒不再增长；软件渲染下每帧 2 秒多，解码回调要排队）
  await page.waitForFunction(() => { const s = window.__game.sound.bank; const n = s.size; const w = (window.__bk ??= { n: -1, t: 0 }); if (n !== w.n) { w.n = n; w.t = performance.now(); } return n >= 70 || performance.now() - w.t > 20000; }, null, { timeout: 120000, polling: 500 }).catch(() => {});
  const st = await page.evaluate(() => { const g = window.__game; const s = g.sound; return { track: g.debug.settings.trackId, phase: g.debug.phase, t: +(g.debug.world?.time ?? 0).toFixed(1), bank: s.bank.size, have: [...s.bank.bufs.keys()], loops: !!s.loops, ctx: s.ctx?.state ?? 'none' }; });
  const tex = got.filter((u) => /^(tex|lut)\//.test(u)).map((u) => u.split('/')[1]).sort();
  const aud = got.filter((u) => u.startsWith('audio/') && u.endsWith('.mp3')).length;
  const missing = [...stems].filter((x) => !st.have.includes(x)); const notFetched = manifest.filter((f) => !got.includes('audio/' + f)); delete st.have;
  console.log(JSON.stringify({ ...st, missing, notFetched, bankExpected: stems.size, audioFiles: `${aud}/${manifest.length}`, tex: tex.join(' '), bad, errs: errs.slice(0, 5) }));
  await ctx.close();
}
await b.close(); srv.close();
