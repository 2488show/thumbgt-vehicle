// Off-line render of the scripted run (see main.ts) through the game's real mixer, as WAV files plus a JSON of
// events, for tools/audio/analyze.py.
// Usage: node tools/audio/render.mjs [carId ...]     (default: jifeng)   → .tmp/audio/<car>-{mix,engine,shift,tyre,fx,chassis}.wav
//        node tools/audio/render.mjs --rec <carId>     a run recorded by tools/audio/record.ts (.tmp/audio/rec-<car>.json)
//                                                     → .tmp/audio/rec-<car>-{mix,engine,tyre,chassis}.wav + rec-<car>-render.json
// Builds tools/audio into .tmp/audio-dist first. One headless browser, closed at the end.
import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const root = path.resolve(new URL('../..', import.meta.url).pathname);
const dist = path.join(root, '.tmp/audio-dist');
const out = path.join(root, '.tmp/audio');
fs.mkdirSync(out, { recursive: true });
execSync('npx vite build tools/audio --config vite.config.ts --outDir ../../.tmp/audio-dist --emptyOutDir', { cwd: root, stdio: 'ignore' });
const rec = process.argv[2] === '--rec';
const cars = rec ? [] : process.argv.slice(2).length ? process.argv.slice(2) : ['jifeng'];
const port = 5900 + Math.floor(Math.random() * 90);
const srv = spawn('node', [path.join(root, 'tools/test/serve.mjs'), dist, String(port)], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 400));
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
const wav = (b64, file) => {
  const pcm = Buffer.from(b64, 'base64');
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(44100, 24); h.writeUInt32LE(88200, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  fs.writeFileSync(file, Buffer.concat([h, pcm]));
};
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log('[pageerror]', String(e).slice(0, 300)));
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.waitForFunction(() => !!window.renderScript, null, { timeout: 30000 });
  for (const car of cars) {
    const meta = {};
    for (const [stem, groups] of [['mix', null], ['engine', ['engine']], ['shift', ['shift']], ['tyre', ['tyre']], ['fx', ['fx']], ['chassis', ['chassis']]]) {
      const r = await page.evaluate(([c, g]) => window.renderScript(c, g), [car, groups]);
      wav(r.b64, path.join(out, `${car}-${stem}.wav`));
      meta[stem] = { peak: r.peak, events: r.events };
      meta.marks = r.marks;
      meta.fps = r.fps;
      meta.gears = r.gears;
      meta.slide = r.slide;
      meta.travel = r.travel;
      meta.contact = r.contact;
      meta.vy = r.vy;
    }
    fs.writeFileSync(path.join(out, `${car}.json`), JSON.stringify(meta));
    console.log('rendered', car, '→', out);
  }
  if (rec) {
    const car = process.argv[3] || 'jifeng';
    const r0 = JSON.parse(fs.readFileSync(path.join(out, `rec-${car}.json`), 'utf8'));
    const meta = {};
    for (const [stem, groups] of [['mix', null], ['engine', ['engine']], ['tyre', ['tyre']], ['chassis', ['chassis']]]) {
      const r = await page.evaluate(([c, f, fps, g]) => window.renderFrames(c, f, fps, g), [car, r0.frames, r0.fps, groups]);
      wav(r.b64, path.join(out, `rec-${car}-${stem}.wav`));
      meta[stem] = { peak: r.peak, events: r.events };
    }
    fs.writeFileSync(path.join(out, `rec-${car}-render.json`), JSON.stringify(meta));
    console.log('rendered recording', car, '→', out);
  }
} finally {
  await browser.close();
  srv.kill();
}
