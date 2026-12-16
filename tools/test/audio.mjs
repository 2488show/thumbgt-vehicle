import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const port = 5700 + Math.floor(Math.random() * 200);
const srv = spawn('node', [''+new URL('./serve.mjs', import.meta.url).pathname+'', ''+(process.env.DIST||'dist')+'', String(port)], { stdio: 'ignore' });
await new Promise(r => setTimeout(r, 400));
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
page.on('pageerror', e => console.log('[pageerror]', String(e).slice(0, 300)));
await page.goto(`http://127.0.0.1:${port}/`);
await page.waitForFunction(() => !!window.__game, null, { timeout: 60000 });
const cases = JSON.parse(process.argv[2]);
const out = {};
for (const [id, rpm, thr, boost] of cases) {
  const b64 = await page.evaluate(async ([id, rpm, thr, boost]) => {
    const f = await window.__game.debug.renderEngine(id, rpm, thr, boost);
    const i16 = new Int16Array(f.length);
    let peak = 0;
    for (let i = 0; i < f.length; i++) { peak = Math.max(peak, Math.abs(f[i])); i16[i] = Math.max(-32768, Math.min(32767, Math.round(f[i] * 32767))); }
    let s = ''; const u8 = new Uint8Array(i16.buffer);
    for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode(...u8.subarray(i, i + 8192));
    return { b64: btoa(s), peak };
  }, [id, rpm, thr, boost]);
  out[`${id}_${rpm}_${thr}`] = b64;
}
fs.writeFileSync('/tmp/audio.json', JSON.stringify(out));
await browser.close(); srv.kill();
