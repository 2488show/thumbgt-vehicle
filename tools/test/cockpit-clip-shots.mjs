// 车内穿模检查的截图：把 cockpit-clip 找出来的最差几帧（.tmp/cockpit-clip/worst.json）在浏览器里原样摆出来截图。
// 用法：node tools/test/cockpit-clip-shots.mjs [dist] [输出目录] [worst.json] [最多几张=12]
//   先 npx vite build。车库固定机位（cockpit_straight）里摆：方向盘角度、右手伸向换挡杆的程度、换挡杆角度、
//   相机相对车身的位置和朝向、视场角都和那一帧一样（比赛里的帧，背景是车库的起点，驾驶舱是那一帧的样子）。
//   另外固定再拍几张：方向盘左满、右满、换挡到一半（横竖屏各一张）。输出 1.5 倍像素的图，方便放大看手指。
import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import fs from 'node:fs';
const [dist = 'dist', out = '.tmp/cockpit-clip/shots', worstPath = '.tmp/cockpit-clip/worst.json', maxN = '12'] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const worst = fs.existsSync(worstPath) ? JSON.parse(fs.readFileSync(worstPath, 'utf8')) : [];
// 同一个姿势只拍一次；先拍不过的，再拍其余的。
const seen = new Set();
const LIM = { fingerPen: -1.5, fingerFloat: 5, wrap: 180, palmPen: -1.5, spoke: -1, gloveDash: -1, sleeveDash: -1, sleeveRim: -1.5, digitVis: 0.95, eye: 50 };
const bad = (w) => (w.key in LIM ? (w.key === 'fingerFloat' ? w.value > LIM[w.key] : w.value < LIM[w.key]) : false);
const list = [...worst.filter(bad), ...worst.filter((w) => !bad(w))].filter((w) => {
  const k = JSON.stringify([w.pose.steer.toFixed(2), w.pose.reach.toFixed(2), w.pose.portrait, w.pose.cam?.slice(12, 15).map((x) => x.toFixed(2))]);
  if (seen.has(k)) return false;
  seen.add(k);
  return true;
}).slice(0, Number(maxN));
const fixed = (portrait) => [
  { name: '方向盘正', pose: { steer: 0, reach: 0, lever: 0, cam: null, portrait } },
  { name: '方向盘左满', pose: { steer: 1.12, reach: 0, lever: 0, cam: null, portrait } },
  { name: '方向盘右满', pose: { steer: -1.12, reach: 0, lever: 0, cam: null, portrait } },
  { name: '换挡到一半', pose: { steer: 0, reach: 0.5, lever: 0, cam: null, portrait } },
  { name: '手在换挡杆上', pose: { steer: 0, reach: 1, lever: -0.24, cam: null, portrait } },
];
const port = await new Promise((ok) => { const t = createServer(); t.listen(0, '127.0.0.1', () => { const p = t.address().port; t.close(() => ok(p)); }); });
const srv = spawn('node', [new URL('./serve.mjs', import.meta.url).pathname, dist, String(port)], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 400));
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox'] });
let n = 0;
// ONLY=port / ONLY=land 只拍一种（机器内存紧的时候分两次跑）。
for (const portrait of [true, false].filter((p) => !process.env.ONLY || (process.env.ONLY === 'port') === p)) {
  const [W, H] = portrait ? [390, 844] : [960, 448];
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1.5 });
  page.setDefaultTimeout(180000);
  page.on('pageerror', (e) => console.log('[pageerror]', String(e).slice(0, 300)));
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__game, null, { timeout: 60000 });
  await page.waitForTimeout(1500);
  for (let i = 0; i < 2; i++) {
    await page.evaluate(() => window.__game.debug.setVisualShot('cockpit_straight'));
    await page.waitForTimeout(2500);
  }
  const items = [...list.filter((w) => w.pose.portrait === portrait).map((w) => ({ name: `${w.name}-${w.key}`, pose: w.pose, ctx: w.ctx })), ...fixed(portrait)];
  for (const it of items) {
    await page.evaluate((pose) => {
      const rig = [...window.__cockpitRigs].find((r) => r.group.visible && r.group.parent);
      rig.debugSetPose(pose);
      const cam = rig.lastCam;
      if (pose.cam && cam) {
        const M = cam.matrixWorld.constructor;
        const w = rig.group.matrixWorld.clone().multiply(new M().fromArray(pose.cam));
        w.decompose(cam.position, cam.quaternion, cam.scale);
        cam.fov = pose.fov;
        cam.updateProjectionMatrix();
        cam.updateMatrixWorld(true);
      }
    }, it.pose);
    await page.waitForTimeout(1500);
    const file = `${out}/${String(n++).padStart(2, '0')}-${portrait ? '竖' : '横'}-${it.name.replace(/[\s/·（）()×]/g, '_')}.jpg`;
    await page.screenshot({ path: file, type: 'jpeg', quality: 85 });
    console.log(file, it.ctx ?? '');
  }
  await page.close();
}
await browser.close();
srv.kill();
