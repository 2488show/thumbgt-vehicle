// 实验台录制：逐帧（30 fps，JPEG）截图，再用 ffmpeg 合成每个实验的 mp4 和串起来的 lab-report.mp4。
// 用法：node tools/lab/record.mjs [--exp all|E2,E3] [--seconds N] [--out .tmp/lab] [--pending] [--no-build] [--q 0.92]
//   --seconds N   只录前 N 秒（验证用）
//   --out         输出目录：frames/、各实验 mp4、lab-report.mp4
// 画面时间完全由 window.__lab.step() 决定，不依赖真实时钟；帧图取自 canvas.toDataURL，不是屏幕截图。
import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const arg = (name, def) => { const i = process.argv.indexOf('--' + name); return i < 0 ? def : (process.argv[i + 1]?.startsWith('--') || process.argv[i + 1] === undefined ? true : process.argv[i + 1]); };
const exp = arg('exp', 'all');
const seconds = arg('seconds', 0) ? Number(arg('seconds', 0)) : 0;
const out = resolve(root, arg('out', '.tmp/lab'));
const quality = Number(arg('q', 0.92));
const pending = process.argv.includes('--pending');
const dist = resolve(root, '.tmp/lab-dist');

if (!process.argv.includes('--no-build')) {
  const r = spawnSync('npx', ['vite', 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  if (r.status !== 0) process.exit(1);
}
const port = await new Promise((ok) => { const t = createServer(); t.listen(0, '127.0.0.1', () => { const p = t.address().port; t.close(() => ok(p)); }); });
const srv = spawn('node', [resolve(root, 'tools/test/serve.mjs'), dist, String(port)], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 500));
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-gpu', '--font-render-hinting=none'] });
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
const errs = [];
page.on('pageerror', (e) => errs.push(String(e.stack || e).slice(0, 600)));
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 300)); });
try {
  await page.goto(`http://127.0.0.1:${port}/lab.html?exp=${exp}${pending ? '&pending=1' : ''}`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__lab && window.__lab.ready, null, { timeout: 120000 });
  const info = await page.evaluate(() => ({ total: window.__lab.total, segments: window.__lab.segments }));
  const total = seconds ? Math.min(info.total, Math.round(seconds * 30)) : info.total;
  rmSync(resolve(out, 'frames'), { recursive: true, force: true });
  mkdirSync(resolve(out, 'frames'), { recursive: true });
  const t0 = Date.now();
  await page.evaluate(() => window.__lab.seek(0));
  for (let f = 0; f < total; f++) {
    const url = await page.evaluate((q) => window.__lab.dataURL(q), quality);
    writeFileSync(resolve(out, 'frames', String(f).padStart(5, '0') + '.jpg'), Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'));
    await page.evaluate(() => window.__lab.step(1));
    if (f % 150 === 0) console.log(`帧 ${f}/${total}  ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  }
  const enc = (name, first, count) => {
    const o = resolve(out, name);
    const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', '30', '-start_number', String(first), '-i', resolve(out, 'frames/%05d.jpg'), '-frames:v', String(count), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-preset', 'medium', '-movflags', '+faststart', o], { stdio: 'inherit' });
    if (r.status !== 0) throw new Error('ffmpeg 失败 ' + name);
    console.log('写出', o);
  };
  // 每个实验（标题卡 → 结果卡）一段
  const ids = [...new Set(info.segments.filter((s) => s.id).map((s) => s.id))];
  for (const id of ids) {
    const segs = info.segments.filter((s) => s.id === id);
    const first = segs[0].start;
    const last = segs[segs.length - 1].start + segs[segs.length - 1].len;
    if (last <= total) enc(`${id}.mp4`, first, last - first);
  }
  enc(seconds ? 'lab-report-partial.mp4' : 'lab-report.mp4', 0, total);
} finally {
  if (errs.length) console.log('页面错误：\n' + errs.slice(0, 10).join('\n'));
  await browser.close();
  srv.kill();
}
