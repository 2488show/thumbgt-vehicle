// 抽帧自查：node tools/lab/snap.mjs E2 [E3 ...]  → .tmp/lab/<id>-{title,run,result}.jpg（每个实验的标题卡、跑动中间一帧、结果卡）
import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const ids = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const out = resolve(root, '.tmp/lab');
mkdirSync(out, { recursive: true });
const port = await new Promise((ok) => { const t = createServer(); t.listen(0, '127.0.0.1', () => { const p = t.address().port; t.close(() => ok(p)); }); });
const srv = spawn('node', [resolve(root, 'tools/test/serve.mjs'), resolve(root, '.tmp/lab-dist'), String(port)], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 500));
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-gpu'] });
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
page.on('pageerror', (e) => console.log('pageerror', String(e).slice(0, 400)));
for (const id of ids) {
  await page.goto(`http://127.0.0.1:${port}/lab.html?exp=${id}&pending=1`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__lab && window.__lab.ready, null, { timeout: 60000 });
  const segs = await page.evaluate(() => window.__lab.segments);
  const get = async (kind, frac) => { const s = segs.find((x) => x.kind === kind); await page.evaluate((f) => window.__lab.seek(f), s.start + Math.floor(s.len * frac)); const u = await page.evaluate(() => window.__lab.dataURL(0.9)); return Buffer.from(u.split(',')[1], 'base64'); };
  writeFileSync(resolve(out, `${id}-title.jpg`), await get('title', 0.5));
  for (const fr of [0.3, 0.5, 0.8]) writeFileSync(resolve(out, `${id}-run${Math.round(fr * 10)}.jpg`), await get('run', fr));
  writeFileSync(resolve(out, `${id}-result.jpg`), await get('result', 0.5));
  console.log('ok', id);
}
await browser.close();
srv.kill();
