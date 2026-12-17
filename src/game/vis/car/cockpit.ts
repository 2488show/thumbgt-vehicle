/**
 * 驾驶舱内饰（③ 车包）：仪表台、仪表罩、换挡灯条、挡位屏、两侧小圆表、开关面板、三辐方向盘、换挡杆和手刹、
 * 防滚架（白 / 灰管 + 青绿白条纹软包）、宽后视镜、侧视镜镜面、门板。
 *
 * 只造几何和材质；手臂、手套、IK 归 ② 人体包，在 CockpitRig.ts 里。
 * 后视镜和侧视镜的实时画面在 CockpitMirrors 里：低分辨率渲染到纹理，隔帧轮流更新；画质 low 时关掉，换成静态贴图。
 *
 * 坐标：车身坐标，+x = 左，+y = 上，+z = 前（驾驶员坐左边，x = F.driverX）。
 */
import * as THREE from 'three';
import type { CarSpec } from '../../../core/cars';
import { Batch, eul, mat, SIDE_MIRROR_LENS, tube, type BodyFrame, type RGB } from '../../CarMesh';
import { lin } from '../../toon';
import { onQualityChange, visQuality, type VisQuality } from '../quality';
import { boxProjectUv, carAniso, getCarbonTex } from './textures';
import { loadTex, onTexReady } from '../tex';

const V = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z);
const clamp = (x: number, a: number, b: number): number => Math.min(b, Math.max(a, x));

/** 方向盘轮圈半径（手的握点按这个放）。 */
export const WHEEL_R = 0.152;

/* ───────────────────────── 车内机位：眼点和方向盘（⑤ 机位包） ───────────────────────── */

/**
 * 车内构图的几个角度（对着参考帧 v006.5 / v033 / v036 / v042 量的）：
 * - `cowl`：从眼睛看风挡下沿（仪表台上沿 / 机盖后沿）在水平线下多少度。越大眼睛越高、看到的路面越多。
 * - `top`：竖屏眼点看风挡上沿（A 柱顶 / 车顶前沿）在水平线上多少度。竖屏是主场景、视场竖向很高，
 *   上沿要贴着画面顶（车顶内衬只露一条），所以取得大，眼睛贴近风挡上沿。
 * - `topWide`：横屏眼点的同一个角度。参考视频（横屏）里车顶内衬和后视镜在画面上沿，风挡上沿在水平线上约 20°，
 *   所以横屏眼点沿着同一条「风挡下沿视线」往后、往上退一点。
 * - `wheelDist`：眼睛到方向盘中心的前后距离（米）。参考里方向盘只占画面宽的四分之一，比我们原来远。
 * - `wheelDrop`：方向盘中心比眼睛低多少（米）：方向盘上沿在画面里正好压着仪表台上沿，不挡路面。
 */
export const SEAT = { cowl: 19, top: 42, topWide: 20, wheelDist: 0.55, wheelDrop: 0.3, eyeIn: 0.03 };

/** 车内机位的眼点：本身是竖屏眼点，`wide` 是横屏眼点（Camera.cockpit 横屏时用它）。 */
export class CockpitEye extends THREE.Vector3 {
  readonly wide = new THREE.Vector3();
}

/** 眼点：两条视线（风挡下沿在水平线下 `cowl` 度、上沿在水平线上 `top` 度）的交点，再按车顶、座椅限位。 */
function eyeFor(F: BodyFrame, cowlDeg: number, topDeg: number, out: THREE.Vector3): THREE.Vector3 {
  const tc = Math.tan((cowlDeg * Math.PI) / 180);
  const tt = Math.tan((topDeg * Math.PI) / 180);
  const cz = F.cowlZ;
  const cy = F.hoodTop;
  const tz = F.aTop.z;
  const ty = F.aTop.y;
  // y = cy + tc·(cz − z) = ty − tt·(tz − z)
  let z = (cy + tc * cz - ty + tt * tz) / (tt + tc);
  // 前后限位：不比车身给的眼点靠前 5 cm 以上，也不退到车顶后沿附近。
  z = clamp(z, Math.max(F.roofRZ + 0.35, F.eye.z - 0.45), F.eye.z + 0.05);
  // 头顶至少留 18 cm（头盔），眼睛至少比仪表台高 14 cm。
  const y = clamp(cy + tc * (cz - z), F.hoodTop + 0.14, F.roofTop - 0.18);
  return out.set(F.driverX - SEAT.eyeIn, y, z);
}

/**
 * 车内机位的眼点和方向盘中心（车身坐标），全部从 BodyFrame 推出来：
 * 风挡下沿 = (cowlZ, hoodTop)，风挡上沿 = aTop（A 柱内侧顶点）。方向盘放在竖屏眼点前 `wheelDist`、下 `wheelDrop`，
 * 但不能顶进仪表台。车身换了（A 车身包）这里自动跟着变。
 */
export function cockpitSeat(F: BodyFrame): { eye: CockpitEye; wheel: THREE.Vector3 } {
  const eye = new CockpitEye();
  eyeFor(F, SEAT.cowl, SEAT.top, eye);
  eyeFor(F, SEAT.cowl, SEAT.topWide, eye.wide);
  // 方向盘：前后不顶进仪表台（仪表台立面在 cowlZ − 0.27 附近，留出转向柱）。
  const wz = Math.min(eye.z + SEAT.wheelDist, F.cowlZ - 0.35);
  const wheel = new THREE.Vector3(F.wheel.x, eye.y - SEAT.wheelDrop, wz);
  return { eye, wheel };
}

/** 换挡灯：12 颗，7 绿 3 黄 2 红。 */
const LED_N = 12;
const LED_ON: RGB[] = [];
const LED_OFF: RGB[] = [];
for (let i = 0; i < LED_N; i++) {
  const c = i < 7 ? 0x39ff6e : i < 10 ? 0xffd23a : 0xff3326;
  const on = lin(c);
  // HDR：亮的灯是 3 倍，后期泛光能抓到。
  LED_ON.push([on[0] * 3.2, on[1] * 3.2, on[2] * 3.2]);
  LED_OFF.push([on[0] * 0.06 + 0.01, on[1] * 0.06 + 0.01, on[2] * 0.06 + 0.01]);
}

/* ───────────────────────── 仪表：挡位屏 + 小圆表 + 换挡灯 ───────────────────────── */

const CW = 512;
const CH = 256;

/** 仪表罩里的那块屏：中间大号挡位，左转速表、右车速表（带小数字），上沿一排发光换挡灯（单独的几何，按转速亮）。 */
export class ClusterDisplay {
  readonly group = new THREE.Group();
  private readonly ctx: CanvasRenderingContext2D;
  private readonly tex: THREE.CanvasTexture;
  private readonly ledCol: THREE.BufferAttribute;
  private readonly ledVerts: number;
  private key = '';
  private leds = -1;

  constructor(track: <T extends { dispose(): void }>(x: T) => T) {
    const cv = document.createElement('canvas');
    cv.width = CW;
    cv.height = CH;
    this.ctx = cv.getContext('2d') as CanvasRenderingContext2D;
    this.tex = track(new THREE.CanvasTexture(cv));
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.anisotropy = carAniso();
    const w = 0.25;
    const h = (w * CH) / CW;
    const screen = new THREE.Mesh(
      track(new THREE.PlaneGeometry(w, h)),
      // 屏幕自己发光：颜色乘 1.35，白色数字在 HDR 里略超过 1。
      track(new THREE.MeshBasicMaterial({ map: this.tex, color: new THREE.Color(1.35, 1.35, 1.35) })),
    );
    this.group.add(screen);

    // 换挡灯：屏上方一条黑色灯座 + 12 颗小圆灯（一张网格，改顶点颜色）。
    const lb = new Batch();
    const ledY = h / 2 + 0.012;
    lb.geo(new THREE.BoxGeometry(w * 0.9, 0.026, 0.008), lin(0x07080b), mat(V(0, ledY, -0.005)));
    const ledGeo = lb.build();
    const leds = new Batch();
    const pitch = (w * 0.82) / (LED_N - 1);
    for (let i = 0; i < LED_N; i++) {
      const c = new THREE.CircleGeometry(0.0068, 12);
      leds.geo(c, LED_OFF[i], mat(V(-w * 0.41 + i * pitch, ledY, 0.0005)));
    }
    const ledsGeo = leds.build();
    this.ledCol = ledsGeo.getAttribute('color') as THREE.BufferAttribute;
    this.ledVerts = this.ledCol.count / LED_N;
    this.group.add(new THREE.Mesh(track(ledGeo), track(new THREE.MeshStandardMaterial({ color: 0x0b0d10, roughness: 0.5 }))));
    this.group.add(new THREE.Mesh(track(ledsGeo), track(new THREE.MeshBasicMaterial({ vertexColors: true }))));
  }

  draw(gear: number, kmh: number, rpmRatio: number): void {
    const leds = Math.round(clamp((rpmRatio - 0.42) / 0.53, 0, 1) * LED_N);
    const needle = Math.round(rpmRatio * 60);
    const key = `${gear}|${kmh}|${needle}`;
    if (leds !== this.leds) {
      this.leds = leds;
      const a = this.ledCol.array as Float32Array;
      for (let i = 0; i < LED_N; i++) {
        const c = i < leds ? LED_ON[i] : LED_OFF[i];
        for (let v = 0; v < this.ledVerts; v++) {
          const o = (i * this.ledVerts + v) * 3;
          a[o] = c[0];
          a[o + 1] = c[1];
          a[o + 2] = c[2];
        }
      }
      this.ledCol.needsUpdate = true;
    }
    if (key === this.key) return;
    this.key = key;
    const g = this.ctx;
    g.fillStyle = '#05070a';
    g.fillRect(0, 0, CW, CH);
    // 中间的挡位窗：深色底、白色大数字。
    g.fillStyle = '#0d1117';
    g.fillRect(186, 20, 140, 216);
    g.fillStyle = '#ffffff';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = 'italic 900 190px "DIN Condensed", "Arial Narrow", Impact, sans-serif';
    g.fillText(gear > 0 ? String(gear) : gear === 0 ? 'N' : 'R', 256, 136);
    // 两侧小圆表：左转速（0–9），右车速（0–220），红色外圈、白刻度、红指针。
    const dial = (cx: number, frac: number, ticks: number, label: string): void => {
      const cy = 132;
      const r = 74;
      g.fillStyle = '#0b0e13';
      g.beginPath();
      g.arc(cx, cy, r, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = '#d8382a';
      g.lineWidth = 6;
      g.beginPath();
      g.arc(cx, cy, r - 3, 0, Math.PI * 2);
      g.stroke();
      const a0 = Math.PI * 0.75;
      const a1 = Math.PI * 2.25;
      g.strokeStyle = '#e8edf2';
      for (let k = 0; k <= ticks; k++) {
        const a = a0 + ((a1 - a0) * k) / ticks;
        g.lineWidth = k % 2 === 0 ? 4 : 2;
        g.beginPath();
        g.moveTo(cx + Math.cos(a) * (r - 12), cy + Math.sin(a) * (r - 12));
        g.lineTo(cx + Math.cos(a) * (r - (k % 2 === 0 ? 26 : 20)), cy + Math.sin(a) * (r - (k % 2 === 0 ? 26 : 20)));
        g.stroke();
      }
      const a = a0 + (a1 - a0) * clamp(frac, 0, 1);
      g.strokeStyle = '#ff4030';
      g.lineWidth = 5;
      g.beginPath();
      g.moveTo(cx - Math.cos(a) * 10, cy - Math.sin(a) * 10);
      g.lineTo(cx + Math.cos(a) * (r - 16), cy + Math.sin(a) * (r - 16));
      g.stroke();
      g.fillStyle = '#20252d';
      g.beginPath();
      g.arc(cx, cy, 9, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#9fe6e2';
      g.font = '900 26px "DIN Condensed", "Arial Narrow", Impact, sans-serif';
      g.fillText(label, cx, cy + 44);
    };
    dial(92, rpmRatio, 16, 'RPM');
    dial(420, kmh / 220, 22, String(kmh));
    this.tex.needsUpdate = true;
  }
}

/* ───────────────────────── 后视镜和侧视镜的实时画面 ───────────────────────── */

interface MirrorView {
  rt: THREE.WebGLRenderTarget | null;
  cam: THREE.PerspectiveCamera;
  mat: THREE.MeshBasicMaterial;
  /** 镜面的锚点（世界坐标靠它算）；侧视镜的锚点在车身上，挂上车之后才有。 */
  anchor: THREE.Object3D | null;
  /** 相机相对车身的转角：俯仰、偏航。 */
  pitch: number;
  yaw: number;
  size: [number, number];
  /** 这块渲染目标画过没有（没画过的是黑的，下一次渲染必须先画它）。 */
  drawn: boolean;
  /** 上次画它时镜子相机的世界位置：跳了很远（车库固定机位、换图、重开）就立刻重画，不等轮到它。 */
  last: THREE.Vector3;
}

/**
 * 镜子：每面镜子一个低分辨率渲染目标，按画质档决定分辨率和刷新间隔：
 * - high：后视镜 320×80、侧视镜 176×96，两面镜子轮流，各 30 Hz；
 * - mid ：一半分辨率，每 3 帧刷一面；
 * - low ：不渲染，显示静态的天地渐变贴图。
 */
export class CockpitMirrors {
  readonly views: MirrorView[] = [];
  private q: VisQuality = visQuality();
  private frame = 0;
  private readonly fallback: THREE.CanvasTexture;
  private readonly offQuality: () => void;
  private readonly shadowLights: THREE.DirectionalLight[] = [];
  private buildShadows = false;
  /** 上一次镜子渲染的绘制次数和三角形数（性能记录用）。 */
  readonly stats = { calls: 0, triangles: 0 };

  constructor(private readonly track: <T extends { dispose(): void }>(x: T) => T) {
    this.fallback = track(makeMirrorFallbackTex());
    this.offQuality = onQualityChange((q) => this.setQuality(q));
  }

  add(anchor: THREE.Object3D | null, aspect: number, fovDeg: number, pitch: number, yaw: number, size: [number, number]): THREE.MeshBasicMaterial {
    const mat = this.track(new THREE.MeshBasicMaterial({ map: this.fallback, color: new THREE.Color(0.92, 0.94, 0.97) }));
    const cam = new THREE.PerspectiveCamera(fovDeg, aspect, 0.09, 420);
    const v: MirrorView = { rt: null, cam, mat, anchor, pitch, yaw, size, drawn: false, last: new THREE.Vector3(1e9, 0, 0) };
    this.views.push(v);
    this.applyQuality(v);
    return mat;
  }

  private lens: THREE.Mesh | null = null;
  private lensMat: THREE.Material | THREE.Material[] | null = null;
  private sideView: MirrorView | null = null;

  /** 侧视镜：镜面在车身网格上（跟着车身侧倾），这里只记下它，车内视角时把它的材质换成实时镜像。 */
  setSide(mat: THREE.MeshBasicMaterial): void {
    this.sideView = this.views.find((v) => v.mat === mat) ?? null;
  }

  /** 进出车内视角。`carRoot` 是驾驶舱挂着的车模根节点（在里面按名字找侧视镜镜面）。 */
  setInside(on: boolean, carRoot: THREE.Object3D | null): void {
    if (!this.lens && carRoot && this.sideView) {
      const lens = carRoot.getObjectByName(SIDE_MIRROR_LENS) as THREE.Mesh | undefined;
      if (lens) {
        this.lens = lens;
        this.lensMat = lens.material;
        this.sideView.anchor = (lens.userData.anchor as THREE.Object3D | undefined) ?? null;
      }
    }
    if (this.lens && this.sideView && this.lensMat) this.lens.material = on ? this.sideView.mat : this.lensMat;
  }

  private setQuality(q: VisQuality): void {
    if (q === this.q) return;
    this.q = q;
    for (const v of this.views) this.applyQuality(v);
  }

  private applyQuality(v: MirrorView): void {
    v.rt?.dispose();
    v.rt = null;
    if (this.q === 'low') {
      v.mat.map = this.fallback;
      v.mat.needsUpdate = true;
      return;
    }
    const k = this.q === 'high' ? 1 : 0.6;
    const rt = new THREE.WebGLRenderTarget(Math.round(v.size[0] * k), Math.round(v.size[1] * k), {
      type: this.q === 'high' ? THREE.HalfFloatType : THREE.UnsignedByteType,
      depthBuffer: true,
      samples: 0,
    });
    // 镜子是左右反的。
    rt.texture.wrapS = THREE.ClampToEdgeWrapping;
    rt.texture.repeat.set(-1, 1);
    rt.texture.offset.set(1, 0);
    rt.texture.generateMipmaps = false;
    rt.texture.minFilter = THREE.LinearFilter;
    v.rt = rt;
    v.drawn = false;
    v.mat.map = rt.texture;
    v.mat.needsUpdate = true;
  }

  /**
   * 渲染镜子。`hide` 是渲染镜子时要藏起来的东西（驾驶舱自己）。
   * 平时 high 档每帧轮流画一面、mid 档每 3 帧画一面；但还没画过的镜子、或者镜子相机一下子跳了很远
   * （车库固定机位 setVisualShot 只调一次、换图、重开）的镜子，这一次就画，不然它会是黑的或者停在上一张图的画面。
   */
  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, hide: THREE.Object3D): void {
    if (this.q === 'low' || this.views.length === 0) return;
    this.frame++;
    // 灯的阴影贴图还没建（开局第一帧主画面还没画过，或者画质 / 光照改了阴影尺寸、贴图刚被释放）：这一次让镜子自己建，
    // 否则阴影采样器绑到空贴图，WebGL 报「贴图格式和采样器不符」，那一批绘制被丢掉。投影灯每 2 秒左右重新找一遍。
    if (this.frame % 120 === 1 || this.shadowLights.length === 0) {
      this.shadowLights.length = 0;
      scene.traverse((o) => {
        const l = o as THREE.DirectionalLight;
        if (l.isLight && l.castShadow && l.shadow) this.shadowLights.push(l);
      });
    }
    this.buildShadows = this.shadowLights.some((l) => l.castShadow && !l.shadow.map);
    let calls = 0;
    let tris = 0;
    const every = this.q === 'high' ? 1 : 3;
    const turn = this.frame % every === 0 ? this.views[Math.floor(this.frame / every) % this.views.length] : null;
    for (const v of this.views) {
      if (!v.rt || !v.anchor) continue;
      v.anchor.updateWorldMatrix(true, false);
      v.anchor.matrixWorld.decompose(_p, _q, _s);
      const jumped = _p.distanceToSquared(v.last) > 25;
      if (v !== turn && v.drawn && !jumped) continue;
      this.draw(renderer, scene, hide, v);
      calls += renderer.info.render.calls;
      tris += renderer.info.render.triangles;
    }
    if (calls > 0) {
      this.stats.calls = calls;
      this.stats.triangles = tris;
    }
  }

  private draw(renderer: THREE.WebGLRenderer, scene: THREE.Scene, hide: THREE.Object3D, v: MirrorView): void {
    if (!v.rt) return;
    v.cam.position.copy(_p);
    v.cam.quaternion.copy(_q).multiply(_qa.setFromEuler(_e.set(v.pitch, v.yaw, 0, 'YXZ')));
    v.cam.updateMatrixWorld(true);
    v.last.copy(_p);
    v.drawn = true;
    const prevTarget = renderer.getRenderTarget();
    const prevShadow = renderer.shadowMap.autoUpdate;
    const prevVisible = hide.visible;
    // 侧视镜镜面在车身上（不在 hide 里）：画镜子时也藏起来，否则它采样的正是正在写的这张贴图（WebGL 反馈回路报错）。
    const lensVisible = this.lens?.visible ?? false;
    if (this.lens) this.lens.visible = false;
    hide.visible = false;
    // 阴影贴图用这一帧主画面的，不为镜子再画一遍。
    renderer.shadowMap.autoUpdate = this.buildShadows;
    if (this.buildShadows) renderer.shadowMap.needsUpdate = true;
    this.buildShadows = false;
    renderer.setRenderTarget(v.rt);
    renderer.clear();
    renderer.render(scene, v.cam);
    renderer.setRenderTarget(prevTarget);
    renderer.shadowMap.autoUpdate = prevShadow;
    hide.visible = prevVisible;
    if (this.lens) this.lens.visible = lensVisible;
  }

  dispose(): void {
    this.offQuality();
    for (const v of this.views) v.rt?.dispose();
  }
}

const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _qa = new THREE.Quaternion();
const _e = new THREE.Euler();

function makeMirrorFallbackTex(): THREE.CanvasTexture {
  const cv = document.createElement('canvas');
  cv.width = 128;
  cv.height = 64;
  const g = cv.getContext('2d') as CanvasRenderingContext2D;
  const gr = g.createLinearGradient(0, 0, 0, 64);
  gr.addColorStop(0, '#8fb2d2');
  gr.addColorStop(0.42, '#e6d6b4');
  gr.addColorStop(0.5, '#4d5a3a');
  gr.addColorStop(1, '#8a6448');
  g.fillStyle = gr;
  g.fillRect(0, 0, 128, 64);
  g.fillStyle = 'rgba(40,52,38,0.7)';
  for (let x = 0; x < 128; x += 7) g.fillRect(x, 22 - ((x * 7) % 9), 4, 12 + ((x * 7) % 9));
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/* ───────────────────────── 内饰几何 ───────────────────────── */

export interface InteriorCtx {
  group: THREE.Group;
  wheelSpin: THREE.Group;
  lever: THREE.Group;
  knob: THREE.Object3D;
  hbLever: THREE.Group;
  track: <T extends { dispose(): void }>(x: T) => T;
}

export interface InteriorParts {
  cluster: ClusterDisplay;
  mirrors: CockpitMirrors;
}

/** 圆角矩形（中心在原点）。 */
function roundRect(w: number, h: number, r: number): THREE.Shape {
  const s = new THREE.Shape();
  const x = -w / 2;
  const y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

/** 平面形状的 uv 归一化到 0..1（ShapeGeometry 默认 uv 是形状坐标）。 */
function normalizeUv(g: THREE.BufferGeometry): THREE.BufferGeometry {
  g.computeBoundingBox();
  const bb = g.boundingBox as THREE.Box3;
  const pos = g.getAttribute('position') as THREE.BufferAttribute;
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    uv[i * 2] = (pos.getX(i) - bb.min.x) / Math.max(1e-6, bb.max.x - bb.min.x);
    uv[i * 2 + 1] = (pos.getY(i) - bb.min.y) / Math.max(1e-6, bb.max.y - bb.min.y);
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return g;
}

export function buildCockpitInterior(spec: CarSpec, F: BodyFrame, ctx: InteriorCtx): InteriorParts {
  const { group, track } = ctx;
  const hw = spec.width * 0.5;
  const cowlZ = F.cowlZ;
  const hoodTop = F.hoodTop;
  const roofTop = F.roofTop;
  const dashTopY = hoodTop - 0.015;
  const wheelX = F.wheel.x;
  const wheelY = F.wheel.y;
  const wheelZ = F.wheel.z;
  const floorY = F.floorY;

  const matte = new Batch();
  const satin = new Batch();
  const carbon = new Batch();
  const cDash: RGB = lin(0x14171d);
  const cDashTop: RGB = lin(0x1b1e25);
  const cFoam: RGB = lin(0x1a1d23);
  const cTeal: RGB = lin(0x18a6a4);
  const cCoral: RGB = lin(0xe84630);
  const cWhite: RGB = lin(0xeef1f4);
  const cCage: RGB = lin(0xd9dee5);
  const cPad: RGB = lin(0x23272e);

  /* ── 1. 雨刮下的导流板、仪表台（上面哑光，立面碳纤维）、青绿装饰线、门板 ── */
  matte.geo(new THREE.BoxGeometry(hw * 1.94, 0.03, 0.36), cDash, mat(V(0, hoodTop - 0.02, cowlZ - 0.06)));
  matte.geo(new THREE.CapsuleGeometry(0.06, spec.width * 0.86, 3, 10), cDashTop, mat(V(0, dashTopY - 0.05, cowlZ - 0.15), eul(0, 0, Math.PI / 2), V(1, 1, 2.0)));
  carbon.geo(new THREE.BoxGeometry(spec.width * 0.9, 0.2, 0.12), cWhite, mat(V(0, dashTopY - 0.16, cowlZ - 0.21)));
  // 仪表台立面上沿一条青绿细线，下沿一条暗红细线（参考帧里那条横穿的亮线）。
  satin.geo(new THREE.BoxGeometry(spec.width * 0.88, 0.007, 0.01), cTeal, mat(V(0, dashTopY - 0.068, cowlZ - 0.272)));
  satin.geo(new THREE.BoxGeometry(spec.width * 0.6, 0.004, 0.01), cCoral, mat(V(-hw * 0.25, dashTopY - 0.082, cowlZ - 0.272)));
  // 门板：碳纤维板 + 软垫扶手条 + 红色拉带。
  for (const side of [1, -1]) {
    carbon.geo(new THREE.BoxGeometry(0.05, 0.32, 0.95), cWhite, mat(V(side * hw * 0.9, F.belt - 0.14, cowlZ - 0.45)));
    matte.geo(new THREE.CylinderGeometry(0.03, 0.03, 0.8, 10), cPad, mat(V(side * hw * 0.85, F.belt - 0.04, cowlZ - 0.5), eul(Math.PI / 2, 0, 0)));
    satin.geo(new THREE.BoxGeometry(0.012, 0.03, 0.22), cCoral, mat(V(side * hw * 0.86, F.belt - 0.1, cowlZ - 0.42), eul(0.3, 0, 0)));
  }
  // 脚坑：地板、仪表台下的防火墙、两侧护板（车内视角时外面的座舱被藏掉，这里补上，免得从仪表台下看到路面）。
  {
    const zBack = F.seatZ - 0.7;
    const cFloor: RGB = lin(0x0e1013);
    matte.geo(new THREE.BoxGeometry(spec.width * 0.92, 0.02, cowlZ + 0.05 - zBack), cFloor, mat(V(0, floorY, (cowlZ + 0.05 + zBack) / 2)));
    const fwTop = dashTopY - 0.24;
    matte.geo(new THREE.BoxGeometry(spec.width * 0.9, fwTop - floorY, 0.03), cFloor, mat(V(0, (fwTop + floorY) / 2, cowlZ - 0.12)));
    // 仪表台下沿到防火墙的斜板（膝盖板）。
    matte.geo(new THREE.BoxGeometry(spec.width * 0.9, 0.03, 0.2), cDash, mat(V(0, fwTop + 0.02, cowlZ - 0.2), eul(-0.5, 0, 0)));
    for (const side of [1, -1]) {
      matte.geo(new THREE.BoxGeometry(0.03, F.belt - 0.28 - floorY, cowlZ - zBack), cFloor, mat(V(side * hw * 0.93, (F.belt - 0.28 + floorY) / 2, (cowlZ + zBack) / 2)));
    }
  }
  // 圆形出风口。
  for (const vx of [wheelX + 0.3, -0.24, -hw * 0.68]) {
    matte.geo(new THREE.CylinderGeometry(0.042, 0.042, 0.02, 16), lin(0x0c0e12), mat(V(vx, dashTopY - 0.12, cowlZ - 0.276), eul(Math.PI / 2, 0, 0)));
    satin.geo(new THREE.TorusGeometry(0.042, 0.006, 6, 18), lin(0x3a404a), mat(V(vx, dashTopY - 0.12, cowlZ - 0.286)));
    for (let k = -2; k <= 2; k++) matte.geo(new THREE.BoxGeometry(0.07, 0.006, 0.01), lin(0x2a2f39), mat(V(vx, dashTopY - 0.12 + k * 0.014, cowlZ - 0.288)));
  }

  /* ── 2. 仪表罩（碳纤维半圆罩）和仪表 ── */
  {
    const clusterY = wheelY + 0.05;
    const clusterZ = cowlZ - 0.285;
    const hood = new THREE.CylinderGeometry(0.105, 0.105, 0.17, 20, 1, true, Math.PI / 2, Math.PI);
    hood.rotateX(Math.PI / 2);
    carbon.geo(hood, cWhite, mat(V(wheelX, clusterY + 0.005, clusterZ - 0.045), undefined, V(1.45, 0.9, 1)));
    // 罩子后面封一块，看不到仪表台里面。
    matte.geo(new THREE.BoxGeometry(0.3, 0.2, 0.02), cDash, mat(V(wheelX, clusterY - 0.02, clusterZ + 0.03)));
    // 罩沿一圈软边。
    const lip = new THREE.TorusGeometry(0.105, 0.007, 6, 20, Math.PI);
    satin.geo(lip, lin(0x101216), mat(V(wheelX, clusterY + 0.005, clusterZ - 0.13), undefined, V(1.45, 0.9, 1)));
  }
  const cluster = new ClusterDisplay(track);
  cluster.group.position.set(wheelX, wheelY + 0.012, cowlZ - 0.29);
  cluster.group.scale.setScalar(0.86);
  cluster.group.rotation.set(-0.14, Math.PI, 0);
  group.add(cluster.group);

  /* ── 3. 中控开关面板：碳纤维底板、大红钮、拨杆开关、圆形喇叭网、斜条纹 ── */
  {
    const pz = cowlZ - 0.279;
    const py = dashTopY - 0.17;
    const px = -0.08;
    carbon.geo(new THREE.BoxGeometry(0.34, 0.15, 0.012), cWhite, mat(V(px, py, pz)));
    satin.geo(new THREE.BoxGeometry(0.345, 0.004, 0.014), lin(0x3c434d), mat(V(px, py + 0.076, pz)));
    // 大红钮（熄火）带黑色底座。
    satin.geo(new THREE.CylinderGeometry(0.032, 0.034, 0.012, 20), lin(0x0b0c0f), mat(V(px + 0.11, py + 0.01, pz - 0.008), eul(Math.PI / 2, 0, 0)));
    satin.geo(new THREE.CylinderGeometry(0.025, 0.027, 0.022, 20), cCoral, mat(V(px + 0.11, py + 0.01, pz - 0.02), eul(Math.PI / 2, 0, 0)));
    // 两排拨杆开关，每个带彩色小标签。
    for (let row = 0; row < 2; row++) {
      for (let t = 0; t < 4; t++) {
        const tx = px + 0.045 - t * 0.032;
        const ty = py + 0.035 - row * 0.05;
        satin.geo(new THREE.CylinderGeometry(0.008, 0.008, 0.006, 10), lin(0x2c3139), mat(V(tx, ty, pz - 0.008), eul(Math.PI / 2, 0, 0)));
        satin.geo(new THREE.CylinderGeometry(0.0035, 0.0035, 0.024, 6), lin(0xdbe2ea), mat(V(tx, ty + 0.004, pz - 0.018), eul(-0.7, 0, 0)));
        const tag = [cTeal, lin(0xf2c24b), cCoral, cWhite][(t + row) % 4];
        satin.geo(new THREE.BoxGeometry(0.018, 0.006, 0.003), tag, mat(V(tx, ty - 0.017, pz - 0.007)));
      }
    }
    // 圆形喇叭网（同心圈）。
    const gx = px - 0.115;
    matte.geo(new THREE.CylinderGeometry(0.036, 0.036, 0.006, 20), lin(0x0a0b0e), mat(V(gx, py, pz - 0.008), eul(Math.PI / 2, 0, 0)));
    for (const r of [0.012, 0.022, 0.032]) satin.geo(new THREE.TorusGeometry(r, 0.0022, 4, 20), lin(0x343a44), mat(V(gx, py, pz - 0.012)));
    // 青绿 / 红斜条纹（车队涂装的延续）。
    satin.geo(new THREE.BoxGeometry(0.011, 0.13, 0.006), cTeal, mat(V(px + 0.16, py, pz - 0.008), eul(0, 0, 0.48)));
    satin.geo(new THREE.BoxGeometry(0.011, 0.13, 0.006), cCoral, mat(V(px + 0.177, py, pz - 0.008), eul(0, 0, 0.48)));
  }
  // 中央通道和座椅之间的扶手箱。
  matte.geo(new THREE.BoxGeometry(0.22, 0.24, 0.9), cDash, mat(V(wheelX - 0.27, floorY + 0.12, wheelZ - 0.1)));
  carbon.geo(new THREE.BoxGeometry(0.2, 0.012, 0.5), cWhite, mat(V(wheelX - 0.27, floorY + 0.245, wheelZ - 0.05)));

  /* ── 4. 三辐方向盘：麂皮轮圈、12 点红白标、阳极灰辐条、喇叭盖、拇指键 ── */
  {
    const wheelB = new Batch();
    const wR = WHEEL_R;
    // 转向柱（藏在盘后面）。
    wheelB.geo(new THREE.CylinderGeometry(0.03, 0.04, 0.18, 14), cDash, mat(V(0, 0, 0.09), eul(Math.PI / 2, 0, 0)));
    const rim = new THREE.TorusGeometry(wR, 0.021, 12, 56);
    const cRim = lin(0x15171b);
    wheelB.geo(rim, (p) => {
      if (p.y > wR * 0.9 && Math.abs(p.x) < 0.012) return cWhite;
      if (p.y > wR * 0.9 && Math.abs(p.x) < 0.026) return cCoral;
      return cRim;
    });
    // 辐条：左右两根、下面一根，阳极灰，外端加宽贴着轮圈。
    const cSpoke = lin(0x2f343d);
    for (const s of [1, -1]) {
      const g = new THREE.BoxGeometry(wR * 0.86, 0.036, 0.012);
      wheelB.geo(g, cSpoke, mat(V(s * wR * 0.5, -0.006, 0.014)));
      wheelB.geo(new THREE.BoxGeometry(0.03, 0.06, 0.014), cSpoke, mat(V(s * wR * 0.86, -0.008, 0.012)));
    }
    wheelB.geo(new THREE.BoxGeometry(0.042, wR * 0.9, 0.012), cSpoke, mat(V(0, -wR * 0.48, 0.014)));
    // 喇叭盖：黑色圆台 + 三色小标。
    wheelB.geo(new THREE.CylinderGeometry(0.048, 0.052, 0.03, 24), lin(0x101215), mat(V(0, 0, 0.006), eul(Math.PI / 2, 0, 0)));
    for (const [hx, c] of [
      [0.01, cTeal],
      [0, cWhite],
      [-0.01, cCoral],
    ] as const) {
      wheelB.geo(new THREE.BoxGeometry(0.006, 0.026, 0.004), c, mat(V(hx, 0, -0.01), eul(0, 0, 0.25)));
    }
    // 拇指键：左红右青，下辐两个小白键。
    wheelB.geo(new THREE.CylinderGeometry(0.011, 0.011, 0.01, 12), cCoral, mat(V(-0.072, 0.014, 0.004), eul(Math.PI / 2, 0, 0)));
    wheelB.geo(new THREE.CylinderGeometry(0.011, 0.011, 0.01, 12), cTeal, mat(V(0.072, 0.014, 0.004), eul(Math.PI / 2, 0, 0)));
    for (const s of [1, -1]) wheelB.geo(new THREE.CylinderGeometry(0.007, 0.007, 0.008, 10), cWhite, mat(V(s * 0.016, -wR * 0.55, 0.006), eul(Math.PI / 2, 0, 0)));
    const wheelMat = track(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0.12 }));
    ctx.wheelSpin.add(new THREE.Mesh(track(wheelB.build()), wheelMat));
  }

  /* ── 5. 序列式换挡杆和液压手刹 ── */
  {
    const baseY = floorY + 0.2;
    const pivot = V(wheelX - 0.25, baseY + 0.02, wheelZ + 0.13);
    const top = V(wheelX - 0.19, wheelY - 0.02, wheelZ - 0.02);
    ctx.lever.position.copy(pivot);
    group.add(ctx.lever);
    const lb = new Batch();
    const rel = top.clone().sub(pivot);
    lb.geo(new THREE.CylinderGeometry(0.06, 0.07, 0.04, 14), cDash, mat(V(0, -0.01, 0)));
    lb.geo(new THREE.ConeGeometry(0.05, 0.1, 12, 1, true), lin(0x23262d), mat(V(0, 0.05, 0)));
    const elbowPt = rel.clone().multiplyScalar(0.55);
    tube(lb, V(0, 0, 0), elbowPt, 0.011, lin(0xc9d0d8), 10);
    tube(lb, elbowPt, rel, 0.011, lin(0xc9d0d8), 10);
    lb.geo(new THREE.CylinderGeometry(0.022, 0.026, 0.07, 14), lin(0x16181d), mat(rel.clone().add(V(0, 0.03, 0))));
    lb.geo(new THREE.SphereGeometry(0.024, 12, 8), cCoral, mat(rel.clone().add(V(0, 0.068, 0))));
    lb.geo(new THREE.BoxGeometry(0.03, 0.004, 0.004), lin(0xf2f4f6), mat(rel.clone().add(V(0, 0.072, -0.024))));
    const leverMat = track(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.32, metalness: 0.6 }));
    ctx.lever.add(new THREE.Mesh(track(lb.build()), leverMat));
    ctx.knob.position.copy(rel).add(V(0, 0.035, 0));
    ctx.lever.add(ctx.knob);

    const hbPivot = V(wheelX - 0.27, baseY - 0.02, wheelZ - 0.13);
    ctx.hbLever.position.copy(hbPivot);
    group.add(ctx.hbLever);
    const hb = new Batch();
    tube(hb, V(0, 0, 0), V(0, 0.34, -0.06), 0.013, lin(0x2c313b), 10);
    hb.geo(new THREE.CylinderGeometry(0.02, 0.022, 0.09, 12), lin(0x16181d), mat(V(0, 0.32, -0.055), eul(-0.17, 0, 0)));
    hb.geo(new THREE.CylinderGeometry(0.021, 0.021, 0.012, 12), cCoral, mat(V(0, 0.37, -0.064), eul(-0.17, 0, 0)));
    hb.geo(new THREE.BoxGeometry(0.05, 0.05, 0.05), cDash, mat(V(0, -0.01, 0)));
    ctx.hbLever.add(new THREE.Mesh(track(hb.build()), leverMat));
  }

  /* ── 6. A 柱软包、防滚架（白管 + 深色软包 + 青绿白条纹）、车顶横梁、雨刮 ── */
  {
    const aFoot = F.aFoot.clone();
    const aTop = F.aTop.clone();
    aFoot.y = Math.max(aFoot.y, dashTopY - 0.02);
    /** 一段软包：深色粗管，上端一圈青绿 + 白条纹。 */
    const padded = (a: THREE.Vector3, b: THREE.Vector3, f0: number, f1: number, r: number): void => {
      const p0 = a.clone().lerp(b, f0);
      const p1 = a.clone().lerp(b, f1);
      tube(matte, p0, p1, r, cPad, 12);
      const dir = b.clone().sub(a).normalize();
      const bands: [number, RGB][] = [
        [0.0, cWhite],
        [0.024, cTeal],
        [0.048, cWhite],
      ];
      for (const [off, c] of bands) {
        const c0 = p1.clone().addScaledVector(dir, -0.05 + off);
        tube(satin, c0, c0.clone().addScaledVector(dir, 0.02), r + 0.002, c, 12);
      }
    };
    for (const side of [1, -1]) {
      // 车身 A 柱内饰（深色）。
      const a = V(side * aFoot.x, aFoot.y, aFoot.z);
      const b = V(side * aTop.x * 0.97, aTop.y - 0.03, aTop.z);
      tube(matte, a, b, 0.024, cFoam, 12);
      // 防滚架前腿：A 柱里面一根白管，下半段包软垫。
      const c0 = V(side * (aFoot.x - 0.06), dashTopY - 0.04, aFoot.z - 0.1);
      const c1 = V(side * (aTop.x * 0.9), roofTop - 0.07, aTop.z - 0.06);
      tube(satin, c0, c1, 0.021, cCage, 12);
      padded(c0, c1, 0.12, 0.62, 0.031);
      // 门杆（X 形，低处，从侧窗下沿能看到一截）。
      const zH = F.seatZ - 0.36;
      tube(satin, V(side * hw * 0.8, floorY + 0.25, zH), V(side * hw * 0.78, F.belt - 0.05, cowlZ - 0.07), 0.019, cCage, 10);
      tube(satin, V(side * hw * 0.8, F.belt - 0.08, zH), V(side * hw * 0.78, floorY + 0.2, cowlZ - 0.07), 0.019, cCage, 10);
      // 顶梁（沿车顶侧边）。
      tube(satin, c1, V(side * aTop.x * 0.86, roofTop - 0.07, zH), 0.021, cCage, 12);
    }
    // 前横梁（风挡上沿），软包在中段。
    const hl = V(aTop.x * 0.9, roofTop - 0.07, aTop.z - 0.06);
    const hr = V(-aTop.x * 0.9, roofTop - 0.07, aTop.z - 0.06);
    tube(satin, hl, hr, 0.021, cCage, 12);
    // 车顶内衬：深色横带（参考帧最上沿那条黑边）。
    matte.geo(new THREE.BoxGeometry(hw * 1.6, 0.06, 0.18), cFoam, mat(V(0, roofTop - 0.03, F.roofFZ - 0.05)));
    // ⑤ 机位：内衬前沿往下包到风挡上沿（A 柱顶下 1 cm）。参考横屏画面最上面那条黑边就是它，后视镜挂在它下面；
    // 竖屏眼点更靠前，它只在最上面露一条。
    {
      const yb = F.aTop.y - 0.01;
      const yt = roofTop + 0.01;
      matte.geo(new THREE.BoxGeometry(Math.abs(F.aTop.x) * 2.1, yt - yb, 0.02), cFoam, mat(V(0, (yb + yt) / 2, F.aTop.z - 0.012)));
    }
    // 雨刮（停在导流板上）。
    matte.geo(new THREE.BoxGeometry(0.46, 0.01, 0.016), cDash, mat(V(0.22, hoodTop - 0.002, cowlZ - 0.01), eul(0, 0.04, -0.03)));
    matte.geo(new THREE.BoxGeometry(0.46, 0.01, 0.016), cDash, mat(V(-0.24, hoodTop - 0.002, cowlZ - 0.0), eul(0, -0.04, 0.03)));
  }

  /* ── 7. 镜子：宽后视镜（车顶中间）、左侧视镜镜面（盖在车外的红壳上） ── */
  const mirrors = new CockpitMirrors(track);
  {
    // ⑤ 机位：参考 v006.5 / v033 里后视镜挂在车顶内衬前沿下面、画面右上角（视线右 25°、上 15° 左右），只占画面宽的四分之一。
    // 我们的风挡很斜，风挡上沿离眼睛只有 20 多厘米，所以镜子按「从眼点看过去的方向」摆：挂在内衬前沿（A 柱顶下 1 cm）
    // 正下方，横向往驾驶员一侧挪到竖屏眼点右 45°（横屏眼点靠后，看过去约右 28°），宽度按距离取约 27° 视角。
    // 竖屏视场窄（水平约 51°），镜子只在右上角、HUD 下面露一小角，不挡路。
    const glassSlope = (F.aTop.y - hoodTop) / (F.aTop.z - cowlZ); // 风挡每往前 1 m 升多少（负数 = 降）
    // 按视角摆（不按固定尺寸）：镜子贴在风挡上沿内侧，中心在眼睛右前方约 28°、上方约 13°，
    // 宽度约占 22° 视角，和参考视频 v006.5 一样在右上角，不挡画面中间。新车身风挡上沿离眼睛很近也成立。
    const mz = F.aTop.z - 0.01;
    const glassY = F.aTop.y;
    const dzE = Math.max(0.08, mz - F.eye.z);
    const deg = Math.PI / 180;
    const mw = 2 * dzE * Math.tan(11 * deg);
    const mh = mw * 0.3;
    const mx = F.eye.x - dzE * Math.tan(28 * deg);
    const my = Math.min(F.eye.y + dzE * Math.tan(13 * deg), glassY - mh * 0.5 - 0.004, roofTop - 0.03 - mh * 0.5);
    void glassSlope; void hoodTop; void cowlZ;
    // 镜座：一根短杆连到内衬。
    tube(matte, V(mx, my + mh * 1.6, mz + 0.004), V(mx, my + mh * 0.3, mz + 0.002), Math.max(0.0025, mw * 0.05), cDash, 8);
    const housing = new THREE.ExtrudeGeometry(roundRect(mw * 1.08, mh * 1.2, mh * 0.5), { depth: mw * 0.12, bevelEnabled: true, bevelThickness: mw * 0.02, bevelSize: mw * 0.02, bevelSegments: 2, curveSegments: 6 });
    matte.geo(housing, lin(0x111317), mat(V(mx, my, mz - mw * 0.03)));
    const anchor = new THREE.Object3D();
    anchor.position.set(mx, my, mz - mw * 0.06);
    group.add(anchor);
    const glassGeo = track(normalizeUv(new THREE.ShapeGeometry(roundRect(mw, mh, mh * 0.42), 6)));
    glassGeo.rotateY(Math.PI);
    // 后视镜：宽 4:1，向后略向下看。
    const rearMat = mirrors.add(anchor, mw / mh, 15, -0.05, 0, [320, 82]);
    const rear = new THREE.Mesh(glassGeo, rearMat);
    rear.position.copy(anchor.position);
    group.add(rear);
  }
  {
    // 侧视镜：向后、略向外（左）看。镜面网格在车身上（CarMesh 的 SIDE_MIRROR_LENS），这里只建渲染目标和材质。
    const [ax, ay] = F.mirrorHalf;
    mirrors.setSide(mirrors.add(null, ax / ay, 24, -0.06, -0.14, [176, 100]));
  }

  /* ── 合批出网格 ── */
  const matteMat = track(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.86, metalness: 0.06 }));
  const satinMat = track(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.18 }));
  const carbonGeo = carbon.build();
  const carbonMat = track(makeCarbonMat(carbonGeo));
  group.add(new THREE.Mesh(track(matte.build()), matteMat));
  group.add(new THREE.Mesh(track(satin.build()), satinMat));
  group.add(new THREE.Mesh(track(carbonGeo), carbonMat));

  return { cluster, mirrors };
}

/**
 * 车内碳纤维（[物] 包接外部贴图 carbon）：加载前是程序化斜纹（getCarbonTex，盒式投影 9 cm 一格），
 * 贴图到了以后换成外部的颜色 / 法线 / 粗糙度图，uv 放大到 0.5 m 一格（一股纤维约 8 mm，手机上还能看清编织）。
 * 清漆感：high 档用 MeshPhysicalMaterial 的清漆层（清漆粗糙度 0.08，下面的纤维按粗糙度图 0.31–0.44 变化），
 * mid 档普通 PBR + 粗糙度图 + 法线图，low 档只换颜色图。
 */
function makeCarbonMat(geo: THREE.BufferGeometry): THREE.MeshStandardMaterial {
  const OLD_TILE = 0.09;
  const NEW_TILE = 0.5;
  boxProjectUv(geo, OLD_TILE);
  const q = visQuality();
  const opts: THREE.MeshPhysicalMaterialParameters = { map: getCarbonTex(), vertexColors: true, roughness: 0.42, metalness: 0.3, side: THREE.DoubleSide };
  const m: THREE.MeshStandardMaterial = q === 'high' ? new THREE.MeshPhysicalMaterial({ ...opts, clearcoat: 1, clearcoatRoughness: 0.08 }) : new THREE.MeshStandardMaterial(opts);
  let rescaled = false;
  const rescale = (): void => {
    if (rescaled) return;
    rescaled = true;
    const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
    const k = OLD_TILE / NEW_TILE;
    for (let i = 0; i < uv.array.length; i++) (uv.array as Float32Array)[i] *= k;
    uv.needsUpdate = true;
  };
  // 法线 / 粗糙度图先开始下载（只是发请求，到了也先不用）。
  if (q !== 'low') {
    loadTex('carbon', 'normal');
    loadTex('carbon', 'rough');
  }
  // 颜色图到了才一起换（uv 比例跟着改），法线 / 粗糙度在它之后接上，避免新旧比例混在一起。
  onTexReady('carbon', 'color', (t) => {
    rescale();
    m.map = t;
    m.metalness = 0.25;
    m.needsUpdate = true;
    if (q === 'low') return;
    onTexReady('carbon', 'normal', (n) => {
      m.normalMap = n;
      m.normalScale.set(0.7, 0.7);
      m.needsUpdate = true;
    });
    onTexReady('carbon', 'rough', (r) => {
      m.roughnessMap = r;
      m.roughness = 1; // 贴图本身 0.31–0.44
      m.needsUpdate = true;
    });
  });
  return m;
}
