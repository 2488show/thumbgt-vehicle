/**
 * 物品包的贴图图集：所有路边物品共用一张 1024×1024 的颜色图、一张发光图、一张粗糙度/金属度图，
 * 所以全部物品只用一个 MeshStandardMaterial（顶点色 × 贴图），每种物品一个实例化网格 = 一次绘制。
 *
 * 图集按 128 px 的格子划分（8 × 8）。纯色部件用 WHITE / METAL 等格子的中心，颜色由顶点色给；
 * 有图案的部件（警示带、标志牌、木板墙、窗、横幅）把自己的 uv 映射进对应格子。
 * 图集全部代码生成；木头部分另外叠外部贴图 wood_planks（public/assets/tex，经 vis/tex.ts 加载，见 getPropMaterial）。
 */
import * as THREE from 'three';
import { onQualityChange, visQuality, type VisQuality } from '../quality';
import { onTexReady } from '../tex';
import { applyCloudShadow } from '../look/cloudShadow';

const S = 1024;
const C = 128;

export type UvRect = readonly [number, number, number, number];

/** 画布像素矩形 → uv 矩形 [u0, v0, u1, v1]（画布上边是 v = 1）。inset：向内缩几个像素防止相邻格子渗色。 */
const rect = (x: number, y: number, w: number, h: number, inset = 3): UvRect => [
  (x + inset) / S,
  1 - (y + h - inset) / S,
  (x + w - inset) / S,
  1 - (y + inset) / S,
];
const cell = (cx: number, cy: number, w = 1, h = 1, inset = 3): UvRect => rect(cx * C, cy * C, w * C, h * C, inset);

/** 图集里的各个区域。 */
export const UV = {
  white: cell(0, 0, 1, 1, 40),
  metal: cell(1, 0, 1, 1, 40),
  glow: cell(2, 0, 1, 1, 40),
  window: cell(3, 0),
  windowDim: cell(4, 0),
  stone: cell(5, 0),
  bark: cell(6, 0),
  endgrain: cell(7, 0),
  plankV: cell(0, 1),
  logWall: cell(1, 1),
  roofSnow: cell(2, 1),
  door: cell(3, 1),
  reflector: cell(4, 1, 1, 1, 40),
  snow: cell(5, 1, 1, 1, 30),
  shingle: cell(6, 1),
  paintedMetal: cell(7, 1, 1, 1, 40),
  /** 红白警示带：一整行 512×64（u 沿带子方向）。 */
  tape: rect(0, 2 * C, 4 * C, C / 2, 2),
  flag: cell(4, 2),
  checker: cell(5, 2),
  hazard: cell(6, 2),
  /** 黑底黄箭头弯道牌，箭头朝右。 */
  chevron: cell(0, 3),
  /** 里程牌 1–4 公里。 */
  km: [cell(0, 6), cell(1, 6), cell(2, 6), cell(3, 6)] as UvRect[],
  /** 未用（原里程牌位置）。 */
  spare: cell(1, 3),
  spectator: cell(2, 3),
  stage: cell(3, 3),
  caution: cell(4, 3),
  /** 村名牌，两格宽。 */
  village: cell(5, 3, 2, 1),
  /** 终点门架横幅正面（四格宽一格高），背面。 */
  bannerFront: cell(0, 4, 4, 1),
  bannerBack: cell(4, 4, 4, 1),
  /** 跳台 / 坡顶 / 搓板警示牌。 */
  jump: cell(0, 5),
  crest: cell(1, 5),
  wash: cell(2, 5),
  /** 跳台木板面。 */
  planks: cell(3, 5),
  /**
   * 木头（外部贴图 wood_planks，见 getPropMaterial）：图集里是白色（顶点色给木色），贴图到了以后着色器按世界坐标
   * 平铺木纹。woodV = 木纹竖向（立柱、木桩、山墙），woodH = 木纹沿模型 x 轴（横木、栏杆、屋檐板，x 是沿路方向）。
   */
  woodV: cell(4, 5, 1, 1, 40),
  woodH: cell(5, 5, 1, 1, 40),
  /** 路灯光晕（径向渐变，给 Points 用的单独贴图见 getHaloTex）。 */
} as const;

type Ctx = CanvasRenderingContext2D;

const FONT = '"Noto Sans CJK SC","PingFang SC","HarmonyOS Sans SC","Microsoft YaHei","Heiti SC",sans-serif';

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** 在一个格子里画字。 */
function text(g: Ctx, t: string, x: number, y: number, size: number, fill: string, weight = 900): void {
  g.font = `${weight} ${size}px ${FONT}`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = fill;
  g.fillText(t, x, y);
}

/** 圆角矩形路径。 */
function rr(g: Ctx, x: number, y: number, w: number, h: number, r: number): void {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

/** 木纹：竖向木板（墙板）。 */
function planks(g: Ctx, x: number, y: number, w: number, h: number, n: number, base: [number, number, number], vertical: boolean, rand: () => number): void {
  const step = (vertical ? w : h) / n;
  for (let k = 0; k < n; k++) {
    const sh = 0.86 + rand() * 0.24;
    g.fillStyle = `rgb(${Math.round(base[0] * sh)},${Math.round(base[1] * sh)},${Math.round(base[2] * sh)})`;
    if (vertical) g.fillRect(x + k * step, y, step, h);
    else g.fillRect(x, y + k * step, w, step);
    // 木纹细线
    g.strokeStyle = 'rgba(40,25,15,0.18)';
    g.lineWidth = 1;
    for (let l = 0; l < 4; l++) {
      g.beginPath();
      if (vertical) {
        const xx = x + k * step + 3 + rand() * (step - 6);
        g.moveTo(xx, y);
        g.bezierCurveTo(xx + (rand() - 0.5) * 4, y + h * 0.3, xx + (rand() - 0.5) * 4, y + h * 0.7, xx, y + h);
      } else {
        const yy = y + k * step + 3 + rand() * (step - 6);
        g.moveTo(x, yy);
        g.bezierCurveTo(x + w * 0.3, yy + (rand() - 0.5) * 4, x + w * 0.7, yy + (rand() - 0.5) * 4, x + w, yy);
      }
      g.stroke();
    }
    // 板缝
    g.fillStyle = 'rgba(30,18,10,0.55)';
    if (vertical) g.fillRect(x + k * step, y, 2, h);
    else g.fillRect(x, y + k * step, w, 2);
  }
}

interface AtlasSet {
  map: THREE.CanvasTexture;
  emissiveMap: THREE.CanvasTexture;
  rmMap: THREE.CanvasTexture;
}
let atlas: AtlasSet | null = null;

function buildAtlas(): AtlasSet {
  const mk = (): [HTMLCanvasElement, Ctx] => {
    const cv = document.createElement('canvas');
    cv.width = S;
    cv.height = S;
    return [cv, cv.getContext('2d') as Ctx];
  };
  const [cv, g] = mk();
  const [ce, e] = mk();
  const [cr, r] = mk();
  const rand = lcg(777);
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, S, S);
  e.fillStyle = '#000000';
  e.fillRect(0, 0, S, S);
  // 粗糙度/金属度图：G = 粗糙度，B = 金属度。默认粗糙 0.85、非金属。
  r.fillStyle = 'rgb(0,217,0)';
  r.fillRect(0, 0, S, S);
  const rm = (cx: number, cy: number, w: number, h: number, rough: number, metal: number): void => {
    r.fillStyle = `rgb(0,${Math.round(rough * 255)},${Math.round(metal * 255)})`;
    r.fillRect(cx * C, cy * C, w * C, h * C);
  };
  const at = (cx: number, cy: number): [number, number] => [cx * C, cy * C];

  // ── 第 0 行 ──
  // metal：镀锌钢，略带斑驳
  {
    const [x, y] = at(1, 0);
    g.fillStyle = '#e4e7ea';
    g.fillRect(x, y, C, C);
    rm(1, 0, 1, 1, 0.38, 0.75);
  }
  // glow：暖黄灯泡
  {
    const [x, y] = at(2, 0);
    g.fillStyle = '#fff1c8';
    g.fillRect(x, y, C, C);
    e.fillStyle = '#ffc866';
    e.fillRect(x, y, C, C);
    rm(2, 0, 1, 1, 0.3, 0);
  }
  // window：暖光窗，十字窗棂，下半有窗帘的影子
  const windowCell = (cx: number, bright: number): void => {
    const [x, y] = at(cx, 0);
    g.fillStyle = '#3a2a1e';
    g.fillRect(x, y, C, C);
    const grad = g.createLinearGradient(x, y, x, y + C);
    grad.addColorStop(0, '#ffe6a6');
    grad.addColorStop(1, '#ffb851');
    g.fillStyle = grad;
    g.fillRect(x + 12, y + 12, C - 24, C - 24);
    // 窗帘
    g.fillStyle = 'rgba(190,90,40,0.55)';
    g.fillRect(x + 12, y + 12, 18, C - 24);
    g.fillRect(x + C - 30, y + 12, 18, C - 24);
    g.fillStyle = '#3a2a1e';
    g.fillRect(x + C / 2 - 4, y + 12, 8, C - 24);
    g.fillRect(x + 12, y + C / 2 - 4, C - 24, 8);
    const eg = e.createLinearGradient(x, y, x, y + C);
    eg.addColorStop(0, `rgba(255,214,140,${bright})`);
    eg.addColorStop(1, `rgba(255,170,70,${bright})`);
    e.fillStyle = eg;
    e.fillRect(x + 12, y + 12, C - 24, C - 24);
    e.fillStyle = '#000';
    e.fillRect(x + C / 2 - 4, y + 12, 8, C - 24);
    e.fillRect(x + 12, y + C / 2 - 4, C - 24, 8);
    rm(cx, 0, 1, 1, 0.25, 0);
  };
  windowCell(3, 1);
  windowCell(4, 0.75); // 暗一点的窗：线性约 0.5 × 3.2 ≈ HDR 1.6
  // stone：干砌石墙
  {
    const [x, y] = at(5, 0);
    g.fillStyle = '#6d665d';
    g.fillRect(x, y, C, C);
    let yy = y;
    while (yy < y + C) {
      const h = 16 + rand() * 12;
      let xx = x - rand() * 20;
      while (xx < x + C) {
        const w = 22 + rand() * 26;
        const sh = 0.75 + rand() * 0.4;
        g.fillStyle = `rgb(${Math.round(150 * sh)},${Math.round(143 * sh)},${Math.round(132 * sh)})`;
        rr(g, xx + 2, yy + 2, w - 4, h - 4, 4);
        g.fill();
        xx += w;
      }
      yy += h;
    }
  }
  // bark：树皮（原木侧面）
  {
    const [x, y] = at(6, 0);
    g.fillStyle = '#5a4130';
    g.fillRect(x, y, C, C);
    for (let k = 0; k < 60; k++) {
      const xx = x + rand() * C;
      g.fillStyle = rand() > 0.5 ? 'rgba(35,24,16,0.5)' : 'rgba(120,95,70,0.35)';
      g.fillRect(xx, y, 2 + rand() * 4, C);
    }
  }
  // endgrain：年轮
  {
    const [x, y] = at(7, 0);
    g.fillStyle = '#5a4130';
    g.fillRect(x, y, C, C);
    const cx = x + C / 2;
    const cy = y + C / 2;
    g.fillStyle = '#d7b07a';
    g.beginPath();
    g.arc(cx, cy, C / 2 - 8, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = 'rgba(150,100,55,0.6)';
    g.lineWidth = 2;
    for (let k = 6; k < C / 2 - 10; k += 7) {
      g.beginPath();
      g.arc(cx + (rand() - 0.5) * 2, cy + (rand() - 0.5) * 2, k, 0, Math.PI * 2);
      g.stroke();
    }
  }

  // ── 第 1 行 ──
  {
    const [x, y] = at(0, 1);
    planks(g, x, y, C, C, 6, [255, 255, 255], true, rand); // 竖板（顶点色给木色）
  }
  {
    // 原木墙：横向圆木，上下有阴影
    const [x, y] = at(1, 1);
    const n = 5;
    const h = C / n;
    for (let k = 0; k < n; k++) {
      const grad = g.createLinearGradient(0, y + k * h, 0, y + (k + 1) * h);
      grad.addColorStop(0, '#9a9a9a');
      grad.addColorStop(0.25, '#ffffff');
      grad.addColorStop(0.7, '#e2e2e2');
      grad.addColorStop(1, '#6a6a6a');
      g.fillStyle = grad;
      g.fillRect(x, y + k * h, C, h);
    }
  }
  {
    // 积雪屋顶：白，带一点蓝色的起伏
    const [x, y] = at(2, 1);
    g.fillStyle = '#f2f6fb';
    g.fillRect(x, y, C, C);
    for (let k = 0; k < 40; k++) {
      g.fillStyle = 'rgba(160,185,220,0.18)';
      g.beginPath();
      g.ellipse(x + rand() * C, y + rand() * C, 8 + rand() * 16, 3 + rand() * 4, 0, 0, Math.PI * 2);
      g.fill();
    }
    rm(2, 1, 1, 1, 0.7, 0);
  }
  {
    // 门：深色木门，小窗
    const [x, y] = at(3, 1);
    planks(g, x, y, C, C, 4, [110, 72, 46], true, rand);
    g.fillStyle = '#ffcf7a';
    g.fillRect(x + 40, y + 18, 48, 26);
    e.fillStyle = 'rgba(255,190,90,0.8)';
    e.fillRect(x + 40, y + 18, 48, 26);
    g.fillStyle = '#d8b25a';
    g.beginPath();
    g.arc(x + 100, y + 72, 5, 0, Math.PI * 2);
    g.fill();
  }
  {
    // 反光片：红色，略发光（逆反射）
    const [x, y] = at(4, 1);
    g.fillStyle = '#e0261c';
    g.fillRect(x, y, C, C);
    e.fillStyle = 'rgb(64,5,3)'; // 发光强度提到 3.2 后按线性亮度减半，和原来（#5a0a06 × 1.6）一样亮
    e.fillRect(x, y, C, C);
    rm(4, 1, 1, 1, 0.25, 0.1);
  }
  {
    const [x, y] = at(5, 1);
    g.fillStyle = '#eef3fa';
    g.fillRect(x, y, C, C);
    rm(5, 1, 1, 1, 0.65, 0);
  }
  {
    // 木瓦屋顶（没有雪的地方）
    const [x, y] = at(6, 1);
    g.fillStyle = '#ffffff';
    g.fillRect(x, y, C, C);
    for (let row = 0; row < 8; row++) {
      for (let k = -1; k < 8; k++) {
        const sh = 0.75 + rand() * 0.25;
        g.fillStyle = `rgb(${Math.round(255 * sh)},${Math.round(255 * sh)},${Math.round(255 * sh)})`;
        g.fillRect(x + k * 18 + (row % 2) * 9, y + row * 16, 17, 15);
      }
    }
  }
  {
    // 喷漆金属（桥、门架、灯杆）：粗糙一点的金属
    rm(7, 1, 1, 1, 0.55, 0.45);
  }

  // ── 第 2 行：警示带、旗、格子、斜纹 ──
  {
    const x = 0;
    const y = 2 * C;
    g.fillStyle = '#f4f2ee';
    g.fillRect(x, y, 4 * C, C / 2);
    g.fillStyle = '#d8281c';
    // 斜纹：一条带子上 8 组红白
    for (let k = -1; k < 9; k++) {
      const x0 = x + k * 64;
      g.beginPath();
      g.moveTo(x0, y + C / 2);
      g.lineTo(x0 + 22, y);
      g.lineTo(x0 + 54, y);
      g.lineTo(x0 + 32, y + C / 2);
      g.closePath();
      g.fill();
    }
    // 塑料带的高光和褶皱
    for (let k = 0; k < 14; k++) {
      const xx = x + rand() * 4 * C;
      g.fillStyle = 'rgba(0,0,0,0.08)';
      g.fillRect(xx, y, 3 + rand() * 6, C / 2);
    }
    r.fillStyle = `rgb(0,${Math.round(0.5 * 255)},0)`;
    r.fillRect(x, y, 4 * C, C / 2);
  }
  {
    // 红旗：布纹
    const [x, y] = at(4, 2);
    g.fillStyle = '#d42a1e';
    g.fillRect(x, y, C, C);
    for (let k = 0; k < C; k += 6) {
      g.fillStyle = 'rgba(0,0,0,0.06)';
      g.fillRect(x, y + k, C, 2);
    }
    e.fillStyle = 'rgb(28,3,1)'; // 同上（原 #2a0402 × 1.6）
    e.fillRect(x, y, C, C);
  }
  {
    // 黑白格
    const [x, y] = at(5, 2);
    const n = 4;
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++) {
        g.fillStyle = (i + j) % 2 ? '#141414' : '#f4f4f4';
        g.fillRect(x + i * (C / n), y + j * (C / n), C / n, C / n);
      }
  }
  {
    // 红白斜纹（跳台唇口、门架立柱）
    const [x, y] = at(6, 2);
    g.save();
    g.beginPath();
    g.rect(x, y, C, C);
    g.clip();
    g.fillStyle = '#f4f2ee';
    g.fillRect(x, y, C, C);
    g.fillStyle = '#d8281c';
    for (let k = -C; k < 2 * C; k += 32) {
      g.beginPath();
      g.moveTo(x + k, y);
      g.lineTo(x + k + 16, y);
      g.lineTo(x + k + 16 - C, y + C);
      g.lineTo(x + k - C, y + C);
      g.closePath();
      g.fill();
    }
    g.restore();
  }

  // ── 第 3 行：标志牌 ──
  const board = (cx: number, cy: number, bg: string): [number, number] => {
    const [x, y] = at(cx, cy);
    g.fillStyle = bg;
    g.fillRect(x, y, C, C);
    rm(cx, cy, 1, 1, 0.5, 0);
    return [x, y];
  };
  {
    // 弯道牌：黑底黄箭头（参考帧 v015：小方牌，粗黄色 >）
    const [x, y] = board(0, 3, '#17181b');
    g.fillStyle = '#f2b31b';
    g.beginPath();
    g.moveTo(x + 34, y + 22);
    g.lineTo(x + 66, y + 22);
    g.lineTo(x + 100, y + 64);
    g.lineTo(x + 66, y + 106);
    g.lineTo(x + 34, y + 106);
    g.lineTo(x + 68, y + 64);
    g.closePath();
    g.fill();
    // 牌子的薄边
    g.strokeStyle = '#3a3b40';
    g.lineWidth = 4;
    g.strokeRect(x + 2, y + 2, C - 4, C - 4);
    e.fillStyle = 'rgb(29,20,3)'; // 同上（原 #2c2004 × 1.6）
    e.fillRect(x + 30, y + 20, 72, 88);
  }
  for (let k = 0; k < 4; k++) {
    // 里程牌：白底黑字，顶部红条
    const [x, y] = board(k, 6, '#f1efe8');
    g.fillStyle = '#c8261c';
    g.fillRect(x, y, C, 28);
    text(g, 'KM', x + C / 2, y + 15, 20, '#fff');
    text(g, String(k + 1), x + C / 2, y + 78, 70, '#17181b');
  }
  {
    // 观众止步：红底白字
    const [x, y] = board(2, 3, '#c8261c');
    g.strokeStyle = '#ffffff';
    g.lineWidth = 6;
    g.strokeRect(x + 8, y + 8, C - 16, C - 16);
    text(g, '观众', x + C / 2, y + 44, 34, '#fff');
    text(g, '止步', x + C / 2, y + 84, 34, '#fff');
  }
  {
    // 赛段牌：黄底黑字 SS
    const [x, y] = board(3, 3, '#f2c21b');
    text(g, 'SS', x + C / 2, y + 50, 52, '#17181b');
    text(g, '拉力赛段', x + C / 2, y + 100, 22, '#17181b');
  }
  {
    // 注意：白底红三角
    const [x, y] = board(4, 3, '#f1efe8');
    g.fillStyle = '#c8261c';
    g.beginPath();
    g.moveTo(x + C / 2, y + 12);
    g.lineTo(x + C - 12, y + C - 18);
    g.lineTo(x + 12, y + C - 18);
    g.closePath();
    g.fill();
    g.fillStyle = '#f1efe8';
    g.beginPath();
    g.moveTo(x + C / 2, y + 34);
    g.lineTo(x + C - 32, y + C - 30);
    g.lineTo(x + 32, y + C - 30);
    g.closePath();
    g.fill();
    text(g, '!', x + C / 2, y + 80, 44, '#17181b');
  }
  {
    // 村名牌：深绿底白字
    const [x, y] = at(5, 3);
    g.fillStyle = '#244034';
    g.fillRect(x, y, 2 * C, C);
    g.strokeStyle = '#e8e2d0';
    g.lineWidth = 5;
    g.strokeRect(x + 8, y + 8, 2 * C - 16, C - 16);
    text(g, '雪松村', x + C, y + 54, 46, '#f4efe0');
    text(g, 'SCHNEEDORF', x + C, y + 98, 20, '#cfe0d6', 700);
    rm(5, 3, 2, 1, 0.5, 0);
  }

  // ── 第 4 行：终点门架横幅 ──
  const banner = (cx: number, label: string, sub: string): void => {
    const [x, y] = at(cx, 4);
    const w = 4 * C;
    const n = 4;
    const q = C / n;
    for (let i = 0; i < w / q; i++)
      for (let j = 0; j < n; j++) {
        g.fillStyle = (i + j) % 2 ? '#141414' : '#f4f4f4';
        g.fillRect(x + i * q, y + j * q, q, q);
      }
    // 中间红色牌子
    g.fillStyle = '#c8261c';
    g.fillRect(x + w * 0.27, y + 10, w * 0.46, C - 20);
    text(g, label, x + w / 2, y + 52, 50, '#ffffff');
    text(g, sub, x + w / 2, y + 98, 22, '#ffe7d8', 700);
    rm(cx, 4, 4, 1, 0.6, 0);
  };
  banner(0, '终 点', 'FINISH · 起点 START');
  banner(4, '拇指 GT', 'RALLY STAGE');

  // ── 第 5 行：跳台 / 坡顶 / 搓板警示牌（无描边：黄色方牌、黑色图形，和弯道牌同一家族）──
  const warnBoard = (cx: number, draw: (x: number, y: number) => void, label: string): void => {
    const [x, y] = board(cx, 5, '#f2b31b');
    g.fillStyle = '#17181b';
    g.fillRect(x, y + C - 30, C, 30);
    draw(x, y);
    text(g, label, x + C / 2, y + C - 15, 22, '#f2b31b');
  };
  warnBoard(
    0,
    (x, y) => {
      g.fillStyle = '#17181b';
      g.beginPath();
      g.moveTo(x + 18, y + 84);
      g.lineTo(x + 58, y + 84);
      g.lineTo(x + 58, y + 68);
      g.closePath();
      g.fill();
      g.save();
      g.translate(x + 82, y + 50);
      g.rotate(-0.3);
      g.fillRect(-22, -6, 44, 12);
      g.fillRect(-10, -16, 22, 11);
      g.beginPath();
      g.arc(-12, 7, 6, 0, Math.PI * 2);
      g.arc(14, 7, 6, 0, Math.PI * 2);
      g.fill();
      g.restore();
      g.fillRect(x + 84, y + 84, 30, 5);
    },
    '飞跃',
  );
  warnBoard(
    1,
    (x, y) => {
      g.fillStyle = '#17181b';
      g.beginPath();
      g.moveTo(x + 16, y + 90);
      g.quadraticCurveTo(x + 64, y + 22, x + 112, y + 90);
      g.closePath();
      g.fill();
    },
    '盲坡',
  );
  warnBoard(
    2,
    (x, y) => {
      g.strokeStyle = '#17181b';
      g.lineWidth = 7;
      for (let k = 0; k < 3; k++) {
        g.beginPath();
        for (let i = 0; i <= 20; i++) {
          const px = x + 22 + i * 4.2;
          const py = y + 34 + k * 20 + Math.sin(i * 0.95) * 6;
          if (i) g.lineTo(px, py);
          else g.moveTo(px, py);
        }
        g.stroke();
      }
    },
    '搓板',
  );
  {
    // 跳台木板
    const [x, y] = at(3, 5);
    planks(g, x, y, C, C, 6, [176, 132, 86], false, rand);
  }

  const fin = (c: HTMLCanvasElement, srgb: boolean): THREE.CanvasTexture => {
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.anisotropy = 4;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.needsUpdate = true;
    return t;
  };
  return { map: fin(cv, true), emissiveMap: fin(ce, true), rmMap: fin(cr, false) };
}

export function getPropAtlas(): AtlasSet {
  if (!atlas) atlas = buildAtlas();
  return atlas;
}

let sharedMat: THREE.MeshStandardMaterial | null = null;

/**
 * 发光强度：窗户、灯泡格子的发光图是满值，乘上它 = HDR 3.2（线性），后期泛光门槛 1.05（村里 0.72）能抓到。
 * 反光片、红旗、弯道牌这几个“略发光”的格子在图集里按线性亮度减半画，保持原来的亮度（原来整体 1.6）。
 */
const EMISSIVE_INTENSITY = 3.2;

/** wood_planks 颜色图的线性平均色（Python 实测），用来把贴图变成“相对明暗”，颜色仍由顶点色决定。 */
const WOOD_AVG = new THREE.Vector3(0.1024, 0.0494, 0.0256);

/** 木纹着色器的共享 uniform（贴图到了以后在 onTexReady 里打开）。 */
const woodU = {
  uWoodMap: { value: null as THREE.Texture | null },
  uWoodNrm: { value: null as THREE.Texture | null },
  uWoodOn: { value: 0 },
  uWoodNrmOn: { value: 0 },
  uWoodAvg: { value: WOOD_AVG },
  /** 木纹明暗的强度（0 = 只有顶点色，1 = 贴图原样的相对明暗）。 */
  uWoodK: { value: 0.9 },
  uWoodNs: { value: 0.8 },
};

/*
 * 木纹：哪些像素是木头由图集区域决定（vMapUv 落在哪个 128 px 格子），不拆材质、不加绘制次数。
 *   plankV（木屋墙板）：竖纹，替换掉图集里画的板缝（亮度 0.95 × 顶点色），平铺 2.6 m（一块板约 15 cm）；
 *   bark（原木侧面）：沿原木方向（模型 x），底色 = 原来图集的树皮色，平铺 4 m；
 *   woodV / woodH（立柱、木桩 / 横木、栏杆）：白底 × 顶点色，平铺 5 m（板宽约 30 cm，细杆上基本看不到板缝，只有木纹）。
 * 平铺坐标 = 世界坐标投影到“木纹方向 g × 表面法线”的切平面上：g 取实例矩阵的模型 y（竖纹）或模型 x（横纹），
 * 表面和 g 垂直时（柱顶、横木端面）换另一根轴。法线贴图用同一个切线框架（OpenGL +Y）。
 * 采样：颜色 1 次 + 法线 1 次（low 档不采法线）。
 */
const WOOD_VERT_PARS = /* glsl */ `
varying vec3 vWoodP;
varying vec3 vWoodAx;
varying vec3 vWoodAy;
`;
const WOOD_VERT = /* glsl */ `
{
  vec4 wp = vec4( transformed, 1.0 );
  mat3 wim = mat3( 1.0 );
  #ifdef USE_INSTANCING
    wp = instanceMatrix * wp;
    wim = mat3( instanceMatrix );
  #endif
  wp = modelMatrix * wp;
  vWoodP = wp.xyz;
  vWoodAx = normalize( mat3( modelMatrix ) * wim[ 0 ] );
  vWoodAy = normalize( mat3( modelMatrix ) * wim[ 1 ] );
}
`;
const WOOD_FRAG_PARS = /* glsl */ `
varying vec3 vWoodP;
varying vec3 vWoodAx;
varying vec3 vWoodAy;
uniform sampler2D uWoodMap;
uniform sampler2D uWoodNrm;
uniform float uWoodOn;
uniform float uWoodNrmOn;
uniform vec3 uWoodAvg;
uniform float uWoodK;
uniform float uWoodNs;
`;
const BARK_BASE = new THREE.Color(0x4f3a2b); // 原来图集树皮格子（#5a4130 + 深浅条纹）的平均色
const WOOD_FRAG = /* glsl */ `
{
  vec2 wc = floor( vMapUv * 8.0 );
  float wrow = 7.0 - wc.y;
  int wm = 0;
  vec3 wbase = vec3( 1.0 );
  float wtile = 5.0;
  if ( wrow == 1.0 && wc.x == 0.0 ) { wm = 1; wbase = vec3( 0.95 ); wtile = 2.6; }
  else if ( wrow == 0.0 && wc.x == 6.0 ) { wm = 2; wbase = vec3( ${BARK_BASE.r.toFixed(4)}, ${BARK_BASE.g.toFixed(4)}, ${BARK_BASE.b.toFixed(4)} ); wtile = 4.0; }
  else if ( wrow == 5.0 && wc.x == 4.0 ) { wm = 1; }
  else if ( wrow == 5.0 && wc.x == 5.0 ) { wm = 2; }
  // 世界法线（视空间 → 世界：右乘 viewMatrix = 乘转置）
  vec3 wn = normalize( ( vec4( normal, 0.0 ) * viewMatrix ).xyz );
  vec3 wg = wm == 1 ? vWoodAy : vWoodAx;
  vec3 wg2 = wm == 1 ? vWoodAx : vWoodAy;
  if ( abs( dot( wg, wn ) ) > 0.9 ) wg = wg2;
  vec3 wT = normalize( cross( wg, wn ) );
  vec3 wB = cross( wn, wT );
  vec2 wuv = vec2( dot( vWoodP, wT ), dot( vWoodP, wB ) ) / wtile;
  // 梯度在分支外算（分支里取样的 mip 才可靠）
  vec2 wdx = dFdx( wuv );
  vec2 wdy = dFdy( wuv );
  if ( wm > 0 && uWoodOn > 0.5 ) {
    vec3 tc = textureGrad( uWoodMap, wuv, wdx, wdy ).rgb;
    const vec3 LW = vec3( 0.2126, 0.7152, 0.0722 );
    float lr = dot( tc, LW ) / dot( uWoodAvg, LW );
    vec3 det = mix( vec3( lr ), tc / uWoodAvg, 0.3 );
    det = clamp( mix( vec3( 1.0 ), det, uWoodK ), 0.2, 2.2 );
    diffuseColor.rgb = vColor.rgb * wbase * det;
    #ifdef PROP_WOOD_NRM
    if ( uWoodNrmOn > 0.5 ) {
      vec3 tn = textureGrad( uWoodNrm, wuv, wdx, wdy ).xyz * 2.0 - 1.0;
      tn.xy *= uWoodNs;
      vec3 nw = normalize( wT * tn.x + wB * tn.y + wn * tn.z );
      normal = normalize( ( viewMatrix * vec4( nw, 0.0 ) ).xyz );
    }
    #endif
  }
}
`;

function applyWoodQuality(m: THREE.MeshStandardMaterial, q: VisQuality): void {
  const want = q !== 'low';
  const has = !!m.defines?.PROP_WOOD_NRM;
  if (want === has) return;
  m.defines = m.defines ?? {};
  if (want) m.defines.PROP_WOOD_NRM = '';
  else delete m.defines.PROP_WOOD_NRM;
  m.needsUpdate = true;
}

/** 所有物品共用的材质：顶点色 × 图集，发光图给窗户 / 灯泡 / 反光片，粗糙度 / 金属度按图集区域；木头部分叠外部木纹贴图。 */
export function getPropMaterial(): THREE.MeshStandardMaterial {
  if (sharedMat) return sharedMat;
  const a = getPropAtlas();
  const m = new THREE.MeshStandardMaterial({
    map: a.map,
    vertexColors: true,
    emissiveMap: a.emissiveMap,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: EMISSIVE_INTENSITY,
    roughnessMap: a.rmMap,
    metalnessMap: a.rmMap,
    roughness: 1,
    metalness: 1,
  });
  m.name = 'props-shared';
  m.defines = {};
  applyWoodQuality(m, visQuality());
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, woodU);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\n' + WOOD_VERT_PARS)
      .replace('#include <project_vertex>', '#include <project_vertex>\n' + WOOD_VERT);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\n' + WOOD_FRAG_PARS)
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n' + WOOD_FRAG);
  };
  m.customProgramCacheKey = () => `props-wood-${m.defines?.PROP_WOOD_NRM !== undefined ? 1 : 0}`;
  applyCloudShadow(m); // [收尾] 地面云影：串在木纹注入之后
  // 贴图异步到达：到之前保持图集的程序化木色（不黑、不闪），到了再打开。
  onTexReady('wood_planks', 'color', (t) => {
    woodU.uWoodMap.value = t;
    woodU.uWoodOn.value = 1;
  });
  if (visQuality() !== 'low') loadWoodNormal();
  if (!qualityHooked) {
    qualityHooked = true;
    onQualityChange((q) => {
      if (!sharedMat) return;
      applyWoodQuality(sharedMat, q);
      if (q !== 'low') loadWoodNormal();
    });
  }
  sharedMat = m;
  return m;
}

let qualityHooked = false;
let woodNrmAsked = false;
function loadWoodNormal(): void {
  if (woodNrmAsked) return;
  woodNrmAsked = true;
  onTexReady('wood_planks', 'normal', (t) => {
    woodU.uWoodNrm.value = t;
    woodU.uWoodNrmOn.value = 1;
  });
}

let haloTex: THREE.CanvasTexture | null = null;
/** 灯光光晕（径向渐变），给 Points 用。 */
export function getHaloTex(): THREE.CanvasTexture {
  if (haloTex) return haloTex;
  const cv = document.createElement('canvas');
  cv.width = 64;
  cv.height = 64;
  const g = cv.getContext('2d') as Ctx;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,236,190,1)');
  grad.addColorStop(0.18, 'rgba(255,205,120,0.75)');
  grad.addColorStop(0.5, 'rgba(255,170,70,0.18)');
  grad.addColorStop(1, 'rgba(255,150,50,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  haloTex = new THREE.CanvasTexture(cv);
  haloTex.colorSpace = THREE.SRGBColorSpace;
  return haloTex;
}

/** 测试 / 切换赛道后不释放共享图集（很小，整局复用）。 */
export function disposePropAtlas(): void {
  if (!atlas) return;
  atlas.map.dispose();
  atlas.emissiveMap.dispose();
  atlas.rmMap.dispose();
  sharedMat?.dispose();
  haloTex?.dispose();
  atlas = null;
  sharedMat = null;
  haloTex = null;
}
