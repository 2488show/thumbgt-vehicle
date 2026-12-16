/**
 * 拉力赛段裁判：发车倒计时 → 计时 → 分段（split）→ 冲线。没有进站、旗、DRS、罚时、无线电。
 *
 * 赛段就是一条闭合线形从起终点出发跑 totalLaps 圈（游戏里是 1 圈，起点即终点；回归里可跑多圈）。
 * 分段线是赛道的分段终点（TrackDefinition.sectorEndCps）。实时差值：每 TRACE_STEP 米记一次本次用时，
 * 和参考成绩（setReference，通常是这台车在这条赛段的最好成绩）在同一距离的用时比。
 *
 * 'practice'：不倒计时，车第一次过线开始计时，不收车（回归脚本用）。其余：倒计时后放车，跑满收车。
 * 无限公路（config.mode === 'endless'）：倒计时后放车，过起点线只记一圈环线，永远不收车，由玩家在暂停菜单里结束。
 */
import { events } from '../core/events';
import type { TrackSpline } from '../core/track/TrackSpline';
import type { CarState, ICarService, IRaceDirector, RaceEntry, RacePhase, RaceState, World } from '../core/types';

/** 实时差值的采样间距（米）。 */
export const TRACE_STEP = 5;
/** 倒计时每一格（秒）；最后一格多停一会儿再放车。 */
const COUNT_STEP = 0.8;
const COUNT_HOLD = 0.9;
/** 'formation'：车摆好、镜头就位的时间。 */
const SETTLE = 1.0;
/** 放车后算作 'green' 的秒数（声音、画面用）。 */
const GREEN_SECONDS = 2;

/** 一次跑完的记录：总时间、各分段点的累计时间、每 TRACE_STEP 米的累计时间。 */
export interface StageRun {
  time: number;
  splits: number[];
  trace: number[];
}

interface Rec {
  entry: RaceEntry;
  /** 见过的正向过线次数（0 = 还没过线）。 */
  crossings: number;
  lastLap: number;
  lastSector: number;
  /** 本圈开始的 race.time；-1 = 还没开始计时。 */
  lapStart: number;
  backwards: boolean;
  trace: number[];
  splitsNow: number[];
  /** 上一次跑完那一圈的 trace（lastRun 用）。 */
  lastTrace: number[];
  ref: StageRun | null;
}

export class StageDirector implements IRaceDirector {
  private state: RaceState | null = null;
  private world: Omit<World, 'race'> | null = null;
  private cars: ICarService | null = null;
  private track: TrackSpline | null = null;
  private recs: Rec[] = [];
  private timed = true;
  private endless = false;
  private timer = 0;
  private readonly refs = new Map<number, StageRun>();

  /** 某辆车的参考成绩（实时差值、分段差值都和它比）。可在开赛前后任何时候设。 */
  setReference(carId: number, run: StageRun | null): void {
    if (run) this.refs.set(carId, run);
    else this.refs.delete(carId);
    const r = this.recs[carId];
    if (r) r.ref = run;
  }

  /** 这辆车上一次完整跑完的记录（冲线后可取；没跑完为 null）。 */
  lastRun(carId: number): StageRun | null {
    const r = this.recs[carId];
    return r && r.entry.lastLap > 0 ? { time: r.entry.lastLap, splits: r.entry.lastSplits.slice(), trace: r.lastTrace.slice() } : null;
  }

  createSession(world: Omit<World, 'race'>, cars: ICarService): RaceState {
    this.dispose();
    const cfg = world.config;
    this.world = world;
    this.cars = cars;
    this.track = world.track;
    this.timed = cfg.sessionType !== 'practice';
    this.endless = cfg.mode === 'endless';
    const splitCount = (world.trackDef.sectorEndCps?.length ?? 0) + 1;
    const entries: RaceEntry[] = world.cars.map((c, i) => ({
      carId: c.id,
      driverId: c.driverId,
      teamId: c.teamId,
      position: this.timed ? c.gridPosition : i + 1,
      gridPosition: c.gridPosition,
      lap: this.timed ? 1 : 0,
      lapsCompleted: 0,
      status: 'racing',
      gapToLeader: 0,
      lastLap: 0,
      bestLap: 0,
      currentLapTime: 0,
      lapTimes: [],
      finishTime: 0,
      splits: new Array(splitCount).fill(0),
      lastSplits: new Array(splitCount).fill(0),
      splitDelta: new Array(splitCount).fill(NaN),
      runDistance: 0,
      liveDelta: NaN,
    }));
    const entryByCar = entries.slice();
    entries.sort((a, b) => a.position - b.position);
    entries.forEach((e, i) => (e.position = i + 1));
    this.recs = entryByCar.map((entry) => ({ entry, crossings: 0, lastLap: 0, lastSector: 0, lapStart: -1, backwards: false, trace: [], splitsNow: [], lastTrace: [], ref: this.refs.get(entry.carId) ?? null }));
    this.state = {
      sessionType: cfg.sessionType,
      phase: this.timed ? 'idle' : 'racing',
      time: 0,
      lightsOn: 0,
      totalLaps: this.endless ? 0 : Math.max(1, cfg.laps),
      leaderLap: this.timed ? 1 : 0,
      entries,
      entryByCar,
      splitCount,
      results: null,
    };
    return this.state;
  }

  startProcedure(): void {
    const race = this.state;
    if (!race || !this.timed || race.phase !== 'idle') return;
    this.setPhase('formation');
    this.timer = SETTLE;
  }

  endSession(): void {
    const race = this.state;
    if (!race || race.phase === 'complete') return;
    this.classify();
    this.setPhase('complete');
  }

  dispose(): void {
    this.state = null;
    this.world = null;
    this.cars = null;
    this.track = null;
    this.recs = [];
  }

  update(world: World, dt: number): void {
    const race = this.state;
    if (!race || !this.track || world.mode !== 'live') return;
    if (race.phase === 'idle' || race.phase === 'complete') return;
    this.phaseMachine(dt);
    const running = race.phase !== 'formation' && race.phase !== 'lights';
    if (running) race.time += dt;
    const now = race.time;
    for (const car of world.cars) {
      const rec = this.recs[car.id];
      if (rec && rec.entry.status === 'racing') this.timing(rec, car, now, running);
    }
    this.classify();
    if (this.timed && !this.endless && race.entries.every((e) => e.status !== 'racing')) this.setPhase('complete');
  }

  /* ───────────────────────── 倒计时 ───────────────────────── */

  private phaseMachine(dt: number): void {
    const race = this.state!;
    if (race.phase === 'formation') {
      this.timer -= dt;
      if (this.timer <= 0) {
        this.setPhase('lights');
        race.lightsOn = 1;
        events.emit('race:lights', { lightsOn: 1 });
        this.timer = COUNT_STEP;
      }
    } else if (race.phase === 'lights') {
      this.timer -= dt;
      if (this.timer <= 0) {
        if (race.lightsOn < 5) {
          race.lightsOn++;
          events.emit('race:lights', { lightsOn: race.lightsOn });
          this.timer = race.lightsOn === 5 ? COUNT_HOLD : COUNT_STEP;
        } else this.go();
      }
    } else if (race.phase === 'green') {
      this.timer -= dt;
      if (this.timer <= 0) this.setPhase('racing');
    }
  }

  private go(): void {
    const race = this.state!;
    race.lightsOn = 0;
    race.time = 0;
    events.emit('race:lights', { lightsOn: 0 });
    this.setPhase('green');
    this.timer = GREEN_SECONDS;
    for (const c of this.world!.cars) this.cars?.holdCar(c.id, false);
    // 发车位在起点线后面：放车那一刻就开始计时，过起点线不算一圈。
    for (const rec of this.recs) {
      rec.lapStart = 0;
      rec.crossings = 0;
      rec.trace = [0];
      rec.splitsNow = [];
    }
  }

  private setPhase(phase: RacePhase): void {
    const race = this.state!;
    if (race.phase === phase) return;
    const previous = race.phase;
    race.phase = phase;
    events.emit('race:phase', { phase, previous });
  }

  /* ───────────────────────── 计时 ───────────────────────── */

  private timing(rec: Rec, car: CarState, now: number, running: boolean): void {
    const e = rec.entry;
    const race = this.state!;
    const lap = car.track.lap;
    if (lap > rec.lastLap) {
      if (running) this.crossLine(rec, car, now);
      rec.lastLap = lap;
      rec.lastSector = 0;
    } else if (lap < rec.lastLap) {
      rec.backwards = true;
      rec.lastLap = lap;
    }
    const sector = car.track.sector;
    if (sector !== rec.lastSector) {
      if (running && rec.lapStart >= 0 && sector === rec.lastSector + 1) this.split(rec, rec.lastSector, now);
      rec.lastSector = sector;
    }
    // 起点线后面的发车位：s 接近一整圈，算作 0 米。
    const len = this.track!.length;
    const s = car.track.s;
    const d = rec.splitsNow.length === 0 && rec.crossings === 0 && s > len - 60 ? 0 : s;
    e.runDistance = d;
    e.currentLapTime = rec.lapStart >= 0 && running ? now - rec.lapStart : 0;
    if (rec.lapStart >= 0 && running) {
      const k = Math.floor(d / TRACE_STEP);
      while (rec.trace.length <= k && rec.trace.length < Math.ceil(len / TRACE_STEP) + 2) rec.trace.push(e.currentLapTime);
      e.liveDelta = deltaAt(rec.ref, d, e.currentLapTime);
    } else e.liveDelta = NaN;
    e.lap = this.endless ? Math.max(1, lap) : this.timed ? Math.min(race.totalLaps, Math.max(1, lap)) : Math.max(0, lap);
  }

  private split(rec: Rec, index: number, now: number): void {
    const e = rec.entry;
    const t = now - rec.lapStart;
    if (rec.splitsNow.length !== index) return;
    rec.splitsNow.push(t);
    e.splits[index] = t;
    const ref = rec.ref ? rec.ref.splits[index] : 0;
    e.splitDelta[index] = ref > 0 ? t - ref : NaN;
    events.emit('race:split', { carId: e.carId, index, time: t, delta: e.splitDelta[index] });
  }

  private crossLine(rec: Rec, car: CarState, now: number): void {
    const race = this.state!;
    const e = rec.entry;
    if (rec.backwards) {
      rec.backwards = false;
      return;
    }
    if (rec.crossings === 0) {
      // 第一次过起点线：倒计时放车的已经在计时（发车位在线后），回归脚本（practice）从这里开始计时。
      rec.crossings = 1;
      if (rec.lapStart < 0) {
        rec.lapStart = now;
        rec.trace = [0];
        rec.splitsNow = [];
      }
      return;
    }
    if (rec.lapStart < 0) return;
    const time = now - rec.lapStart;
    const last = race.splitCount - 1;
    if (rec.splitsNow.length === last) this.split(rec, last, now);
    rec.crossings++;
    e.lapsCompleted++;
    e.lastLap = time;
    e.lapTimes.push(time);
    for (let i = 0; i < e.splits.length; i++) e.lastSplits[i] = rec.splitsNow[i] ?? 0;
    const len = this.track!.length;
    while (rec.trace.length < Math.ceil(len / TRACE_STEP) + 1) rec.trace.push(time);
    rec.lastTrace = rec.trace.slice();
    let personalBest = false;
    if (e.bestLap <= 0 || time < e.bestLap) {
      e.bestLap = time;
      personalBest = true;
    }
    events.emit('race:lap', { carId: e.carId, lap: e.lapsCompleted, time, personalBest, fastestOverall: false, position: e.position });
    rec.lapStart = now;
    rec.trace = [0];
    rec.splitsNow = [];
    for (let i = 0; i < e.splits.length; i++) {
      e.splits[i] = 0;
      e.splitDelta[i] = NaN;
    }
    if (this.timed && !this.endless && e.lapsCompleted >= race.totalLaps) {
      e.status = 'finished';
      e.finishTime = e.lapTimes.reduce((a, b) => a + b, 0);
      e.currentLapTime = 0;
      this.classify();
      if (race.phase === 'racing' || race.phase === 'green') this.setPhase('finished');
      events.emit('race:finish', { carId: e.carId, position: e.position });
      this.cars?.holdCar(e.carId, false);
    }
  }

  /** 名次：先冲线的按总时间，其余按跑过的距离。 */
  private classify(): void {
    const race = this.state!;
    const len = this.track!.length;
    const dist = (e: RaceEntry): number => e.lapsCompleted * len + e.runDistance;
    const order = race.entries.slice().sort((a, b) => {
      const fa = a.status === 'finished';
      const fb = b.status === 'finished';
      if (fa && fb) return a.finishTime - b.finishTime;
      if (fa !== fb) return fa ? -1 : 1;
      return dist(b) - dist(a);
    });
    order.forEach((e, i) => {
      const to = i + 1;
      if (e.position !== to && race.phase !== 'formation' && race.phase !== 'lights') events.emit('race:position-change', { carId: e.carId, from: e.position, to });
      e.position = to;
      race.entries[i] = e;
    });
    race.leaderLap = race.entries[0] ? race.entries[0].lap : 0;
  }
}

/** 在距离 d 处，本次用时 t 比参考成绩快（负）或慢（正）多少秒；没有参考为 NaN。 */
export const deltaAt = (ref: StageRun | null, d: number, t: number): number => {
  if (!ref || ref.trace.length < 2) return NaN;
  const x = d / TRACE_STEP;
  const i = Math.floor(x);
  if (i < 0 || i + 1 >= ref.trace.length) return NaN;
  const r = ref.trace[i] + (ref.trace[i + 1] - ref.trace[i]) * (x - i);
  return t - r;
};
