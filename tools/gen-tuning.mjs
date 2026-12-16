// [丁] public/tuning.json 由 src/game/settings.ts 的 TUNABLES 生成，两者保持一致（B13）。
// 用法：node tools/gen-tuning.mjs          重新生成
//       node tools/gen-tuning.mjs --check  只检查，不一致时退出码 1
import fs from 'node:fs';
import path from 'node:path';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const src = fs.readFileSync(path.join(root, 'src/game/settings.ts'), 'utf8');
const block = src.slice(src.indexOf('export const TUNABLES'), src.indexOf('];', src.indexOf('export const TUNABLES')));
const re = /\{\s*id:\s*'([^']+)',\s*label:\s*'([^']*)',\s*value:\s*([-\d.e]+),\s*min:\s*([-\d.e]+),\s*max:\s*([-\d.e]+),\s*step:\s*([-\d.e]+)\s*\}/g;
const values = [...block.matchAll(re)].map((m) => ({ id: m[1], label: m[2], value: +m[3], min: +m[4], max: +m[5], step: +m[6] }));
const lines = (block.match(/\{\s*id:/g) || []).length;
if (!values.length || values.length !== lines) {
  console.error(`解析 TUNABLES 失败：找到 ${lines} 项，解析出 ${values.length} 项（每项要写成一行 { id, label, value, min, max, step }）`);
  process.exit(2);
}
const text = JSON.stringify({ schemaVersion: 1, values }, null, 1) + '\n';
const out = path.join(root, 'public/tuning.json');
if (process.argv.includes('--check')) {
  const now = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : '';
  if (now !== text) { console.error('public/tuning.json 和 TUNABLES 不一致：运行 node tools/gen-tuning.mjs'); process.exit(1); }
  console.log(`tuning.json 一致（${values.length} 项）`);
} else {
  fs.writeFileSync(out, text);
  console.log(`已写入 public/tuning.json（${values.length} 项）`);
}
