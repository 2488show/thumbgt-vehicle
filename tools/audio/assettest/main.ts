/**
 * [报告 8] 音频接口离线检查（tools/audio/test-assets.mjs 构建并在无头浏览器里跑）：
 * 1. 素材加载层：manifest → 解码；有的素材能播、随机变体不连续重复、没有的返回 null（回退合成声）。
 * 2. Sound 接上素材：一段合成的砂石路 + 加速带释放，日志里应出现 sample:roll_dirt 之外的 sample:boost_thump / stone_hit。
 * 3. 领航员：真实赛道、按曲率限速的车速曲线，用假片段（不同音高的短音）念 60 秒，记录每句的提前秒数，录成 wav。
 */
import { AudioBank } from '../../../src/game/audio/assets';
import { CodriverVoice, CodriverPlanner, FRAGMENTS } from '../../../src/game/audio/Codriver';
import { Sound, type SoundFrame } from '../../../src/game/Sound';
import { specOf } from '../../../src/core/cars';
import { COURSES } from '../../../src/core/courses';
import { TrackSpline } from '../../../src/core/track/TrackSpline';
import { buildPacenotes } from '../../../src/race/Pacenotes';

const b64 = (a: Float32Array): string => {
  const pcm = new Int16Array(a.length);
  for (let i = 0; i < a.length; i++) pcm[i] = Math.max(-1, Math.min(1, a[i])) * 32767;
  const u8 = new Uint8Array(pcm.buffer);
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
};

(window as unknown as Record<string, unknown>).runTest = async (courseId: string) => {
  const out: Record<string, unknown> = {};
  // 1. 加载层
  const probe = new OfflineAudioContext(1, 4410, 44100);
  const bank = new AudioBank('./assets/audio/');
  await bank.load(probe);
  out.loaded = bank.size;
  out.hasLandHeavy = bank.has('land_heavy');
  out.hasWallHit = bank.has('wall_hit');
  const seq: number[] = [];
  for (let i = 0; i < 40; i++) seq.push(Math.round((bank.pick('land_heavy')?.duration ?? 0) * 1000));
  out.variantsSeen = [...new Set(seq)].sort();
  out.consecutiveRepeats = seq.filter((d, i) => i > 0 && d === seq[i - 1]).length;
  out.missingPlay = bank.play(probe, 'wall_hit', probe.destination) === null;

  // 2. Sound 接上素材：8 秒砂石路，第 3 秒加速带释放，第 5 秒完美落地。
  const spec = specOf('jifeng');
  const frames: SoundFrame[] = [];
  for (let i = 0; i < 8 * 60; i++) {
    const t = i / 60;
    const v = 12 + 3 * t;
    frames.push({
      rpm: 3000 + 300 * (t % 3), throttle: 1, boost: 0.5, limiter: false, gear: 2 + Math.floor(t / 3), speed: v, slide: t > 6 ? 0.6 : 0.1,
      wheels: [0, 1, 2, 3].map(() => ({ contact: true, surface: 'dirt' as const, slip: 0.5, slipAngle: 0.05, locked: false })),
      exitBoost: 0, driftCharge: 0, slipstream: 0,
      ...(i === 180 ? { release: 3 } : {}), ...(i === 300 ? { landed: 'perfect' as const } : {}),
    });
  }
  const r = await Sound.renderScript(spec, frames, 60, undefined, bank);
  const kinds: Record<string, number> = {};
  for (const e of r.events) kinds[e.kind] = (kinds[e.kind] ?? 0) + 1;
  out.soundEvents = kinds;
  const fallback = await Sound.renderScript(spec, frames.slice(0, 240), 60, undefined, new AudioBank('./nope/'));
  let peak = 0;
  for (const x of fallback.samples) peak = Math.max(peak, Math.abs(x));
  out.fallbackPeak = Math.round(peak * 1000) / 1000;
  out.fallbackSamples = fallback.events.filter((e) => e.kind.startsWith('sample:')).length;

  // 3. 领航员时机
  const def = COURSES.find((c) => c.id === courseId) ?? COURSES[0];
  const track = new TrackSpline(def);
  const notes = buildPacenotes(track);
  const fps = 60;
  const secs = 60;
  const sr = 44100;
  const off = new OfflineAudioContext(1, sr * (secs + 1), sr);
  const cd = new CodriverVoice(off, bank, off.destination, false);
  cd.setNotes(notes, track);
  cd.log = [];
  const traj: { t: number; s: number; v: number }[] = [];
  let s = 5;
  let v = 0;
  for (let i = 0; i < secs * fps; i++) {
    // 限速：前方 60 米内最大曲率允许的速度，加速 6 m/s²，刹车 12 m/s²。
    let k = 0;
    for (let d = 0; d <= 60; d += 4) k = Math.max(k, Math.abs(track.sampleAt((s + d) % track.length).curvature));
    const vmax = Math.min(40, Math.sqrt(9 / Math.max(k, 1e-4)));
    v = v < vmax ? Math.min(vmax, v + 6 / fps) : Math.max(vmax, v - 12 / fps);
    traj.push({ t: i / fps, s, v });
    s = (s + v / fps) % track.length;
  }
  traj.forEach((p, i) => {
    void off.suspend(i / fps).then(() => {
      cd.update(p.s, p.v, true, 1 / fps);
      void off.resume();
    });
  });
  const buf = await off.startRendering();
  const reachAt = (s0: number, t0: number): number => {
    for (const p of traj) if (p.t >= t0 && track.distanceForward(p.s, s0) < 2) return p.t;
    return NaN;
  };
  const calls = cd.log.map((c) => ({ t: +c.t.toFixed(2), text: c.text, mode: c.mode, lead: +(reachAt(c.s, c.t) - c.t).toFixed(2) }));
  out.calls = calls;
  out.dropped = cd.dropped;
  out.notesPassed = notes.filter((n) => n.s > 5 && n.s < s).length;
  out.fragments = FRAGMENTS.length;
  out.planner = typeof CodriverPlanner;
  out.wav = b64(buf.getChannelData(0));
  return out;
};
