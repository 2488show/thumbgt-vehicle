// 加载性能测量（报告 9）。用法：
//   node tools/perf/load.mjs [dist] [--track=rally-test] [--runs=1] [--no-throttle] [--json=out.json] [--sizes-only]
// 1) 构建产物体积：总量、JS 原始 / gzip / brotli、贴图 / 音频 / 查找表；
// 2) 无头浏览器（软件 GL）在模拟手机 4G（9 Mbps / 170 ms）+ CPU 4 倍节流下：
//    首次绘制、首次可交互（车库「出发」按钮可见且主线程空闲）、车库 3D 画面出现、首屏下载字节、
//    点「出发」→ 进入发车（phase=grid）、开局 4 秒最长帧 / 长任务、显存里的贴图总量、全部下载字节。
// 服务器对 html/js/json/css 做 gzip（和一般静态托管一致），其余原样。
import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const args = process.argv.slice(2);
const opt = (k, d) => { const a = args.find((x) => x.startsWith(`--${k}=`)); return a ? a.split('=').slice(1).join('=') : d; };
const flag = (k) => args.includes(`--${k}`);
const dist = path.resolve(args.find((a) => !a.startsWith('--')) || 'dist');
const track = opt('track', 'rally-test');
const runs = Number(opt('runs', '1'));
const throttle = !flag('no-throttle');
const clickMode = opt('click', 'tti'); // tti：按钮一出现就点（玩家最快的开局）；scene：等车库 3D 画面再点

/* ───────── 1. 体积 ───────── */
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const files = walk(dist);
const kb = (n) => +(n / 1024).toFixed(1);
const sizes = { totalKB: 0, js: [], jsRaw: 0, jsGz: 0, jsBr: 0, byKind: {} };
for (const f of files) {
  const buf = fs.readFileSync(f);
  sizes.totalKB += buf.length;
  const rel = path.relative(dist, f);
  const kind = /\.js$/.test(f) ? 'js' : /assets\/tex\//.test(rel) ? 'tex' : /assets\/audio\//.test(rel) ? 'audio' : /assets\/lut\//.test(rel) ? 'lut' : /basis|draco/.test(rel) ? 'decoder' : 'other';
  sizes.byKind[kind] = (sizes.byKind[kind] ?? 0) + buf.length;
  if (/\.js$/.test(f)) {
    const gz = zlib.gzipSync(buf, { level: 9 }).length;
    const br = zlib.brotliCompressSync(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } }).length;
    sizes.js.push({ file: rel, raw: kb(buf.length), gz: kb(gz), br: kb(br) });
    sizes.jsRaw += buf.length; sizes.jsGz += gz; sizes.jsBr += br;
  }
}
sizes.totalKB = kb(sizes.totalKB); sizes.jsRaw = kb(sizes.jsRaw); sizes.jsGz = kb(sizes.jsGz); sizes.jsBr = kb(sizes.jsBr);
for (const k in sizes.byKind) sizes.byKind[k] = kb(sizes.byKind[k]);
sizes.js.sort((a, b) => b.raw - a.raw);
console.log('## 体积 (KB)');
console.log(JSON.stringify({ total: sizes.totalKB, byKind: sizes.byKind, jsRaw: sizes.jsRaw, jsGz: sizes.jsGz, jsBr: sizes.jsBr }));
for (const j of sizes.js.slice(0, 12)) console.log(`  ${j.file.padEnd(44)} raw ${j.raw}  gz ${j.gz}  br ${j.br}`);
if (flag('sizes-only')) process.exit(0);

/* ───────── 2. 浏览器 ───────── */
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.mp3': 'audio/mpeg', '.ktx2': 'image/ktx2', '.wasm': 'application/wasm', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.opus': 'audio/ogg' };
const gzCache = new Map();
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const f = path.join(dist, p);
  if (!f.startsWith(dist) || !fs.existsSync(f)) { res.writeHead(404); res.end('nf'); return; }
  const ext = path.extname(f);
  const head = { 'content-type': types[ext] || 'application/octet-stream', 'cache-control': 'no-store' };
  if (/\.(html|js|json|css)$/.test(f) && /gzip/.test(req.headers['accept-encoding'] || '')) {
    let z = gzCache.get(f);
    if (!z) { z = zlib.gzipSync(fs.readFileSync(f), { level: 9 }); gzCache.set(f, z); }
    res.writeHead(200, { ...head, 'content-encoding': 'gzip', 'content-length': z.length });
    res.end(z);
    return;
  }
  const b = fs.readFileSync(f);
  res.writeHead(200, { ...head, 'content-length': b.length });
  res.end(b);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

// 页面里装的探针：显存（按纹理对象记各级 mip 字节）、逐帧时间、长任务。
const probe = () => {
  const P = (window.__perf = { tex: 0, texN: 0, rb: 0, frames: [], long: [], marks: {}, taps: [] });
  addEventListener('pointerdown', (e) => P.taps.push([e.timeStamp, performance.now()]), true);
  const BPP = { 0x8058: 4, 0x8c43: 4, 0x881a: 8, 0x8814: 16, 0x8229: 1, 0x822b: 2, 0x88f0: 4, 0x81a6: 4, 0x8cac: 4, 0x822d: 2, 0x822f: 4, 0x822e: 4, 0x8051: 4, 0x8c41: 4, 0x8c3a: 4, 0x881b: 8, 0x8d48: 4, 0x81a5: 2, 0x1908: 4, 0x1907: 4, 0x1903: 1 };
  const CH = { 0x1908: 4, 0x1907: 3, 0x1903: 1, 0x8227: 2, 0x1909: 1, 0x190a: 2, 0x1902: 4, 0x84f9: 4 };
  const TYPE = { 0x1401: 1, 0x1406: 4, 0x140b: 2, 0x8d61: 2, 0x1405: 4, 0x84fa: 4 };
  const SIZES = new Map();
  for (const C of [window.WebGL2RenderingContext, window.WebGLRenderingContext]) {
    if (!C) continue;
    const pr = C.prototype;
    const sizes = SIZES; P.dump = () => [...sizes.entries()].map(([t, s]) => [t.__d, [...s.values()].reduce((a, b) => a + b, 0)]).sort((a, b) => b[1] - a[1]);
    const bound = new WeakMap();
    const cur = (gl, target) => { const m = bound.get(gl); return m && m.get(`${m.get('unit') ?? 0}:${target === 0x8513 || (target >= 0x8515 && target <= 0x851a) ? 0x8513 : target}`); };
    const add = (gl, target, level, bytes) => {
      const t = cur(gl, target); if (!t) return;
      let s = sizes.get(t); if (!s) { s = new Map(); sizes.set(t, s); P.texN++; }
      const key = `${target}:${level}`;
      P.tex += bytes - (s.get(key) ?? 0); s.set(key, bytes);
    };
    const oAT = pr.activeTexture; pr.activeTexture = function (u) { let m = bound.get(this); if (!m) bound.set(this, (m = new Map())); m.set('unit', u - 0x84c0); return oAT.call(this, u); };
    const oBT = pr.bindTexture; pr.bindTexture = function (tg, t) { let m = bound.get(this); if (!m) bound.set(this, (m = new Map())); m.set(`${m.get('unit') ?? 0}:${tg}`, t); return oBT.call(this, tg, t); };
    const oDT = pr.deleteTexture; pr.deleteTexture = function (t) { const s = t && sizes.get(t); if (s) { for (const v of s.values()) P.tex -= v; P.texN--; sizes.delete(t); } return oDT.call(this, t); };
    const oTI = pr.texImage2D; pr.texImage2D = function (...a) {
      try {
        const [tg, lv, ifmt] = a; let w, h, fmt, ty;
        if (a.length >= 8) { w = a[3]; h = a[4]; fmt = a[6]; ty = a[7]; } else { fmt = a[3]; ty = a[4]; const s = a[5]; w = s.videoWidth || s.naturalWidth || s.width; h = s.videoHeight || s.naturalHeight || s.height; }
        const bpp = BPP[ifmt] && ifmt !== fmt ? BPP[ifmt] : (CH[fmt] ?? 4) * (TYPE[ty] ?? 1);
        add(this, tg, lv, w * h * bpp); const t = cur(this, tg); if (t && !t.__d) t.__d = `I ${w}x${h} f${ifmt.toString(16)} tg${tg.toString(16)}`;
      } catch {}
      return oTI.apply(this, a);
    };
    if (pr.texStorage2D) { const o = pr.texStorage2D; pr.texStorage2D = function (tg, levels, ifmt, w, h) { try { let b = 0, W = w, H = h; for (let i = 0; i < levels; i++) { b += W * H * (BPP[ifmt] ?? 4); W = Math.max(1, W >> 1); H = Math.max(1, H >> 1); } add(this, tg, 'S', b * (tg === 0x8513 ? 6 : 1)); const t = cur(this, tg); if (t) t.__d = `S ${w}x${h} L${levels} f${ifmt.toString(16)} tg${tg.toString(16)}`; } catch {} return o.apply(this, arguments); }; }
    if (pr.texStorage3D) { const o = pr.texStorage3D; pr.texStorage3D = function (tg, levels, ifmt, w, h, d) { try { let b = 0, W = w, H = h; for (let i = 0; i < levels; i++) { b += W * H * d * (BPP[ifmt] ?? 4); W = Math.max(1, W >> 1); H = Math.max(1, H >> 1); } add(this, tg, 'S', b); const t = cur(this, tg); if (t) t.__d = `S3 ${w}x${h}x${d} L${levels} f${ifmt.toString(16)}`; } catch {} return o.apply(this, arguments); }; }
    if (pr.texImage3D) { const o = pr.texImage3D; pr.texImage3D = function (tg, lv, ifmt, w, h, d) { try { add(this, tg, lv, w * h * d * (BPP[ifmt] ?? 4)); } catch {} return o.apply(this, arguments); }; }
    const oC = pr.compressedTexImage2D; pr.compressedTexImage2D = function (tg, lv, ifmt, w, h, b, data) { try { add(this, tg, lv, data ? data.byteLength : 0); P.compressed = (P.compressed ?? 0) + 1; } catch {} return oC.apply(this, arguments); };
    if (pr.renderbufferStorageMultisample) { const o = pr.renderbufferStorageMultisample; pr.renderbufferStorageMultisample = function (tg, s, ifmt, w, h) { P.rb += w * h * (BPP[ifmt] ?? 4) * Math.max(1, s); return o.apply(this, arguments); }; }
  }
  // 着色器：每次 linkProgram 的时刻、同步等编译结果（getProgramParameter / getShaderParameter 等）花的时间
  P.links = []; P.waits = [];
  for (const C of [window.WebGL2RenderingContext, window.WebGLRenderingContext]) {
    if (!C) continue;
    const pr = C.prototype;
    const oS = pr.shaderSource; pr.shaderSource = function (sh, src) { const m = /#define SHADER_NAME (.*)/.exec(src) || /#define SHADER_TYPE (.*)/.exec(src); const us = src.match(/uniform [^;]+;/g) || []; sh.__n = (m && m[1].trim()) || `${src.length}ch ${us.slice(-2).join(' ')}`; return oS.call(this, sh, src); };
    const oA = pr.attachShader; pr.attachShader = function (prog, sh) { prog.__n = (prog.__n ? prog.__n + '+' : '') + sh.__n; return oA.call(this, prog, sh); };
    const oL = pr.linkProgram; pr.linkProgram = function (prog) { P.links.push(performance.now()); (P.linkNames ??= []).push([performance.now(), prog.__n]); return oL.call(this, prog); };
    for (const k of ['getProgramParameter', 'getShaderParameter', 'getProgramInfoLog', 'getShaderInfoLog', 'getUniformLocation', 'getActiveUniform', 'getActiveAttrib', 'getAttribLocation']) {
      const o = pr[k]; if (!o) continue;
      pr[k] = function (...a) { const t = performance.now(); const r = o.apply(this, a); const d = performance.now() - t; if (d > 2) P.waits.push([t, d]); return r; };
    }
  }
  let last = 0;
  const loop = (t) => { if (last) P.frames.push([t, t - last]); last = t; if (!P.gridT) { const ph = window.__game?.debug?.phase; if (ph === 'grid' || ph === 'race') P.gridT = performance.now(); } requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) P.long.push([e.startTime, e.duration]); }).observe({ type: 'longtask', buffered: true }); } catch {}
};

const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });

const one = async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  await ctx.addInitScript(probe);
  await ctx.addInitScript((tr) => { try { if (!sessionStorage.getItem('perf.set')) { localStorage.setItem('thumb-gt.v6', JSON.stringify({ trackId: tr, seenHelp: true, taught: ['tap'], taughtBoost: true })); sessionStorage.setItem('perf.set', '1'); } } catch {} }, track);
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  if (throttle) {
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 170, downloadThroughput: (9e6 / 8), uploadThroughput: (1.5e6 / 8) });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  }
  const reqs = new Map();
  let t0 = 0;
  cdp.on('Network.requestWillBeSent', (e) => { if (!t0) t0 = e.timestamp; reqs.set(e.requestId, { url: e.request.url.replace(/^http:\/\/127\.0\.0\.1:\d+\//, ''), start: e.timestamp }); });
  cdp.on('Network.loadingFinished', (e) => { const r = reqs.get(e.requestId); if (r) { r.bytes = e.encodedDataLength; r.end = e.timestamp; } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 300)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });
  // 选赛道：和玩家一样写进存档（键名见 settings.ts）
  const nav0 = Date.now();
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'commit' });
  const bytesUntil = (tMs) => { let b = 0; for (const r of reqs.values()) if (r.end && (r.end - t0) * 1000 <= tMs) b += r.bytes; return b; };
  // 「出发」按钮可见（车库界面画出来了）
  // 同一次轮询里把按钮位置也取回来（另发一次 evaluate 要等主线程空出来，会把点击推迟到启动的长任务之后）
  const box = await (await page.waitForFunction(() => { const b = document.querySelector('.menu .go'); if (!b || b.offsetParent === null || !document.querySelector('.menu.on')) return null; const r = b.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, t: performance.now() }; }, null, { timeout: 600000, polling: 50 })).jsonValue();
  const tButton = Math.round(box.t);
  const fcp = await page.evaluate(() => Math.round(performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? -1));
  let garageTex = 0, tScene = -1;
  if (clickMode === 'scene') {
    // 等车库 3D 画面（场景 + 车）出现再点「出发」
    await page.waitForFunction(() => window.__game?.debug?.phase === 'garage' && (window.__game.debug.calls ?? 0) > 0, null, { timeout: 600000, polling: 100 });
    tScene = await page.evaluate(() => Math.round(performance.now()));
    await page.waitForTimeout(300);
    garageTex = await page.evaluate(() => window.__perf.tex);
  }
  // 点「出发」（真实鼠标点击：按钮中心）。首次可交互 = 按钮出现时间 + 这一下点击等主线程的时间（输入延迟）。
  if (clickMode === 'scene') Object.assign(box, await page.locator('.menu .go').boundingBox());
  const clickAt = Date.now() - nav0;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForFunction(() => window.__perf.taps.length > 0, null, { timeout: 600000, polling: 50 });
  const [tapTs, tapRun] = await page.evaluate(() => window.__perf.taps[0]);
  const inputDelay = Math.round(tapRun - tapTs);
  // 首次可交互：按钮一出现就点，页面真正处理这一下的时刻（从导航开始算）。主线程忙的时候，连这次点击的派发都要等。
  const tti = clickMode === 'tti' ? Math.round(tapRun) : -1;
  const bytesTTI = bytesUntil(tButton);
  await page.waitForFunction(() => { const p = window.__game?.debug?.phase; return p === 'grid' || p === 'race'; }, null, { timeout: 600000, polling: 50 });
  const gridAt = await page.evaluate(() => { const P = window.__perf; return P.gridT || performance.now(); });
  const timeline = await page.evaluate(() => { const ev = [...performance.getEntriesByType('mark').filter((m) => m.name.startsWith('boot:')).map((m) => [m.startTime, m.name]), ...window.__perf.long.map(([t, d]) => [t, `long ${Math.round(d)}`]), [window.__perf.gridT ?? 0, 'grid']]; return ev.sort((a, b) => a[0] - b[0]).map(([t, n]) => `${Math.round(t)} ${n}`); });
  if (flag('timeline')) console.log(timeline.join('\n'));
  const blockAfterButton = await page.evaluate((t) => Math.round(Math.max(0, ...window.__perf.long.filter(([s]) => s >= t).map(([, d]) => d))), tButton - 50);
  // 开局 4 秒：逐帧
  await page.waitForTimeout(4000);
  const p = await page.evaluate((g) => { const P = window.__perf; const fr = P.frames.filter(([t]) => t >= g); const d = fr.map((f) => f[1]).sort((a, b) => a - b); return { n: d.length, med: d[Math.floor(d.length / 2)] ?? 0, max: d[d.length - 1] ?? 0, over100: d.filter((x) => x > 100).length, first3: fr.slice(0, 3).map((f) => Math.round(f[1])), long: P.long.filter(([t]) => t >= g).map(([, x]) => Math.round(x)), tex: P.tex, texN: P.texN, linksAfterGrid: P.links.filter((t) => t >= g).length, linkNamesAfter: (P.linkNames ?? []).filter(([t]) => t >= g).map(([, n]) => n), linksBeforeGrid: P.links.filter((t) => t < g).length, waitAfterGrid: Math.round(P.waits.filter(([t]) => t >= g).reduce((a, [, d]) => a + d, 0)), waitBeforeGrid: Math.round(P.waits.filter(([t]) => t < g).reduce((a, [, d]) => a + d, 0)), rb: P.rb, compressed: P.compressed ?? 0, top: P.dump().slice(0, 14).map(([d, b]) => `${d} ${(b / 1048576).toFixed(1)}MB`) }; }, gridAt);
  // 后台再等一会儿，记总下载
  await page.waitForTimeout(3000);
  const allBytes = [...reqs.values()].reduce((s, r) => s + (r.bytes ?? 0), 0);
  const byType = {};
  for (const r of reqs.values()) { const k = /\.js/.test(r.url) ? 'js' : /tex\//.test(r.url) ? 'tex' : /audio\//.test(r.url) ? 'audio' : /lut\//.test(r.url) ? 'lut' : /basis|\.wasm/.test(r.url) ? 'decoder' : 'other'; byType[k] = (byType[k] ?? 0) + (r.bytes ?? 0); }
  const firstBytes = {};
  for (const r of reqs.values()) if (r.end && (r.end - t0) * 1000 <= tButton) { const k = /\.js/.test(r.url) ? 'js' : /tex\//.test(r.url) ? 'tex' : /audio\//.test(r.url) ? 'audio' : 'other'; firstBytes[k] = (firstBytes[k] ?? 0) + r.bytes; }
  const out = {
    track, throttle,
    clickMode, fcpMs: fcp, buttonMs: tButton, ttiMs: tti, garageSceneMs: tScene, longestBlockUntilGridMs: blockAfterButton,
    firstScreenKB: kb(bytesTTI), firstScreenByType: Object.fromEntries(Object.entries(firstBytes).map(([k, v]) => [k, kb(v)])),
    clickAt, inputDelayMs: inputDelay, clickToGridMs: Math.round(gridAt - clickAt), navToGridMs: Math.round(gridAt),
    shaders: { linkedBeforeGrid: p.linksBeforeGrid, linkedInFirst4sOfRace: p.linksAfterGrid, syncWaitBeforeGridMs: p.waitBeforeGrid, syncWaitInFirst4sOfRaceMs: p.waitAfterGrid, namesInRace: p.linkNamesAfter },
    raceFrames: { n: p.n, medianMs: Math.round(p.med), maxMs: Math.round(p.max), over100: p.over100, first3: p.first3, longTasks: p.long.slice(0, 12) },
    texGPU_MB_garage: +(garageTex / 1048576).toFixed(1), texGPU_MB_race: +(p.tex / 1048576).toFixed(1), texObjects: p.texN, texTop: p.top, compressedUploads: p.compressed, renderbufMB: +(p.rb / 1048576).toFixed(1),
    downloadedKB: kb(allBytes), downloadedByType: Object.fromEntries(Object.entries(byType).map(([k, v]) => [k, kb(v)])), requests: reqs.size,
    texFiles: [...reqs.values()].filter((r) => /tex\/|lut\//.test(r.url)).map((r) => r.url.split('/').pop()).sort().join(' '),
    errors: errors.slice(0, 5),
  };
  await ctx.close();
  return out;
};

const results = [];
for (let i = 0; i < runs; i++) { const r = await one(); results.push(r); console.log('## 运行', i + 1); console.log(JSON.stringify(r, null, 1)); }
await browser.close();
server.close();
const j = opt('json', '');
if (j) fs.writeFileSync(j, JSON.stringify({ sizes, results }, null, 1));
