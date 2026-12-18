/**
 * The game: one course, one race at a time. Wires the simulation (physics, AI, race director — fixed 120 Hz steps)
 * to the drawing, the sound and the two ways of driving.
 *
 * Per frame: controls → [fixed steps: player input → AI → physics → race] → cars / effects / camera → sound → HUD → draw.
 */
import * as THREE from 'three';
import { PERF } from './perfProbe';
import { ARC } from '../physics/CarSim';
import { Post } from './Post';
import { Camera } from './Camera'; // [丙]
import { buzz } from './haptic'; // [丁] 触觉事件
import { MAX_PHYSICS_STEPS_PER_FRAME, PHYSICS_DT } from '../core/constants';
import { CAR_SPECS, specOf } from '../core/cars';
import { AI_ASSISTS, CONTROL_PRESETS, type ControlMode } from '../core/controls';
import { COURSES } from '../core/courses';
import { events } from '../core/events';
import { DRIVERS, DRIVER_BY_ID, TEAMS, TEAM_BY_ID } from '../core/teams';
import { TrackSpline } from '../core/track/TrackSpline';
import type { CarEntryConfig, CarState, DriverDef, SessionConfig, World } from '../core/types';
import { createEnvironment } from '../core/world';
import { AIDrivers } from '../ai/AIDrivers';
import { VehiclePhysics } from '../physics/VehiclePhysics';
import { StageDirector } from '../race/StageDirector';
import { buildPacenotes, type Pacenote } from '../race/Pacenotes';
import { MEDAL_NAME, medalFor, stageTargets, type StageTargets } from '../race/targets';
import { GhostCar, GhostRecorder, loadBest, saveBest, type StageBest } from './Ghost';
import { buildCarMesh, shadowTexture, type CarView } from './CarMesh';
import { CockpitRig } from './CockpitRig';
import { Controls } from './Controls';
import { Fx, SPRITE } from './Fx';
import { TailBoost } from './vis/fx/tailBoost';
import { Hud, formatTime } from './Hud';
import { Menu, type MenuCallbacks } from './Menu';
import { Sound } from './Sound';
// [乙] 真机录制器
import { Recorder } from './Recorder';
// [乙] end
import { buildTrackScene, type TrackScene } from './TrackScene';
import { buildRoadsideProps, type RoadsideProps } from './vis/props';
import { Look } from './vis/look'; // [光]
import { Weather } from './vis/look/weather'; // [气氛] 飘雪
import { visQuality } from './vis/quality'; // [光]
import { applyTunable, installTuning, loadSettings, saveSettings, type Settings, LOOK, ART_TUNE } from './settings';
import { applyArtTunable } from './vis/artTune';
import { pilotBot } from '../sim/bots';
import { seeAllLayers } from './vis/layers';
import { nextPaint, warmShaders, warmTextures, type GameBoot } from './boot/warm';
import { loadedTextures } from './vis/tex'; // [报告 9] 分步启动、着色器预编译

export type { GameBoot } from './boot/warm';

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
  // [乙] 真机录制器（地址带 #rec 时生效，可与 #demo 同用）
  private readonly rec = new Recorder();
  // [乙] end
  private readonly controls: Controls;
  private readonly hud: Hud;
  private readonly menu: Menu;
  private readonly fx = new Fx();
  /** [特效 8] 加速效果：尾灯爆亮、光雾、尾焰拖影、热浪（vis/fx/tailBoost.ts）。 */
  private readonly tail = new TailBoost(this.camera);
  private trackDef = COURSES[0];
  private spline!: TrackSpline;
  private trackScene!: TrackScene;
  /** 路边物品（场景物品包）。 */
  private props: RoadsideProps | null = null;
  private hemi!: THREE.HemisphereLight;
  private sunLight!: THREE.DirectionalLight;
  private look!: Look; // [光]
  private weather!: Weather; // [气氛] 飘雪
  private readonly sessionGroup = new THREE.Group();

  private phase: Phase = 'garage';
  private physics: VehiclePhysics | null = null;
  private ai: AIDrivers | null = null;
  private race: StageDirector | null = null;
  private world: World | null = null;
  private views: CarView[] = [];
  private shadows: THREE.Mesh[] = [];
  private aiIds: number[] = [];
  private offs: (() => void)[] = [];
  private garageCar: CarView | null = null;
  private garageShadow: THREE.Mesh | null = null;
  private garageAngle = 0.6;
  // Stage: the best run of this car here (its ghost and its splits), the medal times, the pacenotes.
  private ghost: GhostCar | null = null;
  private readonly ghostRec = new GhostRecorder();
  private stageBest: StageBest | null = null;
  private targets: StageTargets | null = null;
  private notes: Pacenote[] = [];
  private notesFor = '';
  /** What the stage ended with (results screen). */
  private stageEnd: { time: number; newBest: boolean; prev: number; splits: number[]; prevSplits: number[]; saved: boolean } | null = null;
  private cockpitRig: CockpitRig | null = null;
  private garageCockpit: CockpitRig | null = null;
  private visualShot: string | null = null;

  private last = performance.now();
  private acc = 0;
  private clock = 0;
  private resultsAt = -1;
  private raceStartClock = 0;
  private wantReset = false;
  private wallCooldown: number[] = [];
  // [丙] Camera: all of it lives in Camera.ts.
  private chase!: Camera;
  private post!: Post;
  private lead = 0;
  private slowFrames = 0;
  private fastFrames = 0;
  private autoScale = 1;
  // Drift score.
  private driftTotal = 0;
  private driftLive = 0;
  private driftGap = 0;
  private lastHandbrake = false;
  private bestBefore = 0;
  // Endless road: metres driven, where the car was last frame, passes passed, the last one announced.
  private endlessM = 0;
  private endlessLastS = 0;
  private passes = 0;
  private lastLandmark = -1;
  private landmarks: { name: string; elevM?: number; s: number }[] = [];
  private portrait = false;
  private fps = 60;
  /** Demo / playtest: a scripted thumb does the steering (add #demo to the address). */
  private demo = window.location.hash.includes('demo');
  private readonly demoState = { steer: 0 };

  /** [报告 9] 启动完成（赛道、车库车、着色器都好了）。分步启动时由 main.ts 等它；没传 boot 时构造完就是好的。 */
  readonly ready: Promise<void>;
  private booted = false;
  private startWanted = false;
  /** [报告 9] 预编译着色器期间不画帧（画了就会在主线程上同步编译，等于白做）。 */
  private holdFrames = false;

  constructor(canvas: HTMLCanvasElement, touch: HTMLElement, ui: HTMLElement, boot?: GameBoot) {
    this.host = canvas.parentElement as HTMLElement;
    this.settings = boot?.settings ?? loadSettings();
    seeAllLayers(this.camera); // [收尾] 主相机看所有层（车漆反射的立方体相机只看第 0 层）
    if (!CAR_SPECS.some((c) => c.id === this.settings.carId)) this.settings.carId = CAR_SPECS[0].id;

    // [丙] No multisampling on the canvas: the scene is drawn into Post's multisampled target, the canvas only
    // receives one full-screen quad. (Post falls back to its own edge smoothing where that is not supported.)
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
    this.post = new Post(this.renderer);
    this.chase = new Camera(this.camera, this.post, this.fx); // [丙]

    this.scene.add(this.sessionGroup, this.fx.group, this.tail.group);
    // [光] 灯、天空、雾、阴影、调色、画质档都交给 Look（src/game/vis/look）。
    const hemi = new THREE.HemisphereLight(0xbcd4ee, 0x6e5c44, 1.25);
    this.hemi = hemi;
    this.sunLight = new THREE.DirectionalLight(0xffd9a0, 6);
    this.scene.add(hemi, this.sunLight);
    this.look = new Look(this.renderer, this.scene, hemi, this.sunLight, this.post, this.settings.quality);
    this.weather = new Weather(this.scene); // [气氛] 飘雪
    this.look.shadowCache.dynamic.push(this.sessionGroup); // [性能 9] 车（玩家、幽灵、车库）是会动的投影物体

    this.controls = new Controls(touch);
    this.hud = new Hud(ui);
    // [报告 9] 分步启动时赛道在 bootSteps() 里分几帧建，车库界面先能点。
    if (!boot) this.loadTrack(this.settings.trackId);
    this.hud.setVisible(false);
    this.hud.onPause = () => this.togglePause();
    this.hud.onReset = () => {
      this.wantReset = true;
    };
    // The view button cycles cockpit → chase → far chase (Camera); the cockpit hides the 2D rev counter (Hud).
    this.hud.onCamera = () => this.cycleCamera();
    const menuCb: MenuCallbacks = {
      onCar: (id) => {
        if (this.booted) this.showGarageCar(id); // [报告 9] 启动完会按 settings.carId 摆车
      },
      onRev: () => this.sound.rev(specOf(this.settings.carId)),
      onStart: () => void this.startRace(),
      onChange: () => this.applySettings(),
      onResume: () => this.togglePause(),
      onRestart: () => void this.startRace(),
      onQuit: () => this.toGarage(),
      onEndEndless: () => this.finishEndless(),
      onTune: (id, v) => {
        applyTunable(id, v, this.tuningTargets);
        this.settings.tuning[id] = v;
        this.applySettings();
      },
      onUi: () => {
        this.sound.resume();
        this.sound.click();
      },
    };
    // [报告 9] 分步启动：车库界面已经由 main.ts 先建好，这里只接上回调。
    this.menu = boot ? boot.attachMenu(menuCb) : new Menu(ui, this.settings, menuCb);
    ART_TUNE.apply = applyArtTunable; // [收尾] 美术调参项
    installTuning(this.settings, this.tuningTargets, () => this.applySettings());
    this.controls.onPause = () => this.togglePause();
    this.controls.onReset = () => {
      this.wantReset = true;
    };
    this.controls.onCamera = () => this.cycleCamera();
    this.sound.onShift = (down) => {
      // A gear going in is felt: the view jolts, harder on a downshift.
      this.chase.onShift(down); // [丙]
      // [丁] 换挡的震动、闪光和仪表跳动由 Hud 从 car.engine.gear 的变化判断，这里不再重复
      if (!down && this.chase.accFeel > 0.25) this.exhaustPop(true); // [丙]
    };
    this.sound.onPop = (big) => this.exhaustPop(big);
    // A hard landing is felt in the hand (front axle only, so it buzzes once per landing).
    this.sound.onLand = (strength, rear) => {
      if (!rear && strength > 0.35) buzz('wall', Math.min(1, strength));
    };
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
    if (!boot) {
      this.booted = true;
      this.toGarage();
      requestAnimationFrame((t) => this.frame(t));
      this.ready = Promise.resolve();
    } else {
      this.ready = this.bootSteps(boot);
    }
  }

  /** [报告 9] 场景实际画进去的离屏图（预编译要对着它，见 warmShaders）。只读 Post 的字段，不改 Post。 */
  private postTarget(): THREE.WebGLRenderTarget | null {
    const p = this.post as unknown as { enabled?: boolean; target?: THREE.WebGLRenderTarget };
    return p.enabled !== false && p.target ? p.target : null;
  }

  /** [报告 9] 分步启动：每一步之间让出主线程（车库界面照常响应、进度条能画），最后预编译着色器再开始画。 */
  private async bootSteps(boot: GameBoot): Promise<void> {
    const steps = this.trackSteps(this.settings.trackId);
    for (let i = 0; i < steps.length; i++) {
      boot.progress?.('铺赛道', 0.1 + (0.6 * i) / steps.length);
      await nextPaint();
      steps[i]();
    }
    // 启动途中在车库里换了赛道：按新的建。
    const want = this.settings.trackId;
    if (want !== this.trackDef.id && COURSES.some((c) => c.id === want)) this.loadTrack(want);
    boot.progress?.('摆车', 0.75);
    await nextPaint();
    if (!this.startWanted) {
      this.phase = 'garage';
      this.showGarageCar(this.settings.carId);
      this.chase.cut(); // [丙]
    }
    // 已经点了「出发」：着色器留给 startRace 连车一起预编译，这里不重复。
    if (!this.startWanted) {
      boot.progress?.('准备画面', 0.85);
      await nextPaint();
      this.post.warm(); // [性能 9] 后期着色器也预编译
      await warmShaders(this.renderer, this.scene, this.camera, this.postTarget(), false);
      boot.progress?.('准备画面', 0.95);
      await warmTextures(this.renderer, loadedTextures());
    }
    this.booted = true;
    boot.progress?.('', 1);
    this.last = performance.now();
    requestAnimationFrame((t) => this.frame(t));
    if (this.startWanted) void this.startRace();
    else this.toGarage();
  }

  /** Build (or swap to) a course: its spline, its scenery and its map. */
  private loadTrack(id: string): void {
    for (const step of this.trackSteps(id)) step();
  }

  /** [报告 9] loadTrack 拆成几步（内容不变），分步启动时每步之间让一帧。 */
  private trackSteps(id: string): (() => void)[] {
    const def = COURSES.find((c) => c.id === id) ?? COURSES[0];
    if (this.trackScene && def === this.trackDef) return [];
    return [
      () => this.trackBegin(def),
      () => {
        this.trackScene = buildTrackScene(this.spline, def);
        this.scene.add(this.trackScene.group);
      },
      () => {
        this.props = buildRoadsideProps(this.spline, def, (x, z) => this.trackScene.heightAt(x, z));
        this.scene.add(this.props.group);
      },
      () => {
        // [光] 这条路的光、天空、雾、环境贴图（立刻换，不过渡）。
        this.look.setTrack(def, this.trackScene);
        this.hud.setCourse(this.trackScene.outline);
      },
    ];
  }

  private trackBegin(def: (typeof COURSES)[number]): void {
    if (this.trackScene) {
      this.scene.remove(this.trackScene.group);
      this.trackScene.dispose();
    }
    if (this.props) {
      this.scene.remove(this.props.group);
      this.props.dispose();
      this.props = null;
    }
    this.trackDef = def;
    this.settings.trackId = def.id;
    this.spline = new TrackSpline(def);
  }

  private readonly tuningTargets = {
    range: (share: number): void => {
      this.controls.range = share;
    },
    camera: (key: string, v: number): void => {
      this.chase.set(key, v); // [丙]
    },
  };

  private player(): CarState | null {
    return this.world ? this.world.cars[this.world.playerCarId] : null;
  }

  /* ───────────────────────── settings & layout ───────────────────────── */

  private applySettings(): void {
    this.sound.setVolume(this.settings.volume);
    this.sound.setMuted(this.settings.muted);
    this.sound.setRinger(this.settings.loud === false ? 'mix' : 'loud');
    this.setPixelRatio();
    this.look.setQualitySetting(this.settings.quality); // [光] 画面精细度 = 画质档上限
    this.hud.prefs(this.settings); // [丁] 震动、闪光、底盘仪表、拇指轨迹的开关
    // A feel slider takes effect at once, even mid-race.
    if (this.world && this.physics && (this.phase === 'race' || this.phase === 'paused' || this.phase === 'grid')) this.physics.setAssists(this.world.playerCarId, CONTROL_PRESETS.thumb);
    // A different course is built as soon as it is picked, so the garage shows it.
    if (this.booted && this.phase === 'garage' && this.trackScene && this.settings.trackId !== this.trackDef.id) {
      // [丁] 先让“载入中”画出来，下一帧再建赛道（B11）
      const want = this.settings.trackId;
      this.menu.busy(true);
      requestAnimationFrame(() =>
        setTimeout(() => {
          if (this.phase === 'garage' && this.settings.trackId === want && want !== this.trackDef.id) {
            this.loadTrack(want);
            this.showGarageCar(this.settings.carId);
            this.chase.cut(); // [丙]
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
    this.look.frameTime(dt); // [光] 按帧率自动降画质档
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

  private placeShadow(shadow: THREE.Mesh, view: CarView, groundY: number, normal?: THREE.Vector3): void {
    const p = view.root.position;
    // [光] 有真阴影时（mid / high）这块只当车底的接触阴影：放正下方、淡一些；low 关了阴影贴图，才往背阳方向偏。
    const real = visQuality() !== 'low';
    const sd = this.trackScene.sunDir;
    const off0 = real ? 0 : 0.55;
    // Thrown away from the low sun, lying on the ground: on a slope or crossfall it tilts with the road.
    shadow.position.set(p.x - sd.x * off0, groundY + 0.035, p.z - sd.z * off0);
    _e.setFromQuaternion(view.root.quaternion, 'YXZ');
    shadow.quaternion.setFromAxisAngle(_up, _e.y);
    if (normal) shadow.quaternion.premultiply(_tilt.setFromUnitVectors(_up, normal));
    // Off the ground (a jump, a crest): the shadow fades and spreads with the height, so the car reads as in the air.
    // The car's normal height over the ground is learnt as it drives (it falls at once and rises slowly).
    const mat = shadow.material as THREE.MeshBasicMaterial;
    const ud = shadow.userData as { rest?: number; base?: number };
    const off = p.y - groundY;
    if (ud.base === undefined) ud.base = mat.opacity;
    if (ud.rest === undefined || off < ud.rest) ud.rest = off;
    else ud.rest += (off - ud.rest) * 0.01;
    const lift = Math.max(0, off - ud.rest);
    // [修] 有真阴影时这块只是接触阴影：离地 0.9 米就完全没了（腾空时由阴影贴图投出真的影子），不再留一块放大的淡色方片。
    mat.opacity = real ? ud.base * 0.55 * (1 - smooth(0.02, 0.9, lift)) : ud.base * (1 - smooth(0.05, 2.2, lift) * 0.85);
    const k = 1 + Math.min(0.5, lift * 0.22);
    shadow.scale.set(k, k, k);
  }

  /** Cockpit → chase → far chase → cockpit. The last choice between cockpit and chase is kept for the next stage. */
  private cycleCamera(): void {
    if (this.chase.getViewMode() === 'cockpit') {
      this.chase.setViewMode('chase');
      this.chase.far = false;
    } else if (!this.chase.far) {
      this.chase.far = true;
    } else {
      this.chase.setViewMode('cockpit');
      this.chase.far = false;
    }
    const cockpit = this.chase.getViewMode() === 'cockpit';
    this.hud.setCockpitMode(cockpit);
    this.settings.view = cockpit ? 'cockpit' : 'chase';
    saveSettings(this.settings);
  }

  private clearGarageCar(): void {
    if (this.garageCockpit) {
      this.garageCockpit.group.parent?.remove(this.garageCockpit.group);
      this.garageCockpit.dispose();
      this.garageCockpit = null;
    }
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
    this.chase.cut(); // [丙]
  }

  /* ───────────────────────── race lifecycle ───────────────────────── */

  private teardown(): void {
    for (const off of this.offs) off();
    this.offs = [];
    // [乙] 中途退出也把已录的交出来
    this.rec.finish('quit');
    // [乙] end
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
    this.ghost?.dispose();
    this.ghost = null;
    if (this.cockpitRig) {
      this.cockpitRig.group.parent?.remove(this.cockpitRig.group);
      this.cockpitRig.dispose();
      this.cockpitRig = null;
    }
    this.race?.dispose();
    this.ai?.dispose();
    this.physics?.dispose();
    this.race = null;
    this.ai = null;
    this.physics = null;
    this.world = null;
    this.aiIds = [];
    this.fx.reset(0);
    this.tail.reset();
  }

  private async startRace(): Promise<void> {
    this.sound.resume();
    this.phase = 'loading';
    this.menu.showLoading(true);
    // [报告 9] 还在分步启动：记下，启动完直接开这一局。
    if (!this.booted) {
      this.startWanted = true;
      return;
    }
    this.hud.setVisible(false);
    this.controls.enabled = false;
    // Let the "loading" card paint before the build blocks the thread.
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));
    this.teardown();
    this.clearGarageCar();

    const s = this.settings;
    if (this.settings.trackId !== this.trackDef.id) this.loadTrack(this.settings.trackId);
    const playerDriver = DRIVERS.find((d) => TEAM_BY_ID[d.teamId].carId === s.carId) ?? DRIVERS[0];
    // A rally stage: the player alone against the clock, the medal times and their own best run (the ghost).
    const lineup = [playerDriver];
    const config: SessionConfig = {
      mode: s.mode === 'endless' ? 'endless' : 'quick-race',
      sessionType: 'race',
      circuitId: this.trackDef.id,
      laps: 1,
      playerDriverId: playerDriver.id,
      aiDifficulty: 0.62,
      aiCount: 0,
      weather: 'dry',
      timeOfDay: -1,
      assists: CONTROL_PRESETS.thumb,
      startingCompound: 'medium',
      gridOrder: 'qualifying',
      randomEvents: false,
      rules: 'street',
    };
    const entries: CarEntryConfig[] = lineup.map((d, i) => ({ carId: i, driverId: d.id, teamId: d.teamId, isPlayer: i === 0, compound: 'medium', gridPosition: i + 1 }));
    const physics = new VehiclePhysics();
    const ai = new AIDrivers();
    const race = new StageDirector();
    const endless = s.mode === 'endless';
    // The endless road has no ghost, no medals and no best run to race: just the distance.
    this.stageBest = endless ? null : loadBest(this.trackDef.id, s.carId, s.feel);
    this.targets = endless ? null : stageTargets(this.trackDef, s.carId, s.feel);
    if (this.notesFor !== this.trackDef.id) {
      this.notes = buildPacenotes(this.spline);
      this.notesFor = this.trackDef.id;
    }
    this.stageEnd = null;
    this.ghostRec.reset();
    race.setReference(0, this.stageBest);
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
      if (c.isPlayer) {
        const rig = new CockpitRig(spec);
        view.root.add(rig.group);
        rig.setVisible(this.chase.getViewMode() === 'cockpit');
        view.setInteriorView?.(this.chase.getViewMode() === 'cockpit');
        this.cockpitRig = rig;
      }
      const sh = this.makeShadow(spec.length, spec.width);
      this.sessionGroup.add(sh);
      this.shadows.push(sh);
      physics.placeOnGridSlot(c.id, c.gridPosition - 1);
      physics.holdCar(c.id, true);
    }
    {
      // The ghost: the same car, see-through, on the line of the best run.
      const spec = specOf(s.carId);
      const ghostView = buildCarMesh(spec, 0xffffff, 0xffffff, 0xffffff);
      ghostView.setInteriorView?.(true); // the ghost needs no crew or cabin
      this.ghost = new GhostCar(ghostView.root);
      this.ghost.setRun(endless ? null : this.stageBest?.frames ?? null);
      this.sessionGroup.add(this.ghost.root);
    }
    this.wallCooldown = cars.map(() => 0);
    this.fx.reset(cars.length);
    this.tail.reset();
    this.driftTotal = 0;
    this.driftLive = 0;
    this.resultsAt = -1;
    this.raceStartClock = this.clock;
    this.acc = 0;
    this.bestBefore = this.stageBest?.time ?? this.settings.best[`${this.trackDef.id}:${s.carId}`] ?? 0;
    this.endlessM = 0;
    this.endlessLastS = cars[0].track.s;
    this.passes = 0;
    this.lastLandmark = -1;
    this.landmarks = this.spline.landmarksWithS();
    const bestKm = this.settings.endlessBestKm?.[`${this.trackDef.id}:${s.carId}`] ?? 0;
    this.hud.begin(this.bestBefore, cars.length <= 1, { targets: this.targets, notes: this.notes, track: this.spline, ...(endless ? { endless: { bestKm } } : {}) });
    this.applyView();
    // [报告 9] 新车、座舱、影子车的着色器先在后台编译好（装车卡片还在），开局第一帧不再卡。
    this.holdFrames = true;
    this.post.warm(); // [性能 9]
    await warmShaders(this.renderer, this.scene, this.camera, this.postTarget(), true);
    this.holdFrames = false;
    this.subscribe(world);

    this.controls.enabled = true;
    this.hud.setVisible(true);
    this.hud.layout();
    this.menu.showLoading(false);
    this.sound.setPacenotes(this.notes, this.spline); // [报告 8] 领航员
    this.sound.startRace(world);
    this.chase.cut(true); // [丙]
    // [乙] 开始录制
    this.rec.start(world, this.settings);
    // [乙] end
    this.phase = 'grid';
    race.startProcedure();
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
        if (this.settings.mode === 'endless') {
          this.hud.say(`绕完第 ${lap} 圈环线 · 累计 ${(this.endlessM / 1000).toFixed(1)} km`, 3.5);
          this.sound.chime();
          return;
        }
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
      // A boost strip fires: the flames and rush a frame or two before Fx would notice by itself.
      events.on('car:boost-zone', ({ carId, charge }) => {
        const car = world.cars[carId];
        if (car) this.fx.boostBurst(car, charge);
      }),
      events.on('race:split', ({ carId, index, time, delta }) => {
        if (carId !== me || this.settings.mode === 'endless') return;
        this.hud.split(index, world.race.splitCount, time, delta);
        if (Number.isFinite(delta) && delta < 0) this.sound.chime();
      }),
      events.on('race:finish', ({ carId, position }) => {
        if (carId !== me) return;
        this.finishStage();
        const solo = world.race.entries.length <= 1;
        const e = world.race.entryByCar[me];
        const medal = this.targets ? medalFor(e.finishTime, this.targets) : null;
        this.hud.shout(solo ? (medal ? MEDAL_NAME[medal] : '完赛') : position === 1 ? '冠军!' : `P${position}`, true, true);
        this.sound.finish(); // [报告 8] 过终点：有素材用素材，没有还是原来的提示音
        this.resultsAt = this.clock + 2.4;
        this.controls.enabled = false;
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
          this.chase.cut(); // [丙]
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
      this.menu.showPause(this.settings.mode === 'endless');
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
    // [乙] 比赛结束：打包录制并放出导出按钮
    this.rec.finish('finish');
    // [乙] end
    const race = world.race;
    const me = race.entryByCar[world.playerCarId];
    // [丁] 漂移总分记最高
    this.driftTotal += this.driftLive;
    this.driftLive = 0;
    const dkey = `${this.trackDef.id}:${this.settings.carId}`;
    const driftBest = this.settings.driftBest?.[dkey] ?? 0;
    if (this.driftTotal > driftBest) {
      this.settings.driftBest = { ...(this.settings.driftBest ?? {}), [dkey]: Math.round(this.driftTotal) };
      saveSettings(this.settings);
    }
    this.hud.setVisible(false);
    const end = this.stageEnd;
    const time = end?.time ?? me.finishTime;
    const targets = this.targets ?? stageTargets(this.trackDef, this.settings.carId, this.settings.feel);
    this.menu.showStage({
      time,
      medal: medalFor(time, targets),
      targets,
      prev: end?.prev ?? 0,
      newBest: end?.newBest ?? false,
      splits: end?.splits ?? me.lastSplits.slice(),
      prevSplits: end?.prevSplits ?? [],
      drift: this.driftTotal,
      driftBest,
      saved: end?.saved ?? true,
    });
  }

  /** The player crossed the finish: keep the run if it is the best of this car on this stage (time, splits, ghost). */
  /** 无限公路：玩家在暂停菜单里结束这一程，结算里程、时间、经过的垭口和漂移分，记最远。 */
  private finishEndless(): void {
    const world = this.world;
    if (!world) return;
    this.phase = 'results';
    this.rec.finish('finish');
    this.controls.enabled = false;
    this.sound.setPaused(true);
    this.driftTotal += this.driftLive;
    this.driftLive = 0;
    const km = this.endlessM / 1000;
    const key = `${this.trackDef.id}:${this.settings.carId}`;
    const bestBefore = this.settings.endlessBestKm?.[key] ?? 0;
    if (km > bestBefore) this.settings.endlessBestKm = { ...(this.settings.endlessBestKm ?? {}), [key]: Number(km.toFixed(3)) };
    const driftBest = this.settings.endlessBestDrift?.[key] ?? 0;
    if (this.driftTotal > driftBest) this.settings.endlessBestDrift = { ...(this.settings.endlessBestDrift ?? {}), [key]: Math.round(this.driftTotal) };
    saveSettings(this.settings);
    const seconds = Math.max(0.1, world.race.time);
    const laps = world.race.entryByCar[world.playerCarId]?.lapsCompleted ?? 0;
    this.hud.setVisible(false);
    this.menu.showEndless({ km, bestBefore, seconds, avgKmh: (this.endlessM / seconds) * 3.6, laps, passes: this.passes, drift: this.driftTotal, driftBest });
  }

  private finishStage(): void {
    const race = this.race;
    const world = this.world;
    if (!race || !world) return;
    const run = race.lastRun(world.playerCarId);
    if (!run) return;
    const prev = this.stageBest;
    const newBest = !prev || run.time < prev.time;
    let saved = true;
    if (newBest) {
      const best: StageBest = { ...run, frames: this.ghostRec.take(), at: Date.now() };
      saved = saveBest(this.trackDef.id, this.settings.carId, best, this.settings.feel);
      this.stageBest = best;
    }
    this.stageEnd = { time: run.time, newBest: newBest && !!prev, prev: prev?.time ?? 0, splits: run.splits, prevSplits: prev?.splits ?? [], saved };
  }

  /** The view the setting asks for (cockpit or chase) on the camera, and the HUD to match. */
  private applyView(): void {
    this.chase.setViewMode(this.settings.view === 'cockpit' ? 'cockpit' : 'chase');
    this.chase.far = false;
    this.hud.setCockpitMode(this.settings.view === 'cockpit');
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
    const tp = PERF.on ? PERF.now() : 0;
    physics.step(world, dt);
    if (PERF.on) PERF.physics += PERF.now() - tp;
    race.update(world, dt);
    {
      const e = world.race.entryByCar[world.playerCarId];
      if (e && e.status === 'racing' && e.currentLapTime > 0) this.ghostRec.sample(world.cars[world.playerCarId], e.currentLapTime);
    }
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
    if (this.holdFrames) {
      this.last = now; // [报告 9] 预编译着色器时不画（见 warmShaders）
      return;
    }
    const dt = clamp((now - this.last) / 1000, 0, 0.1);
    this.last = now;
    this.clock += dt;
    if (dt > 0) this.fps += (1 / dt - this.fps) * 0.05;
    if (this.phase === 'race') this.watchFrameRate(dt);
    const perf = PERF.on;
    const t0 = perf ? PERF.now() : 0;
    const phys0 = PERF.physics;
    let tSim = 0;
    this.controls.update(dt);

    const world = this.world;
    // [丁] 成绩页出现后模拟停下（A6）
    const simulating = world && (this.phase === 'grid' || this.phase === 'race');
    if (simulating) {
      // The whole simulation runs a little fast (LOOK.timeScale): same physics, more happening per second.
      this.acc += dt * LOOK.timeScale; // [丙] no slow motion any more: the camera does the perfect-drift beat
      let n = 0;
      while (this.acc >= PHYSICS_DT && n < MAX_PHYSICS_STEPS_PER_FRAME) {
        this.step(PHYSICS_DT);
        this.acc -= PHYSICS_DT;
        n++;
      }
      if (n === MAX_PHYSICS_STEPS_PER_FRAME) this.acc = 0;
      world.realTime += dt;
      if (perf) {
        tSim = PERF.now() - t0;
        PERF.logic += tSim - (PERF.physics - phys0);
      }
      // [乙] 录制这一帧
      this.rec.frame(world, this.controls.view, dt);
      // [乙] end
    }
    if (world && this.resultsAt > 0 && this.clock >= this.resultsAt && this.phase === 'race') {
      this.resultsAt = -1;
      this.showResults();
    }

    if (world) {
      const me = world.cars[world.playerCarId];
      if (simulating && this.phase === 'race' && this.settings.mode === 'endless') {
        // Distance along the road (a reset that jumps back or forth more than 180 m is not counted).
        const ds = this.spline.deltaS(this.endlessLastS, me.track.s);
        if (ds > 0 && ds < 180) this.endlessM += ds;
        this.endlessLastS = me.track.s;
        this.hud.setEndlessKm(this.endlessM / 1000);
        // A pass or a village coming up: its name and height, once.
        for (let i = 0; i < this.landmarks.length; i++) {
          const lm = this.landmarks[i];
          if (i !== this.lastLandmark && Math.abs(this.spline.deltaS(lm.s, me.track.s)) < 25) {
            this.lastLandmark = i;
            this.passes++;
            this.hud.say(`▲ ${lm.name}${lm.elevM ? ` · 海拔 ${lm.elevM} 米` : ''}`, 3.5);
            this.sound.chime();
            break;
          }
        }
      }
      // A long road streams its scenery around the car.
      this.trackScene.update?.(me.position, me.track.s, this.scene, this.renderer, this.hemi, this.sunLight);
      this.props?.update?.(dt, this.camera.position);
      const lead = simulating && this.phase !== 'grid' ? Math.min(this.acc, PHYSICS_DT) : 0;
      this.lead = lead;
      for (let i = 0; i < world.cars.length; i++) {
        const c = world.cars[i];
        this.views[i].update(c, dt, c.chassis.held ? 0 : lead);
        this.placeShadow(this.shadows[i], this.views[i], this.spline.groundAt(c.track.s, c.track.lateral, _gn), _gn);
      }
      if (this.ghost && this.ghost.hasRun) {
        const e = world.race.entryByCar[world.playerCarId];
        const running = world.race.phase === 'green' || world.race.phase === 'racing' || world.race.phase === 'finished';
        if (e && running && e.status === 'racing') {
          // Fade out when it is right on top of the player car, so it never blocks the view of your own car.
          this.ghost.place(e.currentLapTime + lead, 1);
          const d = this.ghost.root.position.distanceTo(me.position);
          this.ghost.place(e.currentLapTime + lead, smooth(2.5, 7, d));
        } else if (world.race.phase === 'formation' || world.race.phase === 'lights') this.ghost.place(0, 0.6);
        else this.ghost.place(-1);
      }
      if (simulating) {
        this.updateDrift(me, dt);
        // The push out of a slide (boost strip / perfect landing). [特效 8] 不再从排气喷火：尾灯效果（tailBoost）
        // 自己读 Fx 的加速程度；镜头冲击（Camera.onBoost）、震动（Hud）和声音照旧。
        const push = me.engine.exitBoost ?? 0;
        const feel = this.chase.speedFeel(me, push, this.driftLive > 0); // [丙]
        this.fx.update(world, this.spline, this.camera, me, dt * (simulating ? LOOK.timeScale : 1), this.phase === 'race' ? feel : 0);
      }
      const inCockpit = this.chase.getViewMode() === 'cockpit' && this.phase === 'race';
      const playerView = this.views[world.playerCarId];
      playerView?.setInteriorView?.(inCockpit);
      if (this.cockpitRig) {
        this.cockpitRig.setVisible(inCockpit);
        if (inCockpit) this.cockpitRig.update(me, dt);
      }

      // [丙] cameras
      if (this.phase === 'results' || (this.resultsAt > 0 && this.phase === 'race')) this.chase.orbit(me.position, dt, 7.5, 2.2, 0.35);
      else if (this.phase === 'grid') this.chase.grid(me, dt);
      else if (this.phase !== 'paused') {
        if (inCockpit && this.cockpitRig) this.chase.cockpit(me, dt, this.lead, this.portrait, this.cockpitRig.eyeLocal);
        else this.chase.chase(me, dt, this.lead, this.spline, world.time);
      }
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
      this.trackScene.update?.(this.garageCar.root.position, 0, this.scene, this.renderer, this.hemi, this.sunLight);
      this.menu.setSoundState(this.sound.state, this.settings.muted || this.settings.volume < 0.02);
      if (!this.visualShot) {
        this.garageAngle += dt * 0.28;
        this.chase.garage(this.garageCar.root.position, this.portrait, this.garageAngle); // [丙]
      }
      this.updateSunTarget(this.garageCar.root.position);
    }
    if (world) {
      this.updateSunTarget(world.cars[world.playerCarId].position);
    }

    if (!this.visualShot) this.frameShift();
    this.camera.getWorldDirection(_v1);
    _v2.crossVectors(_v1, this.camera.up).normalize();
    this.sound.update(simulating ? world : null, this.camera.position, _v2, dt);
    if (this.phase !== 'race') {
      this.post.blur = 0; // [丙]
      this.post.flash = 0;
      this.post.aberr = 0;
    }
    this.look.update(dt, this.camera, this.sunFocus); // [光]
    this.weather.update(this.phase === 'paused' ? 0 : dt, this.camera); // [气氛] 飘雪
    this.post.sunGlow = this.computeSunBloom();
    this.updateTail(dt);
    const t2 = perf ? PERF.now() : 0;
    this.cockpitRig?.renderMirrors(this.renderer, this.scene);
    this.post.render(this.scene, this.camera);
    if (perf) {
      const t3 = PERF.now();
      PERF.render += t3 - t2;
      PERF.scene += t2 - t0 - tSim;
      PERF.frames++;
    }
  }

  /** [特效 8] 尾灯加速效果：读 Fx 的加速程度和扬尘，写尾灯亮度、光雾、拖尾、粒子染红、后期热浪和车内红光。 */
  private updateTail(dt: number): void {
    const world = this.world;
    const me = world?.cars[world.playerCarId];
    const live = !!world && !!me && (this.phase === 'race' || this.phase === 'paused') && world.race.phase !== 'formation' && world.race.phase !== 'lights' && world.race.phase !== 'idle';
    if (world && me) {
      this.camera.updateMatrixWorld();
      this.tail.update({
        dt: this.phase === 'paused' ? 0 : dt,
        car: me,
        view: this.views[world.playerCarId],
        boost: this.fx.boostLevel,
        since: this.fx.sinceBoost,
        dust: this.fx.dustNear,
        cockpit: this.chase.getViewMode() === 'cockpit',
        live,
        camera: this.camera,
        scene: this.scene,
      });
    } else this.tail.update({ dt, car: null as unknown as CarState, view: undefined, boost: 0, since: 99, dust: 0, cockpit: false, live: false, camera: this.camera, scene: this.scene });
    const o = this.tail.out;
    this.fx.setTailLight(o.lampA, o.lampB, o.back, o.light);
    this.post.heat.copy(o.heat);
    this.post.edgeTint.copy(o.edge);
  }

  /** [光] 逆光程度（Look.update 里已经算好太阳在屏幕上的位置）。 */
  private computeSunBloom(): number {
    if (!this.trackScene) return 0;
    return this.look.sunGlow;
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

  /** [光] 阴影框和高度雾跟着这个点走（Look.update 里放阴影框，按镜头朝向往前挪）。 */
  private readonly sunFocus = new THREE.Vector3();
  private updateSunTarget(focus: THREE.Vector3): void {
    this.sunFocus.copy(focus);
  }

  private applyVisualShot(name: string): void {
    this.visualShot = name;
    this.menu.hide();
    this.hud.setVisible(false);
    this.camera.clearViewOffset();
    this.shiftX = 0;
    this.shiftY = 0;

    const wantTrack = name.startsWith('snow_') ? 'alpine-snow' : 'rally-test';
    if (this.trackDef.id !== wantTrack) {
      this.loadTrack(wantTrack);
      this.showGarageCar('jifeng');
    } else if (!this.garageCar || this.settings.carId !== 'jifeng') {
      this.settings.carId = 'jifeng';
      this.showGarageCar('jifeng');
    }
    const carView = this.garageCar;
    if (!carView) return;

    const slot = this.spline.gridSlot(0);
    const carPos = slot.position.clone();
    const carQuat = slot.quaternion.clone();
    const spec = specOf('jifeng');

    const isCockpitShot = name.startsWith('cockpit_') || name.startsWith('snow_cockpit_') || name === 'snow_village';
    if (isCockpitShot && !this.garageCockpit) {
      this.garageCockpit = new CockpitRig(spec);
      carView.root.add(this.garageCockpit.group);
    }
    if (this.garageCockpit) this.garageCockpit.setVisible(isCockpitShot);
    carView.setInteriorView?.(isCockpitShot);

    const poseCar = (
      yOffset: number,
      pitchDeg: number,
      droopOffset: number,
      steerRad = 0,
      rpm = 5600,
      gear = 4,
      speedMs = 31,
    ): void => {
      carPos.y = slot.position.y + yOffset;
      carView.root.position.copy(carPos);
      const qPitch = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), (pitchDeg * Math.PI) / 180);
      carView.root.quaternion.copy(carQuat).multiply(qPitch);
      const wheelSpecPts = [
        [spec.frontTrackHalf, spec.wheelRadius + droopOffset, spec.wheelbase / 2],
        [-spec.frontTrackHalf, spec.wheelRadius + droopOffset, spec.wheelbase / 2],
        [spec.rearTrackHalf, spec.wheelRadius + droopOffset, -spec.wheelbase / 2],
        [-spec.rearTrackHalf, spec.wheelRadius + droopOffset, -spec.wheelbase / 2],
      ];
      const invZeroVel = new THREE.Vector3();
      const mockState = {
        position: carPos.clone(),
        quaternion: carView.root.quaternion.clone(),
        velocity: new THREE.Vector3(0, 0, speedMs).applyQuaternion(carView.root.quaternion),
        angularVelocity: invZeroVel,
        speedAbs: speedMs,
        localAccel: new THREE.Vector3(steerRad * 18, 0, 4.5),
        wheels: wheelSpecPts.map(([lx, ly, lz], idx) => {
          const wp = new THREE.Vector3(lx, ly, lz).applyQuaternion(carView.root.quaternion).add(carPos);
          return {
            worldPos: wp,
            steerAngle: idx < 2 ? steerRad : 0,
            spinAngle: 0,
            suspensionTravel: -droopOffset,
            contact: true,
          };
        }),
        engine: {
          brake: name === 'rear34' || name === 'chase_high' ? 0.5 : 0,
          autoBrake: false,
          handbrake: false,
          rpm,
          maxRpm: spec.engine.limiter,
          gear,
          exitBoost: 0,
        },
        aero: { slipstream: 0 },
        chassis: { airborne: false, airTime: 0, pitch: 0, roll: 0 },
      } as unknown as CarState;
      carView.update(mockState, 0.016, 0);
      if (isCockpitShot && this.garageCockpit) {
        // Run twice so steerSmooth snaps to target visual wheel angle cleanly
        this.garageCockpit.update(mockState, 0.5);
        this.garageCockpit.update(mockState, 0.5);
        this.chase.cut(true);
        this.chase.cockpit(mockState, 0.016, 0, this.portrait, this.garageCockpit.eyeLocal);
      }
      if (this.garageShadow) {
        this.garageShadow.visible = yOffset < 0.3 && !isCockpitShot && this.trackDef.flat === true;
        this.placeShadow(this.garageShadow, carView, slot.position.y);
      }
      this.updateSunTarget(carPos);
    };

    const setCam = (localCam: THREE.Vector3, localLook: THREE.Vector3, fov: number): void => {
      const worldCam = localCam.clone().applyQuaternion(carView.root.quaternion).add(carView.root.position);
      const worldLook = localLook.clone().applyQuaternion(carView.root.quaternion).add(carView.root.position);
      this.camera.fov = fov;
      this.camera.near = 0.05;
      this.camera.far = 4200;
      this.camera.updateProjectionMatrix();
      this.camera.position.copy(worldCam);
      this.camera.up.set(0, 1, 0);
      this.camera.lookAt(worldLook);
    };

    if (name === 'front' || name === 'snow_front') {
      poseCar(0, 0, 0, 0.06);
      setCam(new THREE.Vector3(0.45, 0.72, 5.2), new THREE.Vector3(0, 0.58, 0.2), this.portrait ? 54 : 38);
    } else if (name === 'rear34' || name === 'snow_rear34') {
      poseCar(0, 0, 0, -0.14);
      setCam(new THREE.Vector3(-2.35, 1.18, -4.15), new THREE.Vector3(0.08, 0.64, 0.3), this.portrait ? 60 : 44);
    } else if (name === 'chase_high' || name === 'chase_behind') {
      // Curve section with red-white rally tape & pine shadows sweeping across the dirt road
      const smC = this.spline.sample(165);
      carPos.copy(smC.position);
      const qC = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), smC.tangent.clone().normalize());
      carQuat.copy(qC);
      slot.position.copy(carPos);
      slot.quaternion.copy(carQuat);
      poseCar(0, 0, 0, 0.2);
      setCam(new THREE.Vector3(-1.35, 2.75, -5.05), new THREE.Vector3(0.1, 0.72, 2.6), this.portrait ? 68 : 48);
    } else if (name === 'jump_air') {
      poseCar(1.45, -14, -0.21, 0.12);
      setCam(new THREE.Vector3(1.45, -0.35, 4.75), new THREE.Vector3(-0.05, 0.42, 0.1), this.portrait ? 62 : 42);
    } else if (name === 'garage_grid') {
      poseCar(0, 0, 0, 0.22);
      setCam(new THREE.Vector3(2.85, 1.35, 4.15), new THREE.Vector3(0, 0.58, 0), this.portrait ? 60 : 42);
    } else if (name === 'cockpit_straight' || name === 'snow_cockpit_straight') {
      poseCar(0, 0, 0, 0.0, spec.engine.limiter * 0.82, 4, 34);
    } else if (name === 'cockpit_left' || name === 'snow_cockpit_left') {
      poseCar(0, 0, 0, 0.36, spec.engine.limiter * 0.9, 3, 27);
    } else if (name === 'cockpit_right') {
      poseCar(0, 0, 0, -0.36, spec.engine.limiter * 0.95, 3, 29);
    } else if (name === 'cockpit_crest') {
      poseCar(0.15, -7, -0.14, -0.12, spec.engine.limiter * 0.88, 4, 38);
    } else if (name === 'snow_village') {
      const smV = this.spline.sample(34);
      carPos.copy(smV.position);
      const qV = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), smV.tangent.clone().normalize());
      carQuat.copy(qV);
      slot.position.copy(carPos);
      slot.quaternion.copy(carQuat);
      poseCar(0, 0, 0, -0.04, spec.engine.limiter * 0.85, 5, 36);
    }
    this.look.update(0, this.camera, this.sunFocus); // [光]
    this.weather.update(0, this.camera); // [气氛] 飘雪
    this.post.sunGlow = this.computeSunBloom();
    // [性能 9] 固定机位：先画一遍主画面（这一帧的阴影图按这个机位画好），镜子再用它，最后带着镜子再画一遍。
    // 原来镜子用的是上一个机位那一帧的阴影图（车库里只在摆拍这一下画镜子），截图对比时结果依赖前一张的机位。
    if (this.garageCockpit?.group.visible) this.post.render(this.scene, this.camera);
    this.garageCockpit?.renderMirrors(this.renderer, this.scene);
    this.post.render(this.scene, this.camera);
  }

  /** For automated playtests only. */
  get debug(): {
    phase: Phase;
    world: World | null;
    fps: number;
    post: Post['status'] & { samples: number };
    cam: Camera['debug'];
    triangles: number;
    calls: number;
    controls: Controls;
    settings: Settings;
    start(): Promise<void>;
    garage(): void;
    setDemo(on: boolean): void;
    visualTest(mode: string): string[];
    setVisualShot(name: string): void;
    renderEngine(id: string, rpm: number, throttle: number, boost: number): Promise<Float32Array>;
    tail: TailBoost['stats'];
    forceBoost(charge?: number): void;
    emit(name: string, payload: unknown): void;
  } {
    const info = this.renderer.info.render;
    return {
      phase: this.phase,
      world: this.world,
      fps: this.fps,
      post: { ...this.post.status, samples: this.post.samples }, // [丙]
      cam: this.chase.debug, // [丙]
      triangles: this.post.sceneTriangles || info.triangles,
      calls: this.post.sceneCalls || info.calls,
      controls: this.controls,
      settings: this.settings,
      start: () => this.startRace(),
      garage: () => this.toGarage(),
      setDemo: (on: boolean) => {
        this.demo = on;
      },
      visualTest: (mode: string) => {
        if (mode === 'round1') return ['front', 'rear34', 'chase_high', 'jump_air', 'garage_grid'];
        if (mode === 'round2') return ['cockpit_straight', 'cockpit_left', 'cockpit_right', 'cockpit_crest', 'chase_behind'];
        if (mode === 'round3') return ['front', 'rear34', 'chase_high', 'jump_air', 'cockpit_straight', 'cockpit_left'];
        if (mode === 'round4') return ['snow_front', 'snow_rear34', 'snow_cockpit_straight', 'snow_cockpit_left', 'snow_village'];
        return ['front', 'rear34', 'chase_high', 'jump_air', 'cockpit_straight', 'snow_rear34', 'snow_cockpit_straight', 'snow_village'];
      },
      setVisualShot: (name: string) => {
        this.applyVisualShot(name);
      },
      renderEngine: (id: string, rpm: number, throttle: number, boost: number) => Sound.renderEngine(specOf(id), rpm, throttle, boost),
      tail: this.tail.stats,
      // [特效 8] 测试 / 截图：玩家车立刻放一次能（和开进加速带一样：物理推力、事件、震动、镜头冲击、尾灯）。
      forceBoost: (charge = 3) => {
        const w = this.world;
        const pc = w && (this.physics as unknown as { cars?: { state: CarState; boostTimer: number; boostLevel: number }[] } | null)?.cars?.find((c) => c.state.id === w.playerCarId);
        if (!w || !pc) return;
        pc.boostLevel = Math.max(pc.boostLevel, 0.9 * (1 + 0.35 * Math.max(0, charge - 1)));
        pc.boostTimer = Math.max(pc.boostTimer, 0.9 + 0.45 * charge);
        events.emit('car:boost-zone', { carId: w.playerCarId, charge });
      },
      // [特效 8] 测试：发一个游戏事件（比如 car:landing），确认界面不再弹字。
      emit: (name: string, payload: unknown) => (events.emit as (n: string, p: unknown) => void)(name, payload),
    };
  }
}

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _e = new THREE.Euler();
const _up = new THREE.Vector3(0, 1, 0);
const _gn = new THREE.Vector3(0, 1, 0);
const _tilt = new THREE.Quaternion();
