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
 * 腕在 (0, 0.026, −0.085)。用 `CockpitArms.WRIST` 取。
 */
import * as THREE from 'three';
import { Acc, V, bentPath, lin, mat, sweep, type RGB } from './geom';

export interface CockpitArmsOpts {
  teal: number;
  coral: number;
  /** 质量：1 = 高（默认），0.6 左右 = 低档（截面边数少一些）。 */
  detail?: number;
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

/**
 * 一只手套（手的局部坐标，见文件头）。thumb = 拇指在 +x 还是 −x 一侧。
 * 返回顶点色几何体（uv 都指向贴图里的纯白区）。
 */
export function buildGloveGeo(thumb: number, teal: RGB, coral: RGB, detail = 1): THREE.BufferGeometry {
  const acc = new Acc();
  const black /* 手套主体：按参考帧改成白色（变量名沿用） */: RGB = lin(0xe6e9ee);
  const suede: RGB = lin(0x3a3f49);
  const white: RGB = lin(0x1d2026);
  const pad: RGB = lin(0x3a3f49);
  const fs = Math.max(5, Math.round(8 * detail));
  // 掌和手背：一块圆角的体，从腕到指节。
  {
    const g = new THREE.CapsuleGeometry(0.03, 0.05, 3, Math.round(12 * detail));
    g.rotateX(Math.PI / 2);
    g.scale(1.45, 0.62, 1);
    acc.geo(g, (_p, n) => (n.y < -0.4 ? suede : black), mat(V(0, 0.03, -0.036)));
  }
  // 手背护片：白色微拱的壳，一道强调色斜条。
  {
    const g = new THREE.SphereGeometry(0.05, Math.round(14 * detail), 5, 0, Math.PI * 2, 0, 0.75);
    g.scale(0.85, 0.32, 0.9);
    acc.geo(g, white, mat(V(0, 0.034, -0.04)));
    // 护片上一道强调色斜条（贴在壳面上的薄片）。
    acc.geo(new THREE.BoxGeometry(0.009, 0.004, 0.07), teal, mat(V(0, 0.05, -0.04), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0.55, 0))));
  }
  // 指节护垫 + 四根手指（三节，绕着原点处的轮圈卷起来）。
  const R = 0.031;
  for (let k = 0; k < 4; k++) {
    // k = 0 食指（靠拇指一侧）… 3 小指。
    const x = (1.5 - k) * 0.0205 * thumb;
    const len = [0.96, 1, 0.96, 0.84][k];
    acc.geo(new THREE.BoxGeometry(0.016, 0.008, 0.014), pad, mat(V(x, 0.047, 0.004), new THREE.Quaternion().setFromEuler(new THREE.Euler(0.5, 0, 0))));
    const pts: THREE.Vector3[] = [];
    const rad: number[] = [];
    const a0 = 0.5;
    const a1 = 0.5 + 3.0 * len;
    const n = 7;
    pts.push(V(x, 0.038, -0.012));
    rad.push(0.0105);
    for (let i = 0; i <= n; i++) {
      const a = a0 + ((a1 - a0) * i) / n;
      pts.push(V(x, Math.cos(a) * R, Math.sin(a) * R));
      rad.push(0.0098 - (i / n) * 0.0018);
    }
    acc.geo(sweep(pts, rad, fs, V(0, 1, 0), false, true), black);
    // 指尖收圆。
    acc.geo(new THREE.SphereGeometry(rad[rad.length - 1], fs, 4), black, mat(pts[pts.length - 1]));
  }
  // 拇指：从掌侧出来，压在轮圈内侧、沿轮圈方向。
  {
    const sx = thumb;
    const p = [V(sx * 0.03, 0.018, -0.045), V(sx * 0.045, 0.006, -0.025), V(sx * 0.052, -0.012, -0.004), V(sx * 0.054, -0.024, 0.016)];
    acc.geo(sweep(p, [0.013, 0.0115, 0.0105, 0.0095], fs, V(0, 1, 0), false, true), black);
    acc.geo(new THREE.SphereGeometry(0.0095, fs, 4), black, mat(p[3]));
  }
  // 长护腕 + 魔术贴（一圈白，带一道红）。
  {
    // 环正好落在魔术贴的上下沿，按沿长度的 uv 分色，边缘干净。
    const zs = [-0.066, -0.09, -0.091, -0.11, -0.111, -0.136];
    const path = zs.map((z) => V(0, 0.026 + (-0.066 - z) * 0.05, z));
    const radii = [0.038, 0.044, 0.0455, 0.047, 0.046, 0.048];
    acc.geo(
      sweep(path, radii, Math.round(16 * detail), V(0, 1, 0), false, false),
      (_p, _n, uv) => {
        const a = uv.y;
        if (a > 0.0245 && a < 0.0445) return Math.abs(uv.x - 0.5) > 0.38 ? coral : white;
        return black;
      },
      undefined,
      0,
      true,
    );
  }
  const geo = acc.build();
  const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, 0.5, V_WHITE);
  return geo;
}

const _t = new THREE.Vector3();
const _n = new THREE.Vector3();
const _b = new THREE.Vector3();
const _q = new THREE.Vector3();
const _m4 = new THREE.Matrix4();
const _nm = new THREE.Matrix3();
const _one = new THREE.Vector3(1, 1, 1);

interface ArmSlot {
  side: number;
  /** 这条胳膊在顶点缓冲里的起点（袖子）和手套的起点。 */
  sleeve0: number;
  glove0: number;
  gloveSrc: THREE.BufferGeometry;
}

export class CockpitArms {
  /** 手的局部坐标里腕的位置。 */
  static readonly WRIST = new THREE.Vector3(0, 0.026, -0.085);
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
    const gloves = [buildGloveGeo(-1, teal, coral, detail), buildGloveGeo(1, teal, coral, detail)];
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
      this.slots.push({ side, sleeve0, glove0, gloveSrc: gsrc });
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
   * elbow 是 IK 解出来的肘点，wrist 一般是 hand ⊕ WRIST。
   */
  setArm(i: number, shoulder: THREE.Vector3, elbow: THREE.Vector3, wrist: THREE.Vector3, hand: THREE.Vector3, handQ: THREE.Quaternion): void {
    const sl = this.slots[i];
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
    // 手套。
    _m4.compose(hand, handQ, _one);
    _nm.getNormalMatrix(_m4);
    const sp = sl.gloveSrc.getAttribute('position') as THREE.BufferAttribute;
    const sn = sl.gloveSrc.getAttribute('normal') as THREE.BufferAttribute;
    for (let k = 0; k < sp.count; k++) {
      _b.fromBufferAttribute(sp, k).applyMatrix4(_m4);
      const o = (sl.glove0 + k) * 3;
      this.pos[o] = _b.x;
      this.pos[o + 1] = _b.y;
      this.pos[o + 2] = _b.z;
      _b.fromBufferAttribute(sn, k).applyMatrix3(_nm).normalize();
      this.nor[o] = _b.x;
      this.nor[o + 1] = _b.y;
      this.nor[o + 2] = _b.z;
    }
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
    this.geo.dispose();
    this.mat.dispose();
    this.tex.dispose();
  }
}
