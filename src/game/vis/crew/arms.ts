/**
 * ② 人：车内视角的双臂和手套（参考帧 v006.5 / v012.0 / v033.0 / v036.0 / v042.0）。
 *
 * - 袖子：粗的白色赛车服袖子，外侧三道纵条纹（青绿、深蓝细线、红），绗缝线和布纹画在贴图里；
 *   腕口是深蓝袖口带一圈青绿和红。肩 → 肘 → 腕每帧在 CPU 上重扫一次管子：肘部是圆弧过渡，条纹不扭不断。
 * - 手套：黑色，手背一块白色护片（带一道强调色），四个指节护垫，手指三节绕着方向盘轮圈握住，拇指压在轮圈内侧，
 *   长护腕带一条魔术贴。
 * - 两条胳膊 + 两只手套是一个网格、一次绘制（原来是 8 个网格）：袖子用贴图，手套用顶点色（贴图里留了一块纯白）。
 *
 * 三角形：每条胳膊约 0.9k，每只手套约 1.35k，合计约 4.5k（原来约 1.8k、8 个网格）。
 *
 * 用法（CockpitRig 里）：
 *   const arms = new CockpitArms({ teal, coral });  group.add(arms.mesh);
 *   每帧：arms.setArm(0, shoulder, elbow, wrist, handPos, handQuat, side); …; arms.commit();
 * 手的局部坐标：原点 = 握住的那段轮圈 / 杆的中心线，x 沿轮圈（杆）方向，y = 手背朝向，z = 指节朝向；
 * 腕在 (0, 管半径 + 0.0215, −0.09)。用 `arms.wrist` 取。四指按轮圈管半径卷、整只手套沿轮圈弯曲（见 buildGloveGeo）。
 */
import * as THREE from 'three';
import { Acc, V, bentPath, lin, mat, sweep, type RGB } from './geom';

export interface CockpitArmsOpts {
  teal: number;
  coral: number;
  /** 质量：1 = 高（默认），0.6 左右 = 低档（截面边数少一些）。 */
  detail?: number;
  /** 轮圈尺寸和手的朝向（手套按它卷手指、弯曲）。 */
  grip: GripSpec;
}

const SIDES_HI = 20;
/** 袖子沿长度的环数：上臂、肘弧、前臂、袖口。 */
const N_UP = 8;
const N_ELBOW = 5;
const N_FORE = 9;
const N_CUFF = 3;

/** 贴图里各区域的 v 坐标。 */
const V_SLEEVE0 = 0.02;
const V_SLEEVE1 = 0.72;
const V_CUFF0 = 0.76;
const V_CUFF1 = 0.92;
const V_WHITE = 0.97;

const toCss = (hex: number): string => `#${hex.toString(16).padStart(6, '0')}`;

/** 袖子贴图（含袖口区和一块纯白给手套用）。 */
function makeArmTex(teal: number, coral: number): THREE.CanvasTexture {
  const W = 512;
  const H = 512;
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const g = cv.getContext('2d') as CanvasRenderingContext2D;
  // 底色：微暖的白，带一点布纹噪声。
  g.fillStyle = '#eceff2';
  g.fillRect(0, 0, W, H);
  const img = g.getImageData(0, 0, W, Math.round(H * V_SLEEVE1) + 4);
  let seed = 7;
  const rnd = (): number => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (rnd() - 0.5) * 7;
    img.data[i] += n;
    img.data[i + 1] += n;
    img.data[i + 2] += n;
  }
  g.putImageData(img, 0, 0);
  const y0 = H * V_SLEEVE0;
  const y1 = H * V_SLEEVE1;
  // 绗缝：沿袖子的横向浅缝（赛车服的阻燃层），每段之间有一点鼓起的明暗。
  for (let y = y0; y < y1; y += 34) {
    const gr = g.createLinearGradient(0, y, 0, y + 34);
    gr.addColorStop(0, 'rgba(30,40,55,0.10)');
    gr.addColorStop(0.15, 'rgba(255,255,255,0.0)');
    gr.addColorStop(0.85, 'rgba(30,40,55,0.0)');
    gr.addColorStop(1, 'rgba(30,40,55,0.06)');
    g.fillStyle = gr;
    g.fillRect(0, y, W, 34);
  }
  // 外侧三道纵条纹（u=0 是外侧，跨过贴图左右两边）。
  const band = (u0: number, u1: number, col: string): void => {
    g.fillStyle = col;
    for (const off of [-1, 0, 1]) g.fillRect((u0 + off) * W, y0 - 6, (u1 - u0) * W, y1 - y0 + 12);
  };
  // 参考帧里袖子顶上的条纹很宽（约占看得见的一面的四成）：深蓝宽带，两边青绿和红。
  band(-0.135, -0.055, toCss(teal));
  band(-0.055, 0.045, '#1c2840');
  band(0.045, 0.1, toCss(coral));
  band(0.1, 0.112, '#1c2840');
  // 条纹边上的车缝线。
  g.fillStyle = 'rgba(20,26,36,0.28)';
  for (const u of [-0.135, 0.112]) for (const off of [0, 1]) g.fillRect((u + off) * W - 1, y0, 2, y1 - y0);
  // 内侧接缝。
  g.fillStyle = 'rgba(20,26,36,0.18)';
  g.fillRect(0.5 * W - 1, y0, 2, y1 - y0);
  // 袖口带：深蓝，中间一道青绿和一道红细线（沿圆周的环带）。
  const c0 = H * V_CUFF0;
  const c1 = H * V_CUFF1;
  g.fillStyle = '#1c2840';
  g.fillRect(0, c0, W, c1 - c0);
  g.fillStyle = toCss(teal);
  g.fillRect(0, c0 + (c1 - c0) * 0.3, W, (c1 - c0) * 0.22);
  g.fillStyle = toCss(coral);
  g.fillRect(0, c0 + (c1 - c0) * 0.58, W, (c1 - c0) * 0.1);
  // 罗纹。
  g.fillStyle = 'rgba(0,0,0,0.12)';
  for (let x = 0; x < W; x += 8) g.fillRect(x, c0, 2, c1 - c0);
  // 手套用的纯白。
  g.fillStyle = '#ffffff';
  g.fillRect(0, H * 0.94, W, H * 0.06);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.wrapS = THREE.RepeatWrapping;
  return tex;
}

/** 方向盘轮圈的尺寸和手的朝向（CockpitRig 摆手、手套按轮圈弯曲、穿模检查都用这一份）。 */
export interface GripSpec {
  /** 轮圈中心线半径。 */
  rimR: number;
  /** 轮圈管半径。 */
  rimT: number;
  /** 手背朝向：在轮圈截面里从「径向朝外」往「朝车手」转多少弧度。 */
  beta: number;
}

/** 穿模检查用的探针球（手的局部坐标，已经按轮圈弯过）。 */
export interface GloveProbe {
  p: THREE.Vector3;
  r: number;
  /** finger = 四指（id 0 食指 … 3 小指），thumb = 拇指，hand = 手掌 / 手背，cuff = 长护腕。 */
  part: 'finger' | 'thumb' | 'hand' | 'cuff';
  id: number;
}

/** 手指和轮圈之间留的缝（米）：贴着但不穿。 */
const FINGER_GAP = 0.0009;

/**
 * 一只手套（手的局部坐标，见文件头）。thumb = 拇指在 +x 还是 −x 一侧。
 * 原点在轮圈管的中心线上：四指按「管半径 + 指半径 + 0.9 mm」绕着管卷（从手背一侧经过前面卷到内侧），
 * 拇指压在轮圈内侧、朝车手的那一面；手掌 / 手背整体在管外面。最后整只手套沿轮圈弯曲（x 方向按轮圈半径绕圈），
 * 所以离握点远的小指、拇指也贴着轮圈，不会因为轮圈是弯的而插进去或飘起来。
 * `open` = 0 握紧，1 = 张开（换挡时手离开方向盘先张开手指，再握住换挡杆；顶点数一样，运行时两份按比例插值）。
 * 返回顶点色几何体（uv 都指向贴图里的纯白区）和穿模检查用的探针球。
 */
export function buildGloveGeo(thumb: number, teal: RGB, coral: RGB, detail: number, grip: GripSpec, open = 0): { geo: THREE.BufferGeometry; probes: GloveProbe[] } {
  const acc = new Acc();
  const T = grip.rimT;
  const probes: GloveProbe[] = [];
  const glove /* 手套主体：按参考帧是白色 */: RGB = lin(0xe6e9ee);
  const suede: RGB = lin(0x3a3f49);
  const dark: RGB = lin(0x1d2026);
  const pad: RGB = lin(0x3a3f49);
  const fs = Math.max(5, Math.round(8 * detail));
  // 手掌和手背：一块扁的圆角体，整体在轮圈管外面（底面离管面约 4 mm）。
  const bodyY = T + 0.0205;
  {
    const g = new THREE.CapsuleGeometry(0.03, 0.03, 3, Math.round(12 * detail));
    g.rotateX(Math.PI / 2);
    g.scale(1.45, 0.55, 1);
    acc.geo(g, (_p, n) => (n.y < -0.4 ? suede : glove), mat(V(0, bodyY, -0.034)));
    for (const z of [-0.012, -0.034, -0.056]) for (const x of [-0.022, 0, 0.022]) probes.push({ p: V(x, bodyY, z), r: 0.0155, part: 'hand', id: 0 });
  }
  // 手背护片：深色微拱的壳，一道强调色斜条。
  {
    const g = new THREE.SphereGeometry(0.05, Math.round(14 * detail), 5, 0, Math.PI * 2, 0, 0.75);
    g.scale(0.85, 0.32, 0.9);
    acc.geo(g, dark, mat(V(0, bodyY + 0.004, -0.036)));
    acc.geo(new THREE.BoxGeometry(0.009, 0.004, 0.07), teal, mat(V(0, bodyY + 0.021, -0.036), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0.55, 0))));
  }
  // 四根手指：从手背里伸出来，绕着轮圈管卷 3.2–3.5 rad（约 190°–200°）（食指到小指长短不同），指节上一块护垫。
  // [收尾] 四指并紧（间距 20.5 → 18 mm，指径 19.6 mm，相邻两指互相嵌进约 1.6 mm），侧面（指缝）压暗一档：
  // 远看是一整片握住轮圈的手套、中间几道指缝，不再像一排分开的白圈。径向位置不变，不会多穿轮圈。
  const seam: RGB = lin(0xaab0ba);
  const fingerCol = (_p: THREE.Vector3, n: THREE.Vector3): RGB => (Math.abs(n.x) > 0.55 ? seam : glove);
  for (let k = 0; k < 4; k++) {
    // k = 0 食指（靠拇指一侧）… 3 小指。
    const x = (1.5 - k) * 0.018 * thumb;
    const len = [1, 1.02, 1, 0.94][k];
    const a0 = 0.32;
    const a1 = a0 + 3.45 * len * (1 - 0.62 * open);
    const n = 7;
    const pts: THREE.Vector3[] = [V(x, bodyY, -0.014)];
    const rad: number[] = [0.0105];
    for (let i = 0; i <= n; i++) {
      const a = a0 + ((a1 - a0) * i) / n;
      const r = 0.0098 - (i / n) * 0.0018;
      const rho = T + r + FINGER_GAP + open * 0.016 * (i / n);
      pts.push(V(x, Math.cos(a) * rho, Math.sin(a) * rho));
      rad.push(r);
      probes.push({ p: pts[pts.length - 1].clone(), r, part: 'finger', id: k });
    }
    acc.geo(sweep(pts, rad, fs, V(0, 1, 0), false, true), fingerCol);
    acc.geo(new THREE.SphereGeometry(rad[rad.length - 1], fs, 4), glove, mat(pts[pts.length - 1]));
    const ap = 0.62;
    const rp = T + 0.0098 * 2 + FINGER_GAP + 0.0035;
    // 指节护垫加宽到和指间距一样（四块连成一条，像参考里一整条指节护片）。
    acc.geo(new THREE.BoxGeometry(0.0178, 0.007, 0.014), pad, mat(V(x, Math.cos(ap) * rp, Math.sin(ap) * rp), new THREE.Quaternion().setFromEuler(new THREE.Euler(ap, 0, 0))));
  }
  // 拇指：从掌侧出来，压在轮圈内侧、朝车手的那一面（指腹离管面约 1 mm）。
  {
    const sx = thumb;
    const o = open * 0.016;
    const p = [V(sx * 0.026, T + 0.012, -0.04), V(sx * 0.042, T - 0.008 + o * 0.3, -0.036 - o * 0.5), V(sx * 0.052, -0.0015 + o * 0.4, -0.0335 - o), V(sx * 0.058, -0.0135 + o * 0.5, -0.0295 - o * 1.3)];
    const r = [0.013, 0.0115, 0.0105, 0.0095];
    acc.geo(sweep(p, r, fs, V(0, 1, 0), false, true), glove);
    acc.geo(new THREE.SphereGeometry(0.0095, fs, 4), glove, mat(p[3]));
    for (let i = 1; i < p.length; i++) probes.push({ p: p[i].clone(), r: r[i], part: 'thumb', id: i });
  }
  // 长护腕 + 魔术贴（一圈深色，带一道红）。
  {
    const zs = [-0.062, -0.086, -0.087, -0.106, -0.107, -0.132];
    const path = zs.map((z) => V(0, bodyY + (-0.062 - z) * 0.05, z));
    const radii = [0.036, 0.042, 0.0435, 0.045, 0.044, 0.046];
    acc.geo(
      sweep(path, radii, Math.round(16 * detail), V(0, 1, 0), false, false),
      (_p, _n, uv) => {
        const a = uv.y;
        if (a > 0.0245 && a < 0.0445) return Math.abs(uv.x - 0.5) > 0.38 ? coral : dark;
        return glove;
      },
      undefined,
      0,
      true,
    );
    for (let i = 0; i < path.length; i += 2) probes.push({ p: path[i].clone(), r: radii[i] * 0.9, part: 'cuff', id: i });
  }
  const geo = acc.build();
  bendToRim(geo, probes, grip);
  const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, 0.5, V_WHITE);
  return { geo, probes };
}

/**
 * 把手套沿轮圈弯过去：手的局部 x 是握点处轮圈的切线，离握点 x 米的点绕方向盘中心转 x / R 弧度，
 * 径向、轴向的距离不变。这样整只手的截面都正对着它下面那一段轮圈。
 */
function bendToRim(geo: THREE.BufferGeometry, probes: GloveProbe[], g: GripSpec): void {
  // 手的局部坐标里：径向朝外 r = (0, cos β, sin β)，轮盘法线（朝仪表台）a = (0, −sin β, cos β)。
  const cb = Math.cos(g.beta);
  const sb = Math.sin(g.beta);
  const R = g.rimR;
  const bend = (p: THREE.Vector3, isNormal: boolean, x0: number): void => {
    const rr = p.y * cb + p.z * sb;
    const aa = -p.y * sb + p.z * cb;
    const th = x0 / R;
    const c = Math.cos(th);
    const s = Math.sin(th);
    let x: number;
    let r: number;
    if (isNormal) {
      // 法线只转方向。
      x = p.x * c + rr * s;
      r = -p.x * s + rr * c;
    } else {
      // 点：以方向盘中心（−R r）为圆心转。
      const rad = R + rr;
      x = rad * s;
      r = rad * c - R;
    }
    p.set(x, r * cb - aa * sb, r * sb + aa * cb);
  };
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const nor = geo.getAttribute('normal') as THREE.BufferAttribute;
  const p = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    const x0 = p.x;
    bend(p, false, x0);
    pos.setXYZ(i, p.x, p.y, p.z);
    p.fromBufferAttribute(nor, i);
    bend(p, true, x0);
    nor.setXYZ(i, p.x, p.y, p.z);
  }
  for (const pr of probes) bend(pr.p, false, pr.p.x);
}

/** 手套张开程度的几份预先造好的形状（相邻两份之间手指转过的角度小，线性插值不会缩进轮圈）。 */
const OPEN_STEPS = [0, 0.2, 0.4, 0.6, 0.8, 1];
function openSpan(open: number): [number, number, number] {
  const x = Math.min(1, Math.max(0, open)) * (OPEN_STEPS.length - 1);
  const i0 = Math.min(OPEN_STEPS.length - 2, Math.floor(x));
  return [i0, i0 + 1, x - i0];
}

const _t = new THREE.Vector3();
const _n = new THREE.Vector3();
const _b = new THREE.Vector3();
const _q = new THREE.Vector3();
const _o = new THREE.Vector3();
const _m4 = new THREE.Matrix4();
const _nm = new THREE.Matrix3();
const _one = new THREE.Vector3(1, 1, 1);

interface ArmSlot {
  side: number;
  /** 这条胳膊在顶点缓冲里的起点（袖子）和手套的起点。 */
  sleeve0: number;
  glove0: number;
  gloveSrc: THREE.BufferGeometry;
  /** 张开程度 OPEN_STEPS 各一份（换挡时在相邻两份之间插值：直接从握紧插到张开，中间的手指会缩进轮圈里）。 */
  stages: { geo: THREE.BufferGeometry; probes: GloveProbe[] }[];
  probes: GloveProbe[];
  open: number;
  /** 最近一次 setArm 的手的矩阵、袖子中心线和半径（穿模检查用）。 */
  hand: THREE.Matrix4;
  sleevePath: THREE.Vector3[];
  sleeveRadii: number[];
}

export class CockpitArms {
  /** 手的局部坐标里腕的位置（在长护腕里面，手掌 / 手背后面）。随轮圈管半径变。 */
  readonly wrist: THREE.Vector3;
  readonly mesh: THREE.Mesh;
  private readonly geo = new THREE.BufferGeometry();
  private readonly mat: THREE.MeshStandardMaterial;
  private readonly tex: THREE.CanvasTexture;
  private readonly pos: Float32Array;
  private readonly nor: Float32Array;
  private readonly slots: ArmSlot[] = [];
  private readonly sides: number;
  private readonly rings = N_UP + N_ELBOW + N_FORE + N_CUFF;
  readonly triangles: number;

  constructor(o: CockpitArmsOpts) {
    const detail = o.detail ?? 1;
    this.sides = Math.max(10, Math.round(SIDES_HI * detail));
    const teal = lin(o.teal);
    const coral = lin(o.coral);
    // 拇指在沿轮圈向上的一侧：左手（side=+1）在 −x，右手在 +x（见 CockpitRig 的 wheelHandBasis）。
    this.wrist = new THREE.Vector3(0, o.grip.rimT + 0.0215, -0.09);
    const built = [buildGloveGeo(-1, teal, coral, detail, o.grip), buildGloveGeo(1, teal, coral, detail, o.grip)];
    const stages = [-1, 1].map((th, a) => OPEN_STEPS.map((k) => (k === 0 ? built[a] : buildGloveGeo(th, teal, coral, detail, o.grip, k))));
    const gloves = built.map((b) => b.geo);
    const ringV = (this.sides + 1) * this.rings;
    const gloveV = gloves[0].getAttribute('position').count;
    const total = 2 * ringV + gloves[0].getAttribute('position').count + gloves[1].getAttribute('position').count;
    this.pos = new Float32Array(total * 3);
    this.nor = new Float32Array(total * 3);
    const col = new Float32Array(total * 3).fill(1);
    const uv = new Float32Array(total * 2);
    const idx: number[] = [];
    let v = 0;
    for (let a = 0; a < 2; a++) {
      const side = a === 0 ? 1 : -1;
      const sleeve0 = v;
      // 袖子：环 r 的 v 坐标（贴图区域）。
      for (let r = 0; r < this.rings; r++) {
        const inCuff = r >= this.rings - N_CUFF;
        const vv = inCuff ? V_CUFF0 + ((r - (this.rings - N_CUFF)) / (N_CUFF - 1)) * (V_CUFF1 - V_CUFF0) : V_SLEEVE0 + (r / (this.rings - N_CUFF - 1)) * (V_SLEEVE1 - V_SLEEVE0);
        for (let s = 0; s <= this.sides; s++) {
          uv[v * 2] = s / this.sides;
          uv[v * 2 + 1] = 1 - vv; // CanvasTexture 默认 flipY
          v++;
        }
      }
      const row = this.sides + 1;
      for (let r = 0; r < this.rings - 1; r++) {
        // 袖子和袖口之间是同一位置的两环（贴图区不同），不连面。
        if (r === this.rings - N_CUFF - 1) continue;
        for (let s = 0; s < this.sides; s++) {
          const i0 = sleeve0 + r * row + s;
          idx.push(i0, i0 + 1, i0 + row, i0 + 1, i0 + row + 1, i0 + row);
        }
      }
      const glove0 = v;
      const gsrc = gloves[a];
      const gc = gsrc.getAttribute('color') as THREE.BufferAttribute;
      for (let i = 0; i < gloveV; i++) {
        col[(v + i) * 3] = gc.getX(i);
        col[(v + i) * 3 + 1] = gc.getY(i);
        col[(v + i) * 3 + 2] = gc.getZ(i);
        uv[(v + i) * 2] = 0.5;
        uv[(v + i) * 2 + 1] = 1 - V_WHITE;
        idx.push(v + i);
      }
      v += gloveV;
      this.slots.push({ side, sleeve0, glove0, gloveSrc: gsrc, stages: stages[a], probes: built[a].probes, open: 0, hand: new THREE.Matrix4(), sleevePath: [], sleeveRadii: [] });
    }
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('normal', new THREE.BufferAttribute(this.nor, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    this.geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    this.geo.setIndex(idx);
    this.triangles = idx.length / 3;
    this.tex = makeArmTex(o.teal, o.coral);
    this.mat = new THREE.MeshStandardMaterial({ map: this.tex, vertexColors: true, roughness: 0.86, metalness: 0.0 });
    this.mesh = new THREE.Mesh(this.geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = true;
  }

  /**
   * 摆一条胳膊（i = 0 左、1 右），全部在 CockpitRig 的局部坐标里。
   * elbow 是 IK 解出来的肘点，wrist 一般是 hand ⊕ wrist。
   */
  setArm(i: number, shoulder: THREE.Vector3, elbow: THREE.Vector3, wrist: THREE.Vector3, hand: THREE.Vector3, handQ: THREE.Quaternion, open = 0): void {
    const sl = this.slots[i];
    sl.open = open;
    const side = sl.side;
    // 路径：肩 → 肘（圆弧）→ 腕，再往手套里伸一点（袖口）。
    const path = bentPath(shoulder, elbow, wrist, N_UP, N_FORE - 1, 0.075);
    // bentPath 给出 N_UP + 5 + N_FORE 个点。
    _t.subVectors(wrist, elbow).normalize();
    const cuffA = wrist.clone().addScaledVector(_t, -0.035);
    const cuffB = wrist.clone().addScaledVector(_t, 0.02);
    // 半径：上臂粗、肘细、前臂鼓一点、腕细；袖口略鼓。
    const nMain = path.length;
    const radius = (k: number): number => {
      const t = k / (nMain - 1);
      if (t < 0.4) return 0.064 - t * 0.02;
      if (t < 0.52) return 0.056 - (t - 0.4) * 0.05;
      if (t < 0.7) return 0.05 + Math.sin(((t - 0.52) / 0.18) * Math.PI * 0.5) * 0.006;
      return 0.056 - ((t - 0.7) / 0.3) * 0.014;
    };
    // 外侧（条纹）方向：朝外、朝上。
    _q.set(side * 0.35, 1, -0.2).normalize();
    const all = [...path, cuffA, wrist.clone().lerp(cuffB, 0.4), cuffB];
    const radii = [...path.map((_, k) => radius(k)), 0.046, 0.047, 0.046];
    // 褶皱：肘弯内侧和前臂靠腕处布料堆起来（只在背着条纹的一侧，幅度几毫米）。
    const folds = all.map((_, k) => {
      const t = k / (nMain - 1);
      if (k >= nMain) return 0;
      const elbowZone = Math.exp(-((t - 0.46) * (t - 0.46)) / 0.006);
      const wristZone = t > 0.8 ? (t - 0.8) * 2.5 : 0;
      return (elbowZone * 0.09 + wristZone * 0.05) * (k % 2 === 0 ? 1 : -0.6);
    });
    this.writeTube(sl.sleeve0, all, radii, _q, folds);
    sl.sleevePath = all;
    sl.sleeveRadii = radii;
    // 手套。
    _m4.compose(hand, handQ, _one);
    sl.hand.copy(_m4);
    _nm.getNormalMatrix(_m4);
    const [i0, i1, t] = openSpan(open);
    const sp = sl.stages[i0].geo.getAttribute('position') as THREE.BufferAttribute;
    const sn = sl.stages[i0].geo.getAttribute('normal') as THREE.BufferAttribute;
    const op = sl.stages[i1].geo.getAttribute('position') as THREE.BufferAttribute;
    const on = sl.stages[i1].geo.getAttribute('normal') as THREE.BufferAttribute;
    for (let k = 0; k < sp.count; k++) {
      _b.fromBufferAttribute(sp, k);
      if (t > 0) _b.lerp(_o.fromBufferAttribute(op, k), t);
      _b.applyMatrix4(_m4);
      const o = (sl.glove0 + k) * 3;
      this.pos[o] = _b.x;
      this.pos[o + 1] = _b.y;
      this.pos[o + 2] = _b.z;
      _b.fromBufferAttribute(sn, k);
      if (t > 0) _b.lerp(_o.fromBufferAttribute(on, k), t);
      _b.applyMatrix3(_nm).normalize();
      this.nor[o] = _b.x;
      this.nor[o + 1] = _b.y;
      this.nor[o + 2] = _b.z;
    }
  }

  /**
   * 穿模检查用：第 i 条胳膊的手套探针球（CockpitRig 局部坐标）和袖子中心线 / 半径。
   * 袖子最后三个点是袖口（伸进手套护腕里），检查时可以按需跳过。
   */
  probe(i: number): { glove: GloveProbe[]; sleeve: THREE.Vector3[]; radii: number[] } {
    const sl = this.slots[i];
    return {
      glove: sl.probes.map((p, k) => {
        const [i0, i1, t] = openSpan(sl.open);
        return { ...p, p: sl.stages[i0].probes[k].p.clone().lerp(sl.stages[i1].probes[k].p, t).applyMatrix4(sl.hand) };
      }),
      sleeve: sl.sleevePath.map((p) => p.clone()),
      radii: sl.sleeveRadii.slice(),
    };
  }

  commit(): void {
    (this.geo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.getAttribute('normal') as THREE.BufferAttribute).needsUpdate = true;
  }

  private writeTube(start: number, path: THREE.Vector3[], radii: number[], up: THREE.Vector3, folds: number[]): void {
    const n = path.length;
    const sides = this.sides;
    // 平行移动标架。
    const tan = (i: number, out: THREE.Vector3): THREE.Vector3 => out.subVectors(path[Math.min(n - 1, i + 1)], path[Math.max(0, i - 1)]).normalize();
    tan(0, _t);
    _n.copy(up).addScaledVector(_t, -up.dot(_t));
    if (_n.lengthSq() < 1e-8) _n.set(0, 1, 0).addScaledVector(_t, -_t.y);
    _n.normalize();
    for (let i = 0; i < n && i < this.rings; i++) {
      tan(i, _t);
      if (_t.lengthSq() < 0.5) _t.set(0, 0, 1);
      _n.addScaledVector(_t, -_n.dot(_t)).normalize();
      _b.crossVectors(_t, _n).normalize();
      const r = radii[i];
      const p = path[i];
      for (let s = 0; s <= sides; s++) {
        const th = (s / sides) * Math.PI * 2;
        const c = Math.cos(th);
        const sn = Math.sin(th);
        const nx = _n.x * c + _b.x * sn;
        const ny = _n.y * c + _b.y * sn;
        const nz = _n.z * c + _b.z * sn;
        const o = (start + i * (sides + 1) + s) * 3;
        // 褶皱只在条纹对面（c < 0）。
        const rr = r * (1 + folds[i] * Math.max(0, -c));
        this.pos[o] = p.x + nx * rr;
        this.pos[o + 1] = p.y + ny * rr;
        this.pos[o + 2] = p.z + nz * rr;
        this.nor[o] = nx;
        this.nor[o + 1] = ny;
        this.nor[o + 2] = nz;
      }
    }
  }

  dispose(): void {
    for (const sl of this.slots) {
      for (const st of sl.stages) st.geo.dispose();
    }
    this.geo.dispose();
    this.mat.dispose();
    this.tex.dispose();
  }
}
