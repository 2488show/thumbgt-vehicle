// 把三张静态卡片截成 1920×1080 PNG。用法：node shot.mjs <输出目录>
import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
import path from 'node:path';
const out = process.argv[2];
const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
const p = await b.newPage({ viewport: { width: 1920, height: 1080 } });
for (const n of ['intro', 'e8', 'outro']) {
  await p.goto('file://' + path.resolve(n + '.html'));
  await p.waitForTimeout(300);
  await p.screenshot({ path: `${out}/${n}.png` });
}
await b.close();
