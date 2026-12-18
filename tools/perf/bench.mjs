// [性能 9] 渲染性能测量 + 「画面不变」截图。无头 Chrome（SwiftShader 软件渲染，启动方式同 tools/test/shot.mjs）。
//
// 测性能：node tools/perf/bench.mjs perf <distDir> <out.json> [tracks=rally-test,alpine-snow,sella-ronda] [frames=120] [views=chase,cockpit] [q=high]
//   每条路：固定种子、虚拟时钟（每帧固定 1/60 s）、#demo 脚本拇指开车；发车后热身 60 帧（着色器编译），
//   然后每个视角录 frames 帧。偶数帧量 JS（不插 gl.finish），奇数帧每趟渲染前后 gl.finish() 量 SwiftShader 分段耗时。
// 截图：node tools/perf/bench.mjs shots <distDir> <outDir> [names=front,rear34,...] [q=high]
//   虚拟时钟冻结、__freezeTime 打开（颗粒 / 体积光抖动固定），setVisualShot 摆好后截 PNG，逐像素可比。
import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import fs from 'node:fs';
import path from 'node:path';

const [mode, dist, out, ...rest] = process.argv.slice(2);
const opt = Object.fromEntries(rest.map((a) => [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]));
const W = Number(opt.w || 390), H = Number(opt.h || 844), DPR = Number(opt.dpr || 1);
const Q = opt.q || 'high';
const here = path.dirname(new URL(import.meta.url).pathname);
const probe = fs.readFileSync(path.join(here, 'probe.js'), 'utf8');

const port = await new Promise((ok) => { const t = createServer(); t.listen(0, '127.0.0.1', () => { const p = t.address().port; t.close(() => ok(p)); }); });
const srv = spawn('node', [path.join(here, '../test/serve.mjs'), dist, String(port)], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 400));
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox', '--autoplay-policy=no-user-gesture-required',
    '--enable-precise-memory-info', '--js-flags=--expose-gc --min-semi-space-size=64 --max-semi-space-size=64'] });

const baseSettings = { mode: 'stage', carId: 'jifeng', trackId: 'rally-test', laps: 1, rivals: 0, level: 1, volume: 0, muted: true, quality: 1, seenHelp: true, feel: 'grippy', vibrate: false, loud: false, flash: true, chassis: true, thumbGuide: false, view: 'chase', control: 'tap', taught: ['tap', 'boost', 'drag'], taughtBoost: true, best: {}, tuning: {}, driftBest: {}, endlessBestKm: {}, endlessBestDrift: {} };

async function openPage(settings, extraHash = '') {
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: DPR, hasTouch: false });
  const logs = [];
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${m.text().slice(0, 300)}`); });
  page.on('pageerror', (e) => logs.push('[pageerror] ' + String(e.stack || e).slice(0, 600)));
  await page.addInitScript(({ s, probe }) => {
    try { localStorage.setItem('thumb-gt.v6', JSON.stringify(s)); } catch {}
    // eslint-disable-next-line no-eval
    (0, eval)(probe);
  }, { s: settings, probe });
  await page.goto(`http://127.0.0.1:${port}/#q=${Q}${extraHash}`, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__game, null, { timeout: 120000 });
  await page.evaluate(() => window.__bench.hook());
  return { page, logs };
}

const summarize = (frames) => {
  const n = frames.length;
  const even = frames.filter((_, i) => i % 3 !== 1), odd = frames.filter((_, i) => i % 3 === 1);
  const mean = (arr, f) => arr.reduce((a, x) => a + f(x), 0) / Math.max(1, arr.length);
  const cats = {};
  for (const f of frames) for (const [k, v] of Object.entries(f.cat)) { const c = cats[k] || (cats[k] = { calls: 0, tris: 0, passes: 0, px: 0 }); c.calls += v.calls; c.tris += v.tris; c.passes += v.passes; c.px += v.px; }
  for (const c of Object.values(cats)) { c.calls /= n; c.tris /= n; c.passes /= n; c.px /= n; }
  const gpu = {};
  for (const f of odd) for (const [k, v] of Object.entries(f.gpu)) gpu[k] = (gpu[k] || 0) + v / odd.length;
  const heaps = even.map((f) => f.heap).filter((h) => h >= 0).sort((a, b) => a - b);
  return {
    frames: n,
    calls: mean(frames, (f) => f.calls), tris: mean(frames, (f) => f.tris), progSwitch: mean(frames, (f) => f.progSwitch),
    blits: mean(frames, (f) => f.blits), blitPx: mean(frames, (f) => f.blitPx),
    jsMs: mean(even, (f) => f.jsMs), gpuFrameMs: mean(even, (f) => f.gpuMs), gpu,
    heapPerFrame: mean(heaps, (h) => h), heapMedian: heaps[heaps.length >> 1] ?? 0, gcFrames: even.filter((f) => f.heap < 0).length,
    domPerFrame: mean(frames, (f) => f.dom),
    cats,
  };
};

async function warmTrack(page, track, t0) {
    // 加载、倒计时、发车后 6 s：不画（只跑模拟），每帧固定 50 ms，同步一帧一帧推（帧数确定 → 状态确定）。
    await page.evaluate(() => { const B = window.__bench; B.dt = 50; B.skipRender = true; void window.__game.debug.start(); });
    await page.waitForFunction(() => window.__game.debug.phase === 'grid', null, { timeout: 600000, polling: 200 });
    await page.evaluate(() => { window.__bench.auto = false; });
    await page.waitForTimeout(300);
    const goT = await page.evaluate((skip) => {
      const B = window.__bench; const g = window.__game; let go = -1;
      for (let i = 0; i < 20000; i++) {
        B.frame();
        const w = g.debug.world; const ph = w.race.phase;
        if (go < 0 && ph !== 'formation' && ph !== 'lights' && ph !== 'idle') { go = w.time; B.dt = 1000 / 60; }
        if (go >= 0 && w.time >= go + skip) break;
      }
      return go;
    }, Number(opt.skip || 6));
    // 热身：开始画，1/60 s 一帧，20 帧（着色器编译、阴影 / 反射第一次画、贴图上传）。
    await page.evaluate(() => { const B = window.__bench; B.dt = 1000 / 60; B.skipRender = false; for (let i = 0; i < 20; i++) B.frame(); });
    console.log(track, 'go at', goT.toFixed(2), 'warm', ((Date.now() - t0) / 1000).toFixed(0), 's');
}

async function perfRun() {
  const tracks = (opt.tracks || 'rally-test,alpine-snow,sella-ronda').split(',');
  const views = (opt.views || 'chase,cockpit').split(',');
  const N = Number(opt.frames || 120);
  const result = { when: new Date().toISOString(), q: Q, w: W, h: H, dpr: DPR, tracks: {} };
  for (const track of tracks) {
    const t0 = Date.now();
    const { page, logs } = await openPage({ ...baseSettings, trackId: track }, '&demo');
    await warmTrack(page, track, t0);
    if (opt.pre) { await page.evaluate(opt.pre); await page.evaluate(() => { for (let i = 0; i < 4; i++) window.__bench.frame(); }); }
    result.tracks[track] = {};
    for (const view of views) {
      if (view === 'cockpit') await page.evaluate(() => { const g = window.__game; if (g.chase.getViewMode() !== 'cockpit') { g.cycleCamera(); if (g.chase.getViewMode() !== 'cockpit') g.cycleCamera(); } });
      // 换视角后先跑 20 帧（镜子第一次画、程序编译）
      await page.evaluate(() => { for (let i = 0; i < 20; i++) window.__bench.frame(); });
      await page.evaluate(() => { if (window.gc) window.gc(); });
      const st0 = await page.evaluate(() => { const w = window.__game.debug.world; return { t: w.time, s: w.cars[0].track.s }; });
      await page.evaluate(() => { window.__bench.frames = []; window.__bench.record = true; window.__perf.reset(); });
      for (let i = 0; i < N; i += 10) {
        await page.evaluate((k) => {
          const B = window.__bench;
          for (let j = 0; j < k; j++) {
            // 每 3 帧量一次 GPU 分段（和阴影缓存的 4 帧周期互质，取样不偏）；其余帧量 JS。
            const odd = (B.frames.length % 3) === 1;
            B.gpuTiming = odd; window.__perf.on = !odd;
            B.frame();
          }
          B.gpuTiming = false; window.__perf.on = false;
        }, Math.min(10, N - i));
      }
      const seg = await page.evaluate(() => {
        const B = window.__bench; B.record = false;
        const g = window.__game; const r = g.renderer; const P = window.__perf;
        const w = g.debug.world;
        return { frames: B.frames, perf: { frames: P.frames, logic: P.logic / P.frames, physics: P.physics / P.frames, scene: P.scene / P.frames, render: P.render / P.frames },
          programs: r.info.programs.length, geometries: r.info.memory.geometries, textures: r.info.memory.textures, vram: B.vram(),
          canvas: [r.domElement.width, r.domElement.height], post: g.debug.post, t: w.time, s: w.cars[0].track.s, view: g.chase.getViewMode(), quality: g.post.quality };
      });
      const sum = summarize(seg.frames);
      delete seg.frames;
      result.tracks[track][view] = { ...seg, ...sum, s0: st0.s };
      console.log(track, view, `calls ${sum.calls.toFixed(0)} tris ${(sum.tris / 1e3).toFixed(0)}k js ${sum.jsMs.toFixed(1)}ms gpu ${sum.gpuFrameMs.toFixed(0)}ms heap ${(sum.heapPerFrame / 1024).toFixed(0)}KB progs ${seg.programs} s ${st0.s.toFixed(0)}→${seg.s.toFixed(0)}`);
    }
    result.tracks[track].logs = logs.slice(0, 20);
    result.tracks[track].wallS = (Date.now() - t0) / 1000;
    await page.close();
  }
  fs.writeFileSync(out, JSON.stringify(result, null, 1));
}

async function diagRun() {
  const track = opt.track || 'rally-test';
  const t0 = Date.now();
  const { page } = await openPage({ ...baseSettings, trackId: track, view: opt.view || 'chase' }, '&demo');
  await warmTrack(page, track, t0);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('HeapProfiler.enable');
  await cdp.send('HeapProfiler.startSampling', { samplingInterval: 256, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
  const nf = Number(opt.frames || 6);
  await page.evaluate((n) => { const B = window.__bench; B.diag = {}; for (let i = 0; i < n; i++) B.frame(); B.diagOut = B.diag; B.diag = null; }, nf);
  const { profile } = await cdp.send('HeapProfiler.stopSampling');
  const diag = await page.evaluate(() => window.__bench.diagOut);
  // 分配：按函数 + 位置汇总自身分配
  const agg = {};
  const walk = (node, stack) => {
    const cf = node.callFrame; const here = `${cf.functionName || '(anon)'} ${cf.url.split('/').pop()}:${cf.lineNumber}:${cf.columnNumber}`;
    const self = node.selfSize || 0;
    if (self) { agg[here] = (agg[here] || 0) + self; }
    for (const c of node.children || []) walk(c, [...stack, here]);
  };
  walk(profile.head, []);
  const top = Object.entries(agg).sort((a, b) => b[1] - a[1]).slice(0, 40).map(([k, v]) => [k, Math.round(v / nf)]);
  const rows = Object.entries(diag).map(([k, v]) => ({ k, n: v.n / nf, tris: Math.round(v.tris / nf) })).sort((a, b) => b.tris - a.tris);
  fs.writeFileSync(out, JSON.stringify({ rows, alloc: top }, null, 1));
  console.log('rows', rows.length);
}

async function shotsRun() {
  const names = (opt.names || 'front,rear34,chase_high,jump_air,cockpit_straight,snow_front,snow_village,snow_cockpit_straight').split(',');
  fs.mkdirSync(out, { recursive: true });
  const { page, logs } = await openPage({ ...baseSettings, trackId: 'rally-test' });
  await page.evaluate(() => { window.__bench.frozen = true; window.__freezeTime = true; });
  if (opt.pre) await page.evaluate(opt.pre);
  await page.waitForTimeout(3000);
  const info = {};
  for (const name of names) {
    await page.evaluate((n) => { window.__game.debug.setVisualShot(n); }, name);
    // 一次性前进 0.3 s（反射立方体、雪、云按确定的量走一步），然后冻住等贴图。
    await page.evaluate(() => { const B = window.__bench; B.auto = false; B.frame(); B.frozen = false; B.dt = 300; B.frame(); B.frozen = true; B.dt = 1000 / 60; B.auto = true; });
    await page.waitForTimeout(name.startsWith('snow') && !info.snowDone ? 5000 : 2500);
    if (name.startsWith('snow')) info.snowDone = true;
    await page.evaluate(() => { const B = window.__bench; B.auto = false; for (let i = 0; i < 3; i++) B.frame(); });
    await page.screenshot({ path: path.join(out, `${name}.png`), type: 'png' });
    info[name] = await page.evaluate(() => ({ calls: window.__game.debug.calls, tris: window.__game.debug.triangles, q: window.__game.post.quality }));
    if (opt.probe) info[name].probe = await page.evaluate(opt.probe);
    await page.evaluate(() => { window.__bench.auto = true; });
  }
  info.logs = logs.slice(0, 20);
  fs.writeFileSync(path.join(out, 'info.json'), JSON.stringify(info, null, 1));
  console.log(JSON.stringify(info));
}

try {
  if (mode === 'perf') await perfRun();
  else if (mode === 'shots') await shotsRun();
  else if (mode === 'diag') await diagRun();
  else console.log('mode: perf | shots');
} catch (e) { console.log('ERR', String(e.stack || e).slice(0, 1200)); }
await browser.close();
srv.kill();
