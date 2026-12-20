import { ThumbGtRunner, type LabSurface } from './thumbgtRunner';
import { THUMB } from '../engine';
const DT = 1 / 120;
const g = (s: string) => console.log(s);
const run = (label: string, surface: LabSurface, v0: number, tf: (t: number) => { steer: number; throttle: number; brake: number }, T: number, opts: any = {}) => {
  const r = new ThumbGtRunner({ surface, ...opts });
  r.reset({ pos: [0, 0, 100], yaw: 0, speed: v0 });
  let lock = 0, maxG = 0, x0 = 0, xs = 0;
  const rows: string[] = [];
  for (let k = 0; k < T * 120; k++) {
    const t = k * DT;
    r.step(tf(t), DT);
    const s = r.snap();
    if (s.wheels.some(w => w.locked)) lock++;
    maxG = Math.max(maxG, Math.abs(s.latG));
    if (k % 60 === 0) rows.push(`${t.toFixed(1)}s v${(s.speed*3.6).toFixed(0)} z${s.pos[2].toFixed(0)} x${s.pos[0].toFixed(1)} lat${s.latG.toFixed(2)} lon${s.lonG.toFixed(2)} β${(s.sideslip*57.3).toFixed(1)} g${r.extras().gear} fz${s.wheels.map(w=>(w.load/1000).toFixed(1)).join('/')} fx${s.wheels.map(w=>(w.fx/1000).toFixed(1)).join('/')} fy${s.wheels.map(w=>(w.fy/1000).toFixed(1)).join('/')}`);
  }
  g(`== ${label}`); g(rows.join('\n'));
};
const a = (globalThis as any).process.argv.slice(2);
if (a[0] === 'coast') run('coast 100', 'asphalt', 27.8, () => ({ steer: 0, throttle: 0.2, brake: 0 }), 4);
if (a[0] === 'brake') {
  run('brake abs on', 'asphalt', 27.8, (t) => ({ steer: 0, throttle: 0, brake: t > 0.5 ? 1 : 0 }), 6);
  run('brake abs off', 'asphalt', 27.8, (t) => ({ steer: 0, throttle: 0, brake: t > 0.5 ? 1 : 0 }), 6, { assists: { abs: false } });
}
if (a[0] === 'launch') {
  run('snow tc off', 'snow', 0, () => ({ steer: 0, throttle: 1, brake: 0 }), 8, {});
  run('snow tc full', 'snow', 0, () => ({ steer: 0, throttle: 1, brake: 0 }), 8, { assists: { tractionControl: 'full' } });
}
if (a[0] === 'tc') {
  for (const car of ['jifeng', 'chisun', 'fengniao', 'xuexian']) for (const surface of ['snow', 'ice', 'gravel'] as LabSurface[]) for (const tc of ['off', 'front', 'medium', 'full']) {
    const r = new ThumbGtRunner({ surface, car, assists: { tractionControl: tc as any } });
    r.reset({ pos: [0, 0, 100], yaw: 0, speed: 0 });
    let t60 = -1, spin = 0, slipSum = 0, n = 0, dist = 0, xmax = 0;
    for (let k = 0; k < 12 * 120; k++) {
      r.step({ steer: 0, throttle: 1, brake: 0 }, DT);
      const s = r.snap();
      if (t60 < 0 && s.speed * 3.6 >= 60) t60 = k * DT;
      const e = r.extras();
      if (k < 6 * 120) { slipSum += Math.max(e.wheelSlipRatio[2], e.wheelSlipRatio[3], e.wheelSlipRatio[0] * (car==='xuexian'?1:0)); n++; }
      xmax = Math.max(xmax, Math.abs(s.pos[0]));
    }
    g(`${car} ${surface} tc=${tc}: t60=${t60.toFixed(2)} meanMaxDriveSlip(0-6s)=${(slipSum / n).toFixed(2)} xdrift=${xmax.toFixed(1)}`);
  }
}
if (a[0] === 'dodge') {
  for (const st of [0.5, 0.8, 1.0]) for (const abs of [true, false]) {
    const r = new ThumbGtRunner({ assists: { abs } });
    r.reset({ pos: [0, 0, 100], yaw: 0, speed: 100 / 3.6 });
    let lock = 0, z0 = 0, stop = -1, x = 0, bmax = 0, ymax = 0;
    for (let k = 0; k < 4.5 * 120; k++) {
      const t = k * DT;
      r.step({ steer: t > 1.2 && t < 2.4 ? st : 0, throttle: t < 0.6 ? 0.2 : 0, brake: t >= 0.6 ? 1 : 0 }, DT);
      const s = r.snap();
      if (t >= 0.6 && z0 === 0) z0 = s.pos[2];
      if (s.wheels.some(w => w.locked) && s.speed > 3) lock++;
      if (stop < 0 && s.speed < 0.3 && t > 1) { stop = s.pos[2] - z0; }
      x = s.pos[0]; bmax = Math.max(bmax, Math.abs(s.sideslip)); ymax = Math.max(ymax, Math.abs(s.yawRate));
    }
    g(`steer=${st} abs=${abs}: stop=${stop.toFixed(1)}m lock=${(lock/120).toFixed(2)}s xEnd=${x.toFixed(2)} betaMax=${(bmax*57.3).toFixed(1)} yawMax=${(ymax*57.3).toFixed(0)}`);
  }
}
if (a[0] === 'circle') {
  for (const surf of ['asphalt', 'snow', 'ice', 'gravel'] as LabSurface[]) {
    const r = new ThumbGtRunner({ surface: surf });
    r.reset({ pos: [0, 0, 300], yaw: 0, speed: 60 / 3.6 });
    const rows: string[] = []; let mu = 0, lat = 0, n = 0, R = 0;
    for (let k = 0; k < 6 * 120; k++) {
      const t = k * DT;
      const v = r.snap().speed;
      r.step({ steer: t < 0.5 ? 0 : Math.min(1, (t - 0.5) / 0.5) * 0.6, throttle: Math.max(0, Math.min(1, 0.2 + (60 / 3.6 - v) * 0.3)), brake: 0 }, DT);
      const s = r.snap();
      if (t > 3.5) { lat += Math.abs(s.latG); n++; R += s.speed / Math.max(0.01, Math.abs(s.yawRate)); }
      for (const w of s.wheels) if (w.load > 500) mu = Math.max(mu, Math.hypot(w.fx, w.fy) / w.load);
      if (k % 120 === 0) rows.push(`${t.toFixed(1)} v${(s.speed*3.6).toFixed(0)} lat${s.latG.toFixed(2)} β${(s.sideslip*57.3).toFixed(0)}`);
    }
    g(`${surf}: lat ${(lat/n).toFixed(2)} R ${(R/n).toFixed(0)} mu ${mu.toFixed(2)}  ${rows.join(' | ')}`);
  }
}
if (a[0] === 'trace') {
  const r = new ThumbGtRunner({ assists: { abs: true } });
  r.reset({ pos: [0, 0, 100], yaw: 0, speed: 100 / 3.6 });
  for (let k = 0; k < 6 * 120; k++) {
    const t = k * DT;
    r.step({ steer: t > 1.4 && t < 2.6 ? 0.5 : 0, throttle: t < 0.6 ? 0.2 : 0, brake: t >= 0.6 ? 1 : 0 }, DT);
    if (k % 30 === 0) { const s = r.snap(); g(`${t.toFixed(2)} x${s.pos[0].toFixed(2)} z${s.pos[2].toFixed(1)} v${(s.speed*3.6).toFixed(0)} yr${(s.yawRate*57.3).toFixed(1)} lat${s.latG.toFixed(2)} β${(s.sideslip*57.3).toFixed(1)} steer${r.extras().wheelSlipAngle.map(x=>(x*57.3).toFixed(1))}`); }
  }
}
if (a[0] === 'diff') {
  for (const car of ['jifeng', 'chisun']) for (const surf of ['asphalt', 'gravel'] as LabSurface[]) for (const k of [0, 85, 300, 1000]) {
    const r = new ThumbGtRunner({ car, surface: surf, tune: (t) => { t.diffLockR = k; } });
    r.reset({ pos: [0, 0, 300], yaw: 0, speed: 30 / 3.6 });
    let inner = 0, outer = 0, ax = 0, n = 0, v1 = 0, bmax = 0, innerLoadMin = 1e9;
    for (let k2 = 0; k2 < 6 * 120; k2++) {
      const t = k2 / 120;
      r.step({ steer: Math.min(1, t / 0.5) * 0.5, throttle: t < 1 ? 0.2 : 0.55, brake: 0 }, 1 / 120);
      const e = r.extras(); const s = r.snap();
      if (t > 1.5) { inner = Math.max(inner, e.wheelSlipRatio[2]); outer = Math.max(outer, e.wheelSlipRatio[3]); ax += s.lonG; n++; innerLoadMin = Math.min(innerLoadMin, s.wheels[2].load); }
      bmax = Math.max(bmax, Math.abs(s.sideslip));
      v1 = s.speed;
    }
    g(`${car} ${surf} diffLockR=${k}: innerSlipMax=${inner.toFixed(2)} outer=${outer.toFixed(2)} lonG=${(ax / n).toFixed(2)} v=${(v1*3.6).toFixed(0)} βmax=${(bmax*57.3).toFixed(0)} innerLoadMin=${innerLoadMin.toFixed(0)}`);
  }
}
if (a[0] === 'e5') {
  for (const [th, stv] of [[0.6, -0.04], [0.6, -0.07], [0.7, -0.07]]) for (const d of ['open', 'viscous', 'locked'] as const) { const car = 'jifeng';
    const r = new ThumbGtRunner({ car, surface: 'split', diff: ['viscous', d] });
    r.reset({ pos: [0, 0, 100], yaw: 0, speed: 0 });
    let t10 = -1, inner = 0, outer = 0, xs = 0, bmax = 0;
    for (let k = 0; k < 6 * 120; k++) {
      const t = k / 120;
      r.step({ steer: stv, throttle: t < 0.5 ? 0 : th, brake: 0 }, 1 / 120);
      const s = r.snap(); const e = r.extras();
      if (t10 < 0 && s.speed * 3.6 >= 30) t10 = t - 0.5;
      inner += Math.max(0, e.wheelSlipRatio[2]) ; outer += Math.max(0, e.wheelSlipRatio[3]);
      xs = s.pos[0]; if (k % 120 === 0) xs += 0; bmax = Math.max(bmax, Math.abs(s.sideslip));
    }
    const s = r.snap();
    g(`th${th} st${stv} ${d}: t30=${t10.toFixed(2)} v6s=${(s.speed*3.6).toFixed(0)} z=${s.pos[2].toFixed(0)} slipL(avg)=${(inner/720).toFixed(2)} slipR=${(outer/720).toFixed(2)} x=${xs.toFixed(1)} βmax=${(bmax*57.3).toFixed(1)}`);
  }
}
if (a[0] === 'e1') {
  for (const as of [0, 0.5, 1]) {
    const r = new ThumbGtRunner({ assists: { ...THUMB, assist: as } as any });
    r.reset({ pos: [0, 0, 100], yaw: 0, speed: 90 / 3.6 });
    const rows: string[] = [];
    for (let k = 0; k < 6 * 120; k++) {
      const t = k / 120;
      r.step({ steer: t < 0.5 ? 0 : t < 3 ? 0.6 : 0, throttle: 1, brake: 0 }, 1 / 120);
      if (k % 60 === 0) { const s = r.snap(); rows.push(`${t.toFixed(0)}s v${(s.speed*3.6).toFixed(0)} β${(s.sideslip*57.3).toFixed(0)} x${s.pos[0].toFixed(0)} z${s.pos[2].toFixed(0)}`); }
    }
    g(`assist=${as}: ${rows.join(' | ')}`);
  }
}
