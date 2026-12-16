/**
 * 赛道检查（开发用，只读）：加速带、竖直曲率（坡顶腾空临界速度）、自交、最小弯半径；加 run=1 再跑脚本拇指量腾空。
 *   npx vite build --ssr src/sim/trackcheck.ts --outDir .tmp/tc && ln -sfn $PWD/node_modules .tmp/tc/node_modules
 *   node .tmp/tc/trackcheck.js rally-test [run=1] [laps=2] [car=jifeng] [prof=1] [notes=1|key] [k=from,to]
 *   node .tmp/tc/trackcheck.js zones      （每条赛道的加速带）
 */
import { COURSES, SEG_STARTS } from '../core/courses';
import { DRIVERS, TEAM_BY_ID } from '../core/teams';
import { TrackSpline } from '../core/track/TrackSpline';
import { buildPacenotes } from '../race/Pacenotes';
import { runRace } from './race';

const argv = (globalThis as { process?: { argv: string[] } }).process?.argv.slice(2) ?? [];
const pos = argv.filter((a) => !a.includes('='));
const kv = Object.fromEntries(argv.filter((a) => a.includes('=')).map((a) => a.split('=')));
const id = pos[0] ?? 'rally-test';
if (id === 'zones') {
  for (const d of COURSES) {
    const tr = new TrackSpline(d);
    console.log(`${d.id.padEnd(13)} ${tr.length.toFixed(0).padStart(6)} m  ${tr.boostZones.length} 处：${tr.boostZones.map((z) => `${z.s0.toFixed(0)}+${z.len.toFixed(0)}`).join('  ')}`);
  }
  (globalThis as { process?: { exit: (c: number) => void } }).process?.exit(0);
}
const def = COURSES.find((c) => c.id === id) ?? COURSES[0];
const t = new TrackSpline(def);
const L = t.length;
const G = 9.81;
console.log(`${def.name} (${def.id}) ${L.toFixed(0)} m`);

if (kv.k) {
  const [a, b] = kv.k.split(',').map(Number);
  const st = Number(kv.kstep ?? 5);
  for (let x = a; x <= b; x += st) console.log(`  k@${x} R=${(1 / Math.max(1e-5, Math.abs(t.sampleAt(x).curvature))).toFixed(0)} y=${t.heightAt(x).toFixed(1)} grade=${(t.sampleAt(x).grade * 100).toFixed(1)}%`);
  console.log('seg starts: ' + (SEG_STARTS[def.id] ?? []).map((cp, i) => `[${i}]${t.cpS[cp].toFixed(0)}`).join(' '));
}
if (kv.notes) {
  const notes = buildPacenotes(t);
  console.log(`路书 ${notes.length} 条`);
  for (const x of notes) {
    if (kv.notes === 'key' && !(x.kind === 'boost' || x.kind === 'crest' || x.kind === 'jump')) continue;
    console.log(`${x.s.toFixed(0).padStart(6)} m  ${x.icon} ${x.text}${x.vFly ? `（${x.vFly}+ 起飞）` : ''}${x.warn ? '  !' : ''}`);
  }
}
// 1. 加速带。
console.log(`加速带 ${t.boostZones.length} 处：` + t.boostZones.map((z) => `${z.s0.toFixed(0)}+${z.len.toFixed(0)}`).join('  '));

// 2. 最小弯半径（取 10 m 平均）与自交（相隔 80 m 以上的两点水平距离）。
const n = t.samples.length;
let kMax = 0;
let kAt = 0;
const w = Math.max(1, Math.round(5 / t.spacing));
for (let i = 0; i < n; i++) {
  let a = 0;
  for (let j = -w; j <= w; j++) a += t.samples[(i + j + n) % n].curvature;
  a = Math.abs(a / (2 * w + 1));
  if (a > kMax) {
    kMax = a;
    kAt = i * t.spacing;
  }
}
let dMin = Infinity;
let dAt = [0, 0];
const stepI = Math.max(1, Math.round(4 / t.spacing));
for (let i = 0; i < n; i += stepI) {
  for (let j = i + stepI; j < n; j += stepI) {
    const along = Math.min((j - i) * t.spacing, L - (j - i) * t.spacing);
    if (along < 120) continue;
    const p = t.samples[i].position;
    const q = t.samples[j].position;
    const d = Math.hypot(p.x - q.x, p.z - q.z);
    if (d < dMin) {
      dMin = d;
      dAt = [i * t.spacing, j * t.spacing];
    }
  }
}
console.log(`最小弯半径 ${(1 / kMax).toFixed(0)} m @${kAt.toFixed(0)}；最近两段路中线相距 ${dMin.toFixed(0)} m（@${dAt[0].toFixed(0)} 与 @${dAt[1].toFixed(0)}）`);

// 3. 竖直曲率：y'' 用 ±2 m 差分；凸（y''<0）处临界速度 sqrt(g/|y''|)；坡度突变（跳台唇口）单独报。
const H = 2;
const y = (s: number): number => t.heightAt(s, 0);
const crests: { s: number; k: number; v: number; kink: number }[] = [];
let inC = false;
let best = { s: 0, k: 0, v: 0, kink: 0 };
for (let s = 0; s < L; s += 0.5) {
  const k = (y(s + H) - 2 * y(s) + y(s - H)) / (H * H);
  const kink = (y(s + 1) - y(s)) - (y(s) - y(s - 1));
  const conv = k < -1 / 900; // 临界速度 < 340 km/h 才看
  if (conv) {
    if (!inC || k < best.k) best = { s, k, v: Math.sqrt(G / -k) * 3.6, kink: Math.min(best.kink, kink) };
    inC = true;
  } else if (inC) {
    crests.push(best);
    inC = false;
    best = { s: 0, k: 0, v: 0, kink: 0 };
  }
}
console.log('凸起（坡顶/唇口），临界速度 v=sqrt(g/κ)：');
for (const c of crests) console.log(`  @${c.s.toFixed(0).padStart(5)} m  κ=${(-c.k).toFixed(4)}  临界 ${c.v.toFixed(0)} km/h${c.kink < -0.01 ? `  唇口折角 ${(-c.kink * 57.3).toFixed(1)}°` : ''}`);
for (const r of t.reliefs) if (r.kind === 'hump' || r.kind === 'kicker') console.log(`  relief ${r.kind} s0=${r.s0.toFixed(0)} len=${r.len} amp=${r.amp}`);

// 4. 跑圈：每 1/120 s 读一次车的状态，数腾空（四轮都不着地），记录侧倾。
if (kv.run) {
  interface Air {
    s: number;
    t0: number;
    dur: number;
    v: number;
    dist: number;
  }
  const airs: Air[] = [];
  let cur: Air | null = null;
  let lastT = 0;
  const rolls: string[] = [];
  const vb: number[] = [];
  const res = runRace({
    circuitId: def.id,
    laps: Number(kv.laps ?? 2),
    player: 'pilot',
    playerDriverId: (DRIVERS.find((d) => TEAM_BY_ID[d.teamId].carId === (kv.car ?? 'jifeng')) ?? DRIVERS[0]).id,
    aiCount: 0,
    difficulty: 0.8,
    sessionType: 'practice',
    maxSeconds: Number(kv.max ?? 600),
    eager: 1.5,
    lag: 9,
    series: 1 / 240,
    log: (m) => {
      if (m.startsWith('ROLL') || m.includes('WALL') || m.includes('SLOW')) {
        rolls.push(m.slice(0, 160));
        return;
      }
      if (!m.startsWith('T ')) return;
      const tt = Number(/t=([\d.]+)/.exec(m)?.[1]);
      const s = Number(/ s=([\d.]+)/.exec(m)?.[1]);
      const v = Number(/ v=([\d.]+)/.exec(m)?.[1]);
      const contact = /contact=(\d+)/.exec(m)?.[1] ?? '1111';
      lastT = tt;
      const bi = Math.floor(s / 20);
      vb[bi] = v;
      if (contact === '0000') {
        if (!cur) cur = { s, t0: tt, dur: 0, v, dist: 0 };
        cur.dur = tt - cur.t0;
        cur.dist = (s - cur.s + L) % L;
      } else if (cur) {
        if (cur.dur > 0.04) airs.push(cur);
        cur = null;
      }
    },
  });
  void lastT;
  const r = res.reports[0];
  console.log(`跑圈 ${r.laps} 圈 best ${r.best.toFixed(2)} [${r.lapTimes.map((x) => x.toFixed(2)).join(' ')}] vmax ${(r.maxSpeed * 3.6).toFixed(0)} resets ${r.resets} spins ${r.spins} roll ${r.maxRoll.toFixed(0)} walls ${r.walls} off ${r.offtracks} avg ${(r.avgSpeed * 3.6).toFixed(0)}`);
  console.log(`腾空 ${airs.length} 次，合计 ${airs.reduce((a, b) => a + b.dur, 0).toFixed(2)} s：`);
  for (const a of airs) console.log(`  t=${a.t0.toFixed(1)} @${a.s.toFixed(0)} m ${a.v.toFixed(0)} km/h 腾空 ${a.dur.toFixed(2)} s 飞 ${a.dist.toFixed(0)} m`);
  for (const x of rolls) console.log('  ' + x);
  if (kv.prof) {
    const segS = (SEG_STARTS[def.id] ?? []).map((cp) => t.cpS[cp]);
    let line = '';
    for (let i = 0; i < vb.length; i++) {
      const mark = segS.findIndex((x) => x >= i * 20 && x < i * 20 + 20);
      line += `${mark >= 0 ? `[${mark}]` : ''}${i * 20}:${(vb[i] ?? 0).toFixed(0)} `;
    }
    console.log(line);
  }
}
