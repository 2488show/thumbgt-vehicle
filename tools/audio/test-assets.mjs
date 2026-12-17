// [报告 8] 音频接口检查：在 public/assets/audio/ 临时放假的短 wav + manifest，构建检查页，无头浏览器里跑，结束删掉假文件。
// 用法：node tools/audio/test-assets.mjs [赛道id]   → .tmp/audio/codriver-test.wav + 终端摘要
import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const root = path.resolve(new URL('../..', import.meta.url).pathname);
const pub = path.join(root, 'public/assets/audio');
const dist = path.join(root, '.tmp/assettest-dist');
const outDir = path.join(root, '.tmp/audio');
fs.mkdirSync(outDir, { recursive: true });
const existed = fs.existsSync(pub);
if (existed && fs.readdirSync(pub).length) { console.error('public/assets/audio/ 已有文件，不覆盖'); process.exit(1); }
fs.mkdirSync(pub, { recursive: true });
const wav = (file, seconds, freq) => {
  const sr = 44100, n = Math.floor(sr * seconds), pcm = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) pcm.writeInt16LE(Math.round(Math.sin((2 * Math.PI * freq * i) / sr) * Math.min(1, i / 200, (n - i) / 200) * 12000), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(sr, 24); h.writeUInt32LE(sr * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  fs.writeFileSync(path.join(pub, file), Buffer.concat([h, pcm]));
  return file;
};
const files = [wav('land_heavy_1.wav', 0.2, 90), wav('land_heavy_2.wav', 0.25, 80), wav('land_heavy_3.wav', 0.3, 70),
  wav('boost_thump.wav', 0.4, 60), wav('roll_dirt.wav', 1.0, 200), wav('stone_hit_1.wav', 0.05, 3000), wav('stone_hit_2.wav', 0.06, 2600)];
// 领航员片段：从 Codriver.ts 读 id，每个一个不同音高的 0.18 秒短音。
const ids = [...fs.readFileSync(path.join(root, 'src/game/audio/Codriver.ts'), 'utf8').matchAll(/\{ id: '([^']+)', text: '/g)].map((m) => m[1]);
ids.forEach((id, i) => files.push(wav(`cd_${id}.wav`, 0.18, 300 + 25 * i)));
files.push('missing_file.wav');
fs.writeFileSync(path.join(pub, 'manifest.json'), JSON.stringify({ files }));
let code = 0;
try {
  execSync(`npx vite build tools/audio/assettest --config vite.config.ts --outDir ../../../.tmp/assettest-dist --emptyOutDir`, { cwd: root, stdio: 'ignore' });
  fs.cpSync(pub, path.join(dist, 'assets/audio'), { recursive: true });
  const port = 5990 + Math.floor(Math.random() * 9);
  const srv = spawn('node', [path.join(root, 'tools/test/serve.mjs'), dist, String(port)], { stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 400));
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
  try {
    const page = await browser.newPage();
    page.on('pageerror', (e) => console.log('[pageerror]', String(e).slice(0, 300)));
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.waitForFunction(() => !!window.runTest, null, { timeout: 30000 });
    const r = await page.evaluate((c) => window.runTest(c), process.argv[2] || 'rally-test');
    const pcm = Buffer.from(r.wav, 'base64');
    delete r.wav;
    const h = Buffer.alloc(44);
    h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
    h.writeUInt32LE(44100, 24); h.writeUInt32LE(88200, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
    fs.writeFileSync(path.join(outDir, 'codriver-test.wav'), Buffer.concat([h, pcm]));
    const leads = r.calls.map((c) => c.lead).filter(Number.isFinite).sort((a, b) => a - b);
    console.log(JSON.stringify({ ...r, calls: undefined }, null, 0));
    for (const c of r.calls) console.log(`${String(c.t).padStart(6)} s  提前 ${String(c.lead).padStart(5)} s  [${c.mode}] ${c.text}`);
    console.log(`句数 ${r.calls.length}，提前量 最小 ${leads[0]} 中位 ${leads[leads.length >> 1]} 最大 ${leads[leads.length - 1]} 秒，丢弃 ${r.dropped}`);
    const ok = r.hasLandHeavy && !r.hasWallHit && r.variantsSeen.length === 3 && r.consecutiveRepeats === 0 && r.missingPlay && r.fallbackSamples === 0 && r.fallbackPeak > 0.01;
    console.log(ok ? '检查通过' : '检查失败'); if (!ok) code = 1;
  } finally { await browser.close(); srv.kill(); }
} finally {
  fs.rmSync(pub, { recursive: true, force: true });
  if (existed) fs.mkdirSync(pub);
}
process.exit(code);
