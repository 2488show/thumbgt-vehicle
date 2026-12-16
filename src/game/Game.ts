/**
 * The game: one course, one race at a time. Wires the simulation (physics, AI, race director — fixed 120 Hz steps)
 * to the drawing, the sound and the two ways of driving.
 *
 * Per frame: controls → [fixed steps: player input → AI → physics → race] → cars / effects / camera → sound → HUD → draw.
 */
import * as THREE from 'three';
import { ARC } from '../physics/CarSim';
import { Post } from './Post';
import { buzz } from './haptic'; // [丁] 触觉事件
import { MAX_PHYSICS_STEPS_PER_FRAME, PHYSICS_DT } from '../core/constants';
import { CAR_SPECS, peakPower, specOf } from '../core/cars';
import { AI_ASSISTS, CONTROL_PRESETS, type ControlMode } from '../core/controls';
import { COURSES } from '../core/courses';
import { events } from '../core/events';
import { DRIVERS, DRIVER_BY_ID, TEAMS, TEAM_BY_ID } from '../core/teams';
import { TrackSpline } from '../core/track/TrackSpline';
import type { CarEntryConfig, CarState, DriverDef, SessionConfig, World } from '../core/types';
import { createEnvironment } from '../core/world';
import { AIDrivers } from '../ai/AIDrivers';
import { VehiclePhysics } from '../physics/VehiclePhysics';
import { RaceDirector } from '../race/RaceDirector';
import { buildCarMesh, shadowTexture, type CarView } from './CarMesh';
import { Controls } from './Controls';
import { Fx, SPRITE } from './Fx';
import { Hud, formatTime } from './Hud';
import { Menu, type ResultRow } from './Menu';
import { Sound } from './Sound';
import { buildTrackScene, type TrackScene } from './TrackScene';
import { LEVELS, applyTunable, installTuning, loadSettings, saveSettings, type Settings, LOOK } from './settings';
import { PAL } from './toon';
import { pilotBot } from '../sim/bots';

type Phase = 'garage' | 'loading' | 'grid' | 'race' | 'paused' | 'results';

const wrapPi = (a: number): number => {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
};
const clamp = (x: number, a: number, b: number): number => Math.min(b, Math.max(a, x));
const smooth = (a: number, b: number, x: number): number => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

export class Game {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(60, 1, 0.35, 7000);
  private readonly host: HTMLElement;
  private readonly settings: Settings;
  private readonly sound = new Sound();
  private readonly controls: Controls;
  private readonly hud: Hud;
  private readonly menu: Menu;
  private readonly fx = new Fx();
  private trackDef = COURSES[0];
  private spline!: TrackSpline;
  private trackScene!: TrackScene;
  private sunLight!: THREE.DirectionalLight;
  private readonly sessionGroup = new THREE.Group();

  private phase: Phase = 'garage';
  private physics: VehiclePhysics | null = null;
  private ai: AIDrivers | null = null;
  private race: RaceDirector | null = null;
  private world: World | null = null;
  private views: CarView[] = [];
  private shadows: THREE.Mesh[] = [];
  private aiIds: number[] = [];
  private offs: (() => void)[] = [];
  private garageCar: CarView | null = null;
  private garageShadow: THREE.Mesh | null = null;
  private garageAngle = 0.6;

  private last = performance.now();
  private acc = 0;
  private clock = 0;
  private resultsAt = -1;
  private raceStartClock = 0;
  private wantReset = false;
  private wallCooldown: number[] = [];
  // Camera.
  private camYaw = 0;
  private camPos = new THREE.Vector3();
  private camLook = new THREE.Vector3();
  private camSnap = true;
  private camFar = false;
  private cam = { dist: 1, height: 1, fov: 1, slide: 1 };
  private post!: Post;
  private slowMo = 0;
  private shiftKick = 0;
  private lead = 0;
  private pushOn = false;
  private pushFlame = 0;
  private camFov = 72;
  private camSpeedPrev = 0;
  private camAcc = 0;
  private accFeel = 0;
  private camPush = 0;
  private slowFrames = 0;
  private fastFrames = 0;
  private autoScale = 1;
  private camDirPrev = 0;
  private camTurn = 0;
  private orbit = 0;
  // Drift score.
  private driftTotal = 0;
  private driftLive = 0;
  private driftGap = 0;
  private lastHandbrake = false;
  private bestBefore = 0;
  private portrait = false;
  private fps = 60;
  /** Demo / playtest: a scripted thumb does the steering (add #demo to the address). */
  private demo = window.location.hash.includes('demo');
  private readonly demoState = { steer: 0 };

  constructor(canvas: HTMLCanvasElement, touch: HTMLElement, ui: HTMLElement) {
    this.host = canvas.parentElement as HTMLElement;
    this.settings = loadSettings();
    if (!CAR_SPECS.some((c) => c.id === this.settings.carId)) this.settings.carId = CAR_SPECS[0].id;

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.post = new Post(this.renderer);
    this.renderer.setClearColor(PAL.skyHorizon);
    this.scene.fog = new THREE.Fog(PAL.fog, 240, 2600);

    this.scene.add(this.sessionGroup, this.fx.group);
    const hemi = new THREE.HemisphereLight(0xffd6bc, 0x5b4a80, 1.5);
    this.sunLight = new THREE.DirectionalLight(0xffe0b0, 2.6);
    this.scene.add(hemi, this.sunLight);

    this.controls = new Controls(touch);
    this.hud = new Hud(ui);
    this.loadTrack(this.settings.trackId);
    this.hud.setVisible(false);
    this.hud.onPause = () => this.togglePause();
    this.hud.onReset = () => {
      this.wantReset = true;
    };
    this.menu = new Menu(ui, this.settings, {
      onCar: (id) => this.showGarageCar(id),
      onRev: () => this.sound.rev(specOf(this.settings.carId)),
      onStart: () => void this.startRace(),
      onChange: () => this.applySettings(),
      onResume: () => this.togglePause(),
      onRestart: () => void this.startRace(),
      onQuit: () => this.toGarage(),
      onTune: (id, v) => {
        applyTunable(id, v, this.tuningTargets);
        this.settings.tuning[id] = v;
        this.applySettings();
      },
      onUi: () => {
        this.sound.resume();
        this.sound.click();
      },
    });
    installTuning(this.settings, this.tuningTargets, () => this.applySettings());
    this.controls.onPause = () => this.togglePause();
    this.controls.onReset = () => {
      this.wantReset = true;
    };
    this.controls.onCamera = () => {
      this.camFar = !this.camFar;
    };
    this.sound.onShift = (down) => {
      // A gear going in is felt: the view jolts, harder on a downshift.
      this.shiftKick = down ? 1.6 : 1.1;
      // [丁] 换挡的震动、闪光和仪表跳动改由 Hud 从 car.engine.gear 的变化判断（不依赖声音），这里不再重复
      if (!down && this.accFeel > 0.25) this.exhaustPop(true);
    };
    this.sound.onPop = (big) => this.exhaustPop(big);
    this.sound.onBlowOff = () => {
      const car = this.player();
      if (car) this.fx.word(SPRITE.hiss, car.position, 1.2, 0.6);
    };

    const unlock = (): void => this.sound.resume();
    // (Some phones only count the end of a touch as a gesture that may start sound.)
    for (const type of ['pointerdown', 'pointerup', 'touchend', 'click', 'keydown']) window.addEventListener(type, unlock);
    window.addEventListener('resize', () => this.resize());
    window.addEventListener('orientationchange', () => setTimeout(() => this.resize(), 120));
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.phase === 'race') this.togglePause();
    });
    this.resize();
    this.applySettings();
    this.toGarage();
    requestAnimationFrame((t) => this.frame(t));
  }

  /** Build (or swap to) a course: its spline, its scenery and its map. */
  private loadTrack(id: string): void {
    const def = COURSES.find((c) => c.id === id) ?? COURSES[0];
    if (this.trackScene && def === this.trackDef) return;
    if (this.trackScene) {
      this.scene.remove(this.trackScene.group);
      this.trackScene.dispose();
    }
    this.trackDef = def;
    this.settings.trackId = def.id;
    this.spline = new TrackSpline(def);
    this.trackScene = buildTrackScene(this.spline, def);
    this.scene.add(this.trackScene.group);
    this.sunLight.position.copy(this.trackScene.sunDir).multiplyScalar(200);
    this.hud.setCourse(this.trackScene.outline);
  }

  private readonly tuningTargets = {
    range: (share: number): void => {
      this.controls.range = share;
    },
    camera: (key: 'dist' | 'height' | 'fov' | 'slide', v: number): void => {
      this.cam[key] = v;
    },
  };

  private player(): CarState | null {
    return this.world ? this.world.cars[this.world.playerCarId] : null;
  }

  /* ───────────────────────── settings & layout ───────────────────────── */

  private applySettings(): void {
    this.sound.setVolume(this.settings.volume);
    this.sound.setMuted(this.settings.muted);
    this.setPixelRatio();
    this.hud.prefs(this.settings); // [丁] 震动、闪光、底盘仪表、拇指轨迹的开关
    // A feel slider takes effect at once, even mid-race.
    if (this.world && this.physics && (this.phase === 'race' || this.phase === 'paused' || this.phase === 'grid')) this.physics.setAssists(this.world.playerCarId, CONTROL_PRESETS.thumb);
    // A different course is built as soon as it is picked, so the garage shows it.
    if (this.phase === 'garage' && this.trackScene && this.settings.trackId !== this.trackDef.id) {
      // [丁] 先让“载入中”画出来，下一帧再建赛道（B11）
      const want = this.settings.trackId;
      this.menu.busy(true);
      requestAnimationFrame(() =>
        setTimeout(() => {
          if (this.phase === 'garage' && this.settings.trackId === want && want !== this.trackDef.id) {
            this.loadTrack(want);
            this.showGarageCar(this.settings.carId);
            this.camSnap = true;
          }
          this.menu.busy(false);
        }, 30),
      );
      // [丁] end
    }
    saveSettings(this.settings);
  }

  private setPixelRatio(): void {
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1) * this.settings.quality * this.autoScale);
  }

  /** Keep the frame rate: if the phone cannot hold it, draw fewer pixels rather than fewer frames. */
  private watchFrameRate(dt: number): void {
    if (dt <= 0 || dt > 0.25) return;
    // Not during the first seconds of a race: shaders are still compiling and every frame is long.
    if (this.clock - this.raceStartClock < 4) return;
    if (dt > 1 / 48) this.slowFrames++;
    else this.fastFrames++;
    const n = this.slowFrames + this.fastFrames;
    if (n < 150) return;
    const slow = this.slowFrames / n;
    this.slowFrames = 0;
    this.fastFrames = 0;
    const was = this.autoScale;
    if (slow > 0.35 && this.autoScale > 0.5) this.autoScale = Math.max(0.5, this.autoScale * 0.85);
    else if (slow < 0.03 && this.autoScale < 1) this.autoScale = Math.min(1, this.autoScale * 1.08);
    if (this.autoScale !== was) {
      this.fx.setQuality(Math.max(0.5, this.autoScale));
      this.setPixelRatio();
      const w = this.host.clientWidth || window.innerWidth;
      const h = this.host.clientHeight || window.innerHeight;
      this.renderer.setSize(w, h, false);
      this.post.resize();
    }
  }

  private resize(): void {
    const w = this.host.clientWidth || window.innerWidth;
    const h = this.host.clientHeight || window.innerHeight;
    this.portrait = h > w;
    this.setPixelRatio();
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.shiftX = -1;
    this.camera.clearViewOffset();
    this.camera.updateProjectionMatrix();
    this.hud.layout();
    this.menu.layout();
  }

  /* ───────────────────────── garage ───────────────────────── */

  private coloursOf(driver: DriverDef): [number, number, number] {
    const team = TEAM_BY_ID[driver.teamId];
    const second = DRIVERS.filter((d) => d.teamId === driver.teamId).indexOf(driver) > 0;
    const hex = (s: string): number => parseInt(s.replace('#', ''), 16);
    return second ? [hex(team.secondaryColor), hex(team.primaryColor), hex(team.accentColor)] : [hex(team.primaryColor), hex(team.secondaryColor), hex(team.accentColor)];
  }

  private makeShadow(length: number, width: number): THREE.Mesh {
    const geo = new THREE.PlaneGeometry(width * 1.16, length * 1.08);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({ map: shadowTexture(), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
    const m = new THREE.Mesh(geo, mat);
    m.renderOrder = 2;
    return m;
  }

  private placeShadow(shadow: THREE.Mesh, view: CarView, groundY: number): void {
    const p = view.root.position;
    const sd = this.trackScene.sunDir;
    // Thrown away from the low sun.
    shadow.position.set(p.x - sd.x * 0.55, groundY + 0.035, p.z - sd.z * 0.55);
    _e.setFromQuaternion(view.root.quaternion, 'YXZ');
    shadow.rotation.set(0, _e.y, 0);
  }

  private clearGarageCar(): void {
    if (this.garageCar) {
      this.sessionGroup.remove(this.garageCar.root);
      this.garageCar.dispose();
      this.garageCar = null;
    }
    if (this.garageShadow) {
      this.sessionGroup.remove(this.garageShadow);
      this.garageShadow.geometry.dispose();
      (this.garageShadow.material as THREE.Material).dispose();
      this.garageShadow = null;
    }
  }

  private showGarageCar(carId: string): void {
    this.clearGarageCar();
    const spec = specOf(carId);
    const driver = DRIVERS.find((d) => TEAM_BY_ID[d.teamId].carId === carId) ?? DRIVERS[0];
    const [a, b, c] = this.coloursOf(driver);
    const view = buildCarMesh(spec, a, b, c);
    const slot = this.spline.gridSlot(0);
    view.root.position.copy(slot.position);
    view.root.quaternion.copy(slot.quaternion);
    this.sessionGroup.add(view.root);
    this.garageCar = view;
    this.garageShadow = this.makeShadow(spec.length, spec.width);
    this.sessionGroup.add(this.garageShadow);
    this.placeShadow(this.garageShadow, view, slot.position.y);
  }

  private toGarage(): void {
    this.teardown();
    this.phase = 'garage';
    this.hud.setVisible(false);
    this.controls.enabled = false;
    this.showGarageCar(this.settings.carId);
    this.menu.showGarage();
    this.camSnap = true;
  }

  /* ───────────────────────── race lifecycle ───────────────────────── */

  private teardown(): void {
    for (const off of this.offs) off();
    this.offs = [];
    this.sound.stopRace();
    for (const v of this.views) {
      this.sessionGroup.remove(v.root);
      v.dispose();
    }
    for (const s of this.shadows) {
      this.sessionGroup.remove(s);
      s.geometry.dispose();
      (s.material as THREE.Material).dispose();
    }
    this.views = [];
    this.shadows = [];
    this.race?.dispose();
    this.ai?.dispose();
    this.physics?.dispose();
    this.race = null;
    this.ai = null;
    this.physics = null;
    this.world = null;
    this.aiIds = [];
    this.fx.reset(0);
  }

  private async startRace(): Promise<void> {
    this.sound.resume();
    this.phase = 'loading';
    this.menu.showLoading(true);
    this.hud.setVisible(false);
    this.controls.enabled = false;
    // Let the "loading" card paint before the build blocks the thread.
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));
    this.teardown();
    this.clearGarageCar();

    const s = this.settings;
    if (this.settings.trackId !== this.trackDef.id) this.loadTrack(this.settings.trackId);
    const playerDriver = DRIVERS.find((d) => TEAM_BY_ID[d.teamId].carId === s.carId) ?? DRIVERS[0];
    const rivals = DRIVERS.filter((d) => d.id !== playerDriver.id).slice(0, clamp(s.rivals, 0, DRIVERS.length - 1));
    // Grid: quickest cars at the front, the player a little behind the middle so there is someone to chase.
    const pace = (d: DriverDef): number => {
      const spec = specOf(TEAM_BY_ID[d.teamId].carId);
      return (peakPower(spec).kw / (spec.mass + spec.fuel)) * spec.tyre.mu * (0.9 + 0.1 * d.skill.pace);
    };
    const order = [...rivals].sort((a, b) => pace(b) - pace(a));
    order.splice(Math.min(order.length, Math.round(order.length * 0.6)), 0, playerDriver);
    const lineup = [playerDriver, ...rivals];
    const config: SessionConfig = {
      mode: 'quick-race',
      sessionType: 'race',
      circuitId: this.trackDef.id,
      laps: s.laps,
      playerDriverId: playerDriver.id,
      aiDifficulty: LEVELS[clamp(s.level, 0, LEVELS.length - 1)].ai,
      aiCount: rivals.length,
      weather: 'dry',
      timeOfDay: -1,
      assists: CONTROL_PRESETS.thumb,
      startingCompound: 'medium',
      gridOrder: 'qualifying',
      randomEvents: false,
      rules: 'street',
    };
    const entries: CarEntryConfig[] = lineup.map((d, i) => ({ carId: i, driverId: d.id, teamId: d.teamId, isPlayer: i === 0, compound: 'medium', gridPosition: order.indexOf(d) + 1 }));
    const physics = new VehiclePhysics();
    const ai = new AIDrivers();
    const race = new RaceDirector();
    const partial = { trackDef: this.trackDef, track: this.spline, teams: TEAMS, drivers: DRIVERS, teamById: TEAM_BY_ID, driverById: DRIVER_BY_ID, config };
    const cars = physics.createSession(partial, entries);
    for (const c of cars) physics.setAssists(c.id, c.isPlayer ? CONTROL_PRESETS.thumb : AI_ASSISTS);
    const env = createEnvironment(this.trackDef.environment.timeOfDay);
    const noRace: Omit<World, 'race'> = { mode: 'live', config, trackDef: this.trackDef, track: this.spline, cars, env, playerCarId: 0, time: 0, realTime: 0, paused: false, racingLine: null, teams: TEAMS, drivers: DRIVERS, teamById: TEAM_BY_ID, driverById: DRIVER_BY_ID };
    const world: World = { ...noRace, race: race.createSession(noRace, physics) };
    this.aiIds = cars.filter((c) => !c.isPlayer).map((c) => c.id);
    world.racingLine = ai.createSession(world, this.aiIds);
    this.physics = physics;
    this.ai = ai;
    this.race = race;
    this.world = world;

    for (const c of cars) {
      const spec = specOf(c.specId);
      const [a, b, acc] = this.coloursOf(DRIVER_BY_ID[c.driverId]);
      const view = buildCarMesh(spec, a, b, acc);
      this.sessionGroup.add(view.root);
      this.views.push(view);
      const sh = this.makeShadow(spec.length, spec.width);
      this.sessionGroup.add(sh);
      this.shadows.push(sh);
      physics.placeOnGridSlot(c.id, c.gridPosition - 1);
      physics.holdCar(c.id, true);
    }
    this.wallCooldown = cars.map(() => 0);
    this.fx.reset(cars.length);
    this.driftTotal = 0;
    this.driftLive = 0;
    this.resultsAt = -1;
    this.raceStartClock = this.clock;
    this.acc = 0;
    this.bestBefore = this.settings.best[`${this.trackDef.id}:${s.carId}`] ?? 0;
    this.hud.begin(this.bestBefore, cars.length <= 1); // [丁] 个人最好、单车时不显示名次
    this.subscribe(world);

    this.controls.enabled = true;
    this.hud.setVisible(true);
    this.hud.layout();
    this.menu.showLoading(false);
    this.sound.startRace(world);
    this.camSnap = true;
    this.orbit = 0;
    this.phase = 'grid';
    race.startProcedure();
    if (!this.settings.seenHelp) {
      this.hud.tip('按住屏幕任意处，左右拉 = 车尾甩多少 · 松手回正', 8);
      this.settings.seenHelp = true;
      saveSettings(this.settings);
    }
  }

  private subscribe(world: World): void {
    const me = world.playerCarId;
    this.offs.push(
      events.on('race:lights', ({ lightsOn }) => {
        if (lightsOn === 1) this.hud.say('预备', 1.2);
        if (lightsOn >= 3) {
          this.hud.shout(String(6 - lightsOn));
          this.sound.beep(false);
        }
        if (lightsOn === 0) {
          this.hud.shout('GO!', false, false);
          this.sound.beep(true);
          this.phase = 'race';
        }
      }),
      events.on('race:lap', ({ carId, lap, time, personalBest }) => {
        if (carId !== me) return;
        const total = world.race.totalLaps;
        if (lap < total) {
          if (lap === total - 1) this.hud.shout('最后一圈', true, true);
          this.hud.say(`第 ${lap} 圈 ${formatTime(time)}${personalBest ? ' · 个人最快' : ''}`, 3);
          if (personalBest) this.sound.chime();
        }
        const key = `${this.trackDef.id}:${this.settings.carId}`;
        if (time > 0 && (!(this.settings.best[key] > 0) || time < this.settings.best[key])) {
          this.settings.best[key] = time;
          saveSettings(this.settings);
        }
      }),
      events.on('race:finish', ({ carId, position }) => {
        if (carId !== me) return;
        // [丁] 没有对手时不喊名次（B8）
        const solo = world.race.entries.length <= 1;
        this.hud.shout(solo ? '完赛' : position === 1 ? '冠军!' : `P${position}`, solo || position === 1, true);
        this.sound.chime();
        this.resultsAt = this.clock + 2.4;
        this.controls.enabled = false;
      }),
      events.on('race:position-change', ({ carId, from, to }) => {
        if (carId === me && this.phase === 'race' && world.race.phase === 'racing') this.hud.say(to < from ? `超车! 升到 P${to}` : `被超了 · P${to}`, 1.8);
      }),
      events.on('car:collision', ({ carId, withCar, impulse, point }) => {
        // Each car–car contact is reported once per car: draw it once.
        if (withCar >= 0 && carId > withCar) return;
        const d = point.distanceTo(this.camera.position);
        if (d > 70) return;
        const strength = impulse / 1300 / 7;
        if (strength < 0.12) return;
        this.fx.impact(point, strength, false);
        this.sound.crash(strength * clamp(1.4 - d / 50, 0.15, 1), false);
      }),
      events.on('car:reset', ({ carId }) => {
        if (carId === me) {
          this.hud.say('已拖回路上', 1.6);
          this.camSnap = true;
          this.driftLive = 0;
        }
      }),
    );
  }

  private togglePause(): void {
    if (this.phase === 'race' || this.phase === 'grid') {
      this.pausedFrom = this.phase;
      this.phase = 'paused';
      this.controls.enabled = false;
      this.sound.setPaused(true);
      this.menu.showPause();
    } else if (this.phase === 'paused') {
      this.phase = this.pausedFrom;
      // (Not if the player has already crossed the line and is waiting for the results.)
      this.controls.enabled = this.resultsAt < 0;
      this.sound.setPaused(false);
      this.menu.hide();
      this.acc = 0;
      this.last = performance.now();
    }
  }
  private pausedFrom: 'race' | 'grid' = 'race';

  private showResults(): void {
    const world = this.world;
    if (!world) return;
    this.phase = 'results';
    const race = world.race;
    const me = race.entryByCar[world.playerCarId];
    const leader = race.entries[0];
    const rows: ResultRow[] = race.entries.map((e) => {
      const d = DRIVER_BY_ID[e.driverId];
      const done = e.status === 'finished';
      let time = '未完赛'; // [丁] 成绩页出现后模拟已停，对手不会再跑完
      if (done) time = e === leader ? formatTime(e.finishTime) : e.lapsCompleted < leader.lapsCompleted ? `+${leader.lapsCompleted - e.lapsCompleted} 圈` : `+${(e.finishTime - leader.finishTime).toFixed(2)}`;
      const mine = e.carId === world.playerCarId;
      return { pos: e.position, code: mine ? '你' : d ? d.name : '?', car: TEAM_BY_ID[e.teamId]?.name ?? '', time, best: formatTime(e.bestLap), me: mine };
    });
    // [丁] 第一次跑不算“新纪录”；漂移总分记最高；单车显示完赛时间（A5、B8）
    this.driftTotal += this.driftLive;
    this.driftLive = 0;
    const dkey = `${this.trackDef.id}:${this.settings.carId}`;
    const driftBest = this.settings.driftBest?.[dkey] ?? 0;
    if (this.driftTotal > driftBest) {
      this.settings.driftBest = { ...(this.settings.driftBest ?? {}), [dkey]: Math.round(this.driftTotal) };
      saveSettings(this.settings);
    }
    this.hud.setVisible(false);
    this.menu.showResults(me.position, race.entries.length, rows, this.driftTotal, me.bestLap, this.bestBefore, formatTime(me.finishTime), driftBest);
    // [丁] end
  }

  /* ───────────────────────── simulation step ───────────────────────── */

  private step(dt: number): void {
    const world = this.world;
    const physics = this.physics;
    const ai = this.ai;
    const race = this.race;
    if (!world || !physics || !ai || !race) return;
    world.time += dt;
    const inp = this.controls.input;
    inp.reset = this.wantReset;
    this.wantReset = false;
    if (this.demo && this.controls.enabled) {
      const steer = inp.steer;
      pilotBot(world.cars[world.playerCarId], world, inp, this.demoState, dt, 1.6, CONTROL_PRESETS.thumb.driftMax);
      // A real thumb on the screen still wins.
      if (Math.abs(steer) > 0.02) inp.steer = steer;
    }
    physics.setInput(world.playerCarId, inp);
    ai.update(world, dt);
    for (const id of this.aiIds) physics.setInput(id, ai.getInput(id));
    physics.step(world, dt);
    race.update(world, dt);
    // Walls do not raise an event; look at what each car hit this step.
    for (const c of world.cars) {
      if (this.wallCooldown[c.id] > 0) {
        this.wallCooldown[c.id] -= dt;
        continue;
      }
      const hit = c.collision;
      if (!hit.active || hit.withCar >= 0) continue;
      const dv = hit.impulse / (specOf(c.specId).mass + 60);
      if (dv < 1.1) continue;
      this.wallCooldown[c.id] = 0.45;
      const d = hit.point.distanceTo(this.camera.position);
      if (d > 60) continue;
      const strength = dv / 9;
      this.fx.impact(hit.point, strength, true);
      this.sound.crash(strength * (c.isPlayer ? 1 : clamp(1.2 - d / 45, 0.1, 0.8)), true);
      if (c.isPlayer) {
        // [丁] 擦墙：震动/闪光；进行中的漂移作废要让人看见
        buzz('wall', strength);
        this.hud.bank(this.driftLive, true);
        this.driftLive = 0;
      }
    }
  }

  /* ───────────────────────── per-frame ───────────────────────── */

  private frame(now: number): void {
    requestAnimationFrame((t) => this.frame(t));
    const dt = clamp((now - this.last) / 1000, 0, 0.1);
    this.last = now;
    this.clock += dt;
    if (dt > 0) this.fps += (1 / dt - this.fps) * 0.05;
    if (this.phase === 'race') this.watchFrameRate(dt);
    this.controls.update(dt);

    const world = this.world;
    // [丁] 成绩页出现后模拟停下（A6）
    const simulating = world && (this.phase === 'grid' || this.phase === 'race');
    if (simulating) {
      // The whole simulation runs a little fast (LOOK.timeScale): same physics, more happening per second.
      if (this.slowMo > 0) this.slowMo -= dt;
      this.acc += dt * LOOK.timeScale * (this.slowMo > 0 ? 0.45 : 1);
      let n = 0;
      while (this.acc >= PHYSICS_DT && n < MAX_PHYSICS_STEPS_PER_FRAME) {
        this.step(PHYSICS_DT);
        this.acc -= PHYSICS_DT;
        n++;
      }
      if (n === MAX_PHYSICS_STEPS_PER_FRAME) this.acc = 0;
      world.realTime += dt;
    }
    if (world && this.resultsAt > 0 && this.clock >= this.resultsAt && this.phase === 'race') {
      this.resultsAt = -1;
      this.showResults();
    }

    if (world) {
      const me = world.cars[world.playerCarId];
      const lead = simulating && this.phase !== 'grid' ? Math.min(this.acc, PHYSICS_DT) : 0;
      this.lead = lead;
      for (let i = 0; i < world.cars.length; i++) {
        const c = world.cars[i];
        this.views[i].update(c, dt, c.chassis.held ? 0 : lead);
        this.placeShadow(this.shadows[i], this.views[i], this.spline.heightAt(c.track.s));
      }
      if (simulating) {
        this.updateDrift(me, dt);
        // The push out of a slide: flames from the exhaust and the speed lines come on.
        const push = me.engine.exitBoost ?? 0;
        if (push > 0.05) {
          this.pushFlame -= dt;
          if (this.pushFlame <= 0) {
            this.exhaustPop(!this.pushOn);
            this.pushFlame = 0.11;
          }
          if (!this.pushOn) {
            this.hud.say(push > 0.8 ? '完美!!' : push > 0.45 ? '漂亮!' : '不错', 0.9);
            // A perfect one gets a beat of slow motion and a buzz in the hand.
            if (push > 0.8) this.slowMo = 0.22;
            buzz(push > 0.8 ? 'perfect' : 'boost'); // [丁]
          }
          this.pushOn = true;
        } else {
          this.pushOn = false;
          this.pushFlame = 0;
        }
        const feel = clamp((me.speedAbs * LOOK.timeScale - 22) / 26, 0, 1) * 0.75 + Math.min(0.5, me.aero.slipstream * 1.8) + (this.driftLive > 0 ? 0.12 : 0) + push * 0.6 + this.accFeel * 0.55;
        this.fx.update(world, this.spline, this.camera, me, dt * (simulating ? LOOK.timeScale : 1), this.phase === 'race' ? Math.min(1, feel) : 0);
      }
      if (this.phase === 'results' || (this.resultsAt > 0 && this.phase === 'race')) this.orbitCamera(me.position, dt, 7.5, 2.2, 0.35);
      else if (this.phase === 'grid') this.gridCamera(me, dt);
      else this.chaseCamera(me, dt);
      {
        // The angle arc: slide angle as a share of this car's full angle.
        const q = me.quaternion;
        const yaw = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x));
        const full = (CONTROL_PRESETS.thumb.driftMax ?? 0.7) * (specOf(me.specId).slide ?? 1);
        const b = me.speedAbs > 6 ? wrapPi(yaw - Math.atan2(me.velocity.x, me.velocity.z)) : 0;
        this.hud.angle(b / full, ARC.sweetLo, ARC.sweetHi, me.engine.driftCharge ?? 0, this.phase === 'race' && me.speedAbs > 6);
      }
      if (this.phase !== 'results' && this.phase !== 'paused') this.hud.update(world, me, dt, this.controls.view, this.driftTotal, this.driftLive);
    } else if (this.garageCar) {
      this.garageAngle += dt * 0.28;
      this.menu.setSoundState(this.sound.state, this.settings.muted || this.settings.volume < 0.02);
      this.orbitGarage();
    }

    this.frameShift();
    this.camera.getWorldDirection(_v1);
    _v2.crossVectors(_v1, this.camera.up).normalize();
    this.sound.update(simulating ? world : null, this.camera.position, _v2, dt);
    if (this.phase !== 'race') this.post.blur = 0;
    this.post.render(this.scene, this.camera);
  }

  private updateDrift(car: CarState, dt: number): void {
    if (this.phase !== 'race' || car.status !== 'racing') return;
    const yaw = Math.atan2(2 * (car.quaternion.w * car.quaternion.y + car.quaternion.x * car.quaternion.z), 1 - 2 * (car.quaternion.y * car.quaternion.y + car.quaternion.x * car.quaternion.x));
    const dir = Math.atan2(car.velocity.x, car.velocity.z);
    const angle = car.speedAbs > 8 ? Math.abs(wrapPi(dir - yaw)) : 0;
    const onRoad = car.track.wheelsOff < 3;
    if (angle > 0.2 && angle < 1.5 && onRoad) {
      // Angle times speed: a long, fast, sideways corner is worth the most.
      this.driftLive += (angle * 57.3) * car.speedAbs * dt * 0.12;
      this.driftGap = 0;
    } else if (this.driftLive > 0) {
      this.driftGap += dt;
      if (!onRoad || angle >= 1.5) {
        this.hud.bank(this.driftLive, true); // [丁] 出界/打转：这段作废，显示出来
        this.driftLive = 0;
      } else if (this.driftGap > 0.7) {
        // [丁] 每段都入账（原来低于 60 分被静默丢掉，B8）
        this.driftTotal += this.driftLive;
        this.hud.bank(this.driftLive);
        this.driftLive = 0;
      }
    }
    
    this.lastHandbrake = car.engine.handbrake;
  }

  private exhaustPop(big: boolean): void {
    const world = this.world;
    if (!world) return;
    const view = this.views[world.playerCarId];
    const car = world.cars[world.playerCarId];
    if (!view) return;
    _v3.copy(view.exhaust);
    view.root.localToWorld(_v3);
    this.fx.flame(_v3, car.velocity.x * 0.9, car.velocity.z * 0.9);
    if (big) this.fx.word(SPRITE.pop, _v3, 1.1, 0.5);
  }

  /* ───────────────────────── cameras ───────────────────────── */

  private chaseCamera(car: CarState, dtRaw: number): void {
    // A long frame must not let the camera catch up all at once: that reads as the picture jumping.
    const dt = Math.min(dtRaw, 1 / 30);
    const cp = _cp.copy(car.position).addScaledVector(car.velocity, this.lead);
    const q = car.quaternion;
    const yaw = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x));
    const moving = car.speedAbs > 5;
    const dir = moving ? Math.atan2(car.velocity.x, car.velocity.z) : yaw;
    const slip = clamp(wrapPi(dir - yaw), -1.2, 1.2);
    // How fast the direction of travel is turning: the camera looks a little way into the corner.
    const turn = moving && !this.camSnap ? clamp(wrapPi(dir - this.camDirPrev) / Math.max(dt, 1e-3), -2, 2) : 0;
    this.camDirPrev = dir;
    this.camTurn += (turn - this.camTurn) * (1 - Math.exp(-dt * 3));
    // Follow where the car is going, not where it points: in a slide the car turns under the camera.
    const want = yaw + slip * this.cam.slide + this.camTurn * 0.22;
    if (this.camSnap) this.camYaw = want;
    this.camYaw += wrapPi(want - this.camYaw) * (1 - Math.exp(-dt * 5.5));
    this.shiftKick = Math.max(0, this.shiftKick - dt * 5.5);
    // How hard the car is gaining or losing speed, in g (in the game's own time): the camera shows it.
    const gNow = this.camSnap ? 0 : clamp((car.speedAbs - this.camSpeedPrev) / Math.max(dtRaw * LOOK.timeScale, 1e-3) / 9.81, -1.5, 1.5);
    this.camSpeedPrev = car.speedAbs;
    this.camAcc += (gNow - this.camAcc) * (1 - Math.exp(-dt * 7));
    const surge = clamp(this.camAcc / 0.7, 0, 1);
    const dive = clamp(-this.camAcc / 0.9, 0, 1);
    this.accFeel = surge;
    const push = car.engine.exitBoost ?? 0;
    const far = this.camFar ? 1.5 : 1;
    const speedK = smooth(8, 42, car.speedAbs);
    // Low and close behind the car: the road rushes past at eye level.
    // Under the push the car pulls away from the camera; on a gear change it checks for an instant.
    this.camPush += (push - this.camPush) * (1 - Math.exp(-dt * 6));
    const dist = 7.0 * this.cam.dist * far * (1 + 0.06 * speedK + 0.16 * this.camPush + 0.17 * surge - 0.1 * dive) - 0.45 * this.shiftKick;
    // Accelerating, the camera drops and falls behind (the car squats and leaves); braking, it rides up over the tail.
    const height = 2.5 * this.cam.height * far * (1 - 0.1 * surge + 0.1 * dive);
    const ahead = 7 + 5 * speedK;
    const fx = Math.sin(this.camYaw);
    const fz = Math.cos(this.camYaw);
    _v1.set(cp.x - fx * dist, cp.y + height, cp.z - fz * dist);
    if (!this.trackDef.flat) {
      // Never through a rock face or a rail: keep the camera inside the road corridor.
      const proj = this.spline.project(_v1.x, _v1.z, car.track.s);
      this.spline.corridorAt(proj.s, proj.lateral, _corr);
      const lim = clamp(proj.lateral, _corr.minLateral + 0.7, _corr.maxLateral - 0.7);
      if (lim !== proj.lateral) {
        this.spline.trackToWorld(proj.s, lim, _v2);
        _v1.x = _v2.x;
        _v1.z = _v2.z;
      }
      _v1.y = Math.max(_v1.y, this.spline.heightAt(proj.s) + 1.1);
    }
    _v2.set(cp.x + fx * ahead, cp.y + 1.5, cp.z + fz * ahead);
    if (this.camSnap) {
      this.camPos.copy(_v1);
      this.camLook.copy(_v2);
      this.camSnap = false;
      this.camTurn = 0;
    } else {
      // The camera keeps a fixed place relative to the car along the road (no lag to catch up, so no lurch);
      // only its swing round the car is eased, and that is done on the angle above.
      this.camPos.copy(_v1);
      this.camLook.copy(_v2);
    }
    this.camera.position.copy(this.camPos);
    const sh = this.fx.shake;
    if (sh > 0) this.camera.position.add(_v3.set((Math.random() - 0.5) * 0.3 * sh, (Math.random() - 0.5) * 0.24 * sh, (Math.random() - 0.5) * 0.3 * sh));
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(this.camLook);
    // Lean with the corner, like a drawn panel on a tilt.
    this.camera.rotateZ(-this.camTurn * 0.045);
    // Blur with speed, a touch more under the push; the picture is sharp around the car.
    this.post.blur += (clamp(speedK * 0.85 + push * 0.6 + surge * 0.55, 0, 1.6) * LOOK.blur - this.post.blur) * (1 - Math.exp(-dt * 4));
    const fovWant = 72 * this.cam.fov + 16 * speedK + 10 * push + 8 * surge - 5 * dive - 3 * this.shiftKick + 4 * Math.min(1, car.aero.slipstream / 0.25);
    this.camFov += (fovWant - this.camFov) * (1 - Math.exp(-dt * 6));
    if (Math.abs(this.camFov - this.camera.fov) > 0.02) {
      this.camera.fov = this.camFov;
      this.camera.updateProjectionMatrix();
    }
  }

  /** Before the start: a slow sweep from the front quarter round to the chase position. */
  private gridCamera(car: CarState, dt: number): void {
    this.orbit += dt;
    const q = car.quaternion;
    const yaw = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x));
    const t = smooth(0.3, 3.6, this.orbit);
    const a = yaw + Math.PI * (1 - t) * 0.82;
    const dist = 8.7 * this.cam.dist;
    const height = 5.7 * this.cam.height * (0.4 + 0.6 * t);
    this.camera.position.set(car.position.x - Math.sin(a) * dist, car.position.y + height, car.position.z - Math.cos(a) * dist);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(car.position.x, car.position.y + 0.8, car.position.z);
    this.camera.fov = 64 * this.cam.fov;
    this.camera.updateProjectionMatrix();
    this.camYaw = yaw;
    this.camSnap = true;
  }

  private orbitCamera(target: THREE.Vector3, dt: number, dist: number, height: number, rate: number): void {
    this.orbit += dt * rate;
    this.camera.position.set(target.x + Math.sin(this.orbit) * dist, target.y + height, target.z + Math.cos(this.orbit) * dist);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(target.x, target.y + 0.7, target.z);
  }

  private orbitGarage(): void {
    const car = this.garageCar;
    if (!car) return;
    const p = this.portrait;
    const c = car.root.position;
    const dist = p ? 9.2 : 7.6;
    const a = this.garageAngle;
    this.camera.position.set(c.x + Math.sin(a) * dist, c.y + (p ? 2.6 : 1.9), c.z + Math.cos(a) * dist);
    this.camera.up.set(0, 1, 0);
    this.camera.fov = p ? 62 : 46;
    this.camera.updateProjectionMatrix();
    this.camera.lookAt(c.x, c.y + 0.55, c.z);
  }

  /**
   * Slide the picture inside the frame (an off-centre projection, not a turn of the camera): the garage car sits in
   * the part of the screen the menu leaves free, and in a race the car sits above the gauge cluster.
   */
  private frameShift(): void {
    const w = this.host.clientWidth || window.innerWidth;
    const h = this.host.clientHeight || window.innerHeight;
    let x = 0;
    let y = 0;
    if (this.phase === 'garage') {
      if (this.portrait) y = h * 0.24;
      else x = w * 0.2;
    }
    if (x !== this.shiftX || y !== this.shiftY) {
      this.shiftX = x;
      this.shiftY = y;
      if (x === 0 && y === 0) this.camera.clearViewOffset();
      else this.camera.setViewOffset(w, h, x, y, w, h);
    }
  }
  private shiftX = 0;
  private shiftY = 0;

  /* ───────────────────────── test hooks ───────────────────────── */

  /** For automated playtests only. */
  get debug(): { phase: Phase; world: World | null; fps: number; triangles: number; calls: number; controls: Controls; settings: Settings; start(): Promise<void>; garage(): void; setDemo(on: boolean): void; renderEngine(id: string, rpm: number, throttle: number, boost: number): Promise<Float32Array> } {
    const info = this.renderer.info.render;
    return {
      phase: this.phase,
      world: this.world,
      fps: this.fps,
      triangles: info.triangles,
      calls: info.calls,
      controls: this.controls,
      settings: this.settings,
      start: () => this.startRace(),
      garage: () => this.toGarage(),
      setDemo: (on: boolean) => {
        this.demo = on;
      },
      renderEngine: (id: string, rpm: number, throttle: number, boost: number) => Sound.renderEngine(specOf(id), rpm, throttle, boost),
    };
  }
}

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _e = new THREE.Euler();
const _cp = new THREE.Vector3();
const _corr = { kind: 'track' as 'track' | 'pit' | 'merged', minLateral: 0, maxLateral: 0 };
