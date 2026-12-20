/**
 * 无画面跑实验并打印读数：bash tools/lab/build-headless.sh headless && node .tmp/lab-h/headless.js [E2 E3 ...]
 */
import { EXPERIMENTS, fm } from './experiments';
import { runExperiment } from './sim';

const want = ((globalThis as { process?: { argv: string[] } }).process?.argv.slice(2)) ?? [];
for (const exp of EXPERIMENTS) {
  if (want.length && !want.includes(exp.id)) continue;
  const t0 = Date.now();
  const r = await runExperiment(exp);
  console.log(`## ${exp.id} ${exp.title}  (${Date.now() - t0} ms)  ${exp.control.label} | ${exp.test.label}`);
  for (const row of exp.rows) console.log(`  ${row.label}: ${fm(r.ma[row.key], row.digits)} | ${fm(r.mb[row.key], row.digits)} ${row.unit}`);
  for (const k of Object.keys(r.pair)) console.log(`  [pair] ${k}: ${r.pair[k]}`);
  console.log(`  结论：${exp.conclude(r.ma, r.mb, r.pair)}`);
  const last = r.a.snaps[r.a.steps];
  console.log(`  末帧 A pos ${last.pos.map((x) => x.toFixed(1))}  B pos ${r.b.snaps[r.b.steps].pos.map((x) => x.toFixed(1))}`);
}
