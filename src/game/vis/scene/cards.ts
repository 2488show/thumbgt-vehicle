/**
 * [植被] 卡片贴图：用离屏画布程序生成的一张 512×512 灰度 + 透明通道图集，四块：
 *  - 松枝（针叶簇：中间一根枝，两侧斜向前的小枝上密排针叶，外缘亮、里面暗）
 *  - 叶团（阔叶树、灌木：一团椭圆小叶，有空隙）
 *  - 草丛（几十片从根部散开的弯叶，根暗梢亮，高低不一）
 *  - 蕨叶（一片羽状复叶：中轴 + 两排渐短的小羽片）
 *
 * 颜色只放明暗（灰度，线性值），色相全由实例颜色给（和原来的植被一样：一次绘制，每棵树颜色不同）。
 * 透明像素的 RGB 填成这一块的平均色，线性过滤和 mip 时边缘不会发黑。
 * 不走 CanvasTexture：画布内部是预乘透明的，透明像素的 RGB 会丢；读出像素处理后放进 DataTexture。
 * DataTexture 不翻转：画布第 0 行 = v 0。每块里用 (s, t) 表示：s 横向 0..1，t 从根（0）到梢（1）。
 */
import * as THREE from 'three';

export type CardRegion = 'pine' | 'leaf' | 'grass' | 'fern';

const S = 512;
const HALF = 256;
const INSET = 3 / S;
const ORIGIN: Record<CardRegion, [number, number]> = {
  pine: [0, 0],
  leaf: [0.5, 0],
  grass: [0, 0.5],
  fern: [0.5, 0.5],
};

/** 图集里某一块的 uv：s 横向 0..1，t 根 0 → 梢 1（梢在画布这一块的上边）。 */
export const cardUV = (r: CardRegion, s: number, t: number): [number, number] => {
  const [u0, v0] = ORIGIN[r];
  const k = 0.5 - 2 * INSET;
  return [u0 + INSET + Math.min(1, Math.max(0, s)) * k, v0 + INSET + (1 - Math.min(1, Math.max(0, t))) * k];
};

let atlas: THREE.DataTexture | null = null;

const rng = (seed: number): (() => number) => {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
};

const g255 = (v: number): string => {
  const c = Math.round(Math.min(1, Math.max(0, v)) * 255);
  return `rgb(${c},${c},${c})`;
};

/** 松枝：t 方向是枝的长度（根在下），针叶向梢斜，轮廓是一片羽毛形。 */
const drawPine = (g: CanvasRenderingContext2D, ox: number, oy: number): void => {
  const r = rng(11);
  const cx = ox + HALF / 2;
  const base = oy + HALF - 6;
  const tip = oy + 8;
  const len = base - tip;
  // 主枝
  g.strokeStyle = g255(0.32);
  g.lineWidth = 3;
  g.beginPath();
  g.moveTo(cx, base);
  g.lineTo(cx, tip + 6);
  g.stroke();
  // 侧枝 + 针叶：从根到梢，每条小枝向前 40–60°，长度按羽毛形轮廓
  const twigs = 26;
  for (let k = 0; k < twigs; k++) {
    const f = (k + r() * 0.5) / twigs;
    const y = base - f * len;
    const env = Math.sin(Math.min(1, f * 1.15 + 0.08) * Math.PI) ** 0.7; // 轮廓：中段最宽
    for (const side of [-1, 1]) {
      const tl = (HALF * 0.44) * env * (0.75 + r() * 0.3);
      const ang = (0.62 + r() * 0.35) * side; // 偏离梢方向的角度
      const dx = Math.sin(ang) * tl;
      const dy = -Math.cos(ang) * tl;
      g.strokeStyle = g255(0.38);
      g.lineWidth = 1.6;
      g.beginPath();
      g.moveTo(cx, y);
      g.lineTo(cx + dx, y + dy);
      g.stroke();
      // 针叶：沿小枝两侧密排，越往外越亮
      const nN = Math.max(4, Math.round(tl / 3.2));
      for (let n = 0; n < nN; n++) {
        const q = (n + r()) / nN;
        const px = cx + dx * q;
        const py = y + dy * q;
        for (const s2 of [-1, 1]) {
          const nl = 6 + r() * 9 * (1 - q * 0.4);
          const na = ang + s2 * (0.55 + r() * 0.5) - side * 0.2;
          const v = 0.5 + 0.45 * q + (r() - 0.5) * 0.2;
          g.strokeStyle = g255(v);
          g.lineWidth = 1.3 + r() * 0.8;
          g.beginPath();
          g.moveTo(px, py);
          g.lineTo(px + Math.sin(na) * nl, py - Math.cos(na) * nl);
          g.stroke();
        }
      }
    }
  }
  // 梢头一撮
  for (let n = 0; n < 18; n++) {
    const a = (r() - 0.5) * 1.2;
    const l = 8 + r() * 12;
    g.strokeStyle = g255(0.75 + r() * 0.25);
    g.lineWidth = 1.4;
    g.beginPath();
    g.moveTo(cx, tip + 14);
    g.lineTo(cx + Math.sin(a) * l, tip + 14 - Math.cos(a) * l);
    g.stroke();
  }
};

/** 叶团：中心密、边缘稀的一团小椭圆叶。 */
const drawLeaf = (g: CanvasRenderingContext2D, ox: number, oy: number): void => {
  const r = rng(23);
  const cx = ox + HALF / 2;
  const cy = oy + HALF / 2;
  const R = HALF * 0.46;
  // 几根细枝
  g.strokeStyle = g255(0.3);
  g.lineWidth = 2;
  for (let k = 0; k < 5; k++) {
    const a = r() * Math.PI * 2;
    g.beginPath();
    g.moveTo(cx, cy + R * 0.6);
    g.quadraticCurveTo(cx + Math.cos(a) * R * 0.3, cy, cx + Math.cos(a) * R * 0.8, cy + Math.sin(a) * R * 0.8);
    g.stroke();
  }
  const n = 340;
  for (let k = 0; k < n; k++) {
    const a = r() * Math.PI * 2;
    const d = Math.pow(r(), 0.65) * R;
    const x = cx + Math.cos(a) * d;
    const y = cy + Math.sin(a) * d * 0.92;
    const l = 7 + r() * 8;
    const w = l * (0.42 + r() * 0.18);
    // 外圈亮（受光、透光），内圈暗；上半部亮一点
    const v = 0.5 + 0.38 * (d / R) + 0.12 * (1 - (y - oy) / HALF) + (r() - 0.5) * 0.22;
    g.fillStyle = g255(v);
    g.save();
    g.translate(x, y);
    g.rotate(r() * Math.PI * 2);
    g.beginPath();
    g.ellipse(0, 0, l * 0.5, w * 0.5, 0, 0, Math.PI * 2);
    g.fill();
    g.restore();
  }
};

/** 草丛：从底边中间散开的弯叶，根暗梢亮，高低不一。 */
const drawGrass = (g: CanvasRenderingContext2D, ox: number, oy: number): void => {
  const r = rng(37);
  const bx = ox + HALF / 2;
  const by = oy + HALF - 2;
  const n = 70;
  const blades: { x0: number; x1: number; xc: number; h: number; w: number }[] = [];
  for (let k = 0; k < n; k++) {
    const x0 = bx + (r() - 0.5) * HALF * 0.5;
    const lean = (r() - 0.5) * 2;
    const h = HALF * (0.35 + r() * 0.6);
    const x1 = x0 + lean * HALF * (0.12 + r() * 0.3);
    const xc = x0 + (x1 - x0) * 0.25;
    blades.push({ x0, x1, xc, h, w: 2.2 + r() * 2.8 });
  }
  blades.sort((a, b) => b.h - a.h); // 高的先画，矮的叠在前面
  for (const b of blades) {
    const ty = by - b.h;
    const grad = g.createLinearGradient(0, by, 0, ty);
    const tipV = 0.78 + r() * 0.22;
    grad.addColorStop(0, g255(0.3));
    grad.addColorStop(0.45, g255(0.62));
    grad.addColorStop(1, g255(tipV));
    g.fillStyle = grad;
    g.beginPath();
    g.moveTo(b.x0 - b.w, by);
    g.quadraticCurveTo(b.xc - b.w * 0.6, by - b.h * 0.55, b.x1, ty);
    g.quadraticCurveTo(b.xc + b.w * 0.6, by - b.h * 0.55, b.x0 + b.w, by);
    g.closePath();
    g.fill();
    // 一部分是带穗的干草茎
    if (r() < 0.12) {
      g.fillStyle = g255(0.95);
      for (let s = 0; s < 6; s++) {
        g.beginPath();
        g.ellipse(b.x1 + (r() - 0.5) * 3, ty + s * 4, 2.2, 3.4, 0, 0, Math.PI * 2);
        g.fill();
      }
    }
  }
};

/** 蕨叶：中轴略弯，两排小羽片向梢渐短。 */
const drawFern = (g: CanvasRenderingContext2D, ox: number, oy: number): void => {
  const r = rng(53);
  const cx = ox + HALF / 2;
  const base = oy + HALF - 4;
  const tip = oy + 10;
  const len = base - tip;
  g.strokeStyle = g255(0.4);
  g.lineWidth = 2.2;
  g.beginPath();
  g.moveTo(cx, base);
  g.quadraticCurveTo(cx + 6, base - len * 0.5, cx, tip);
  g.stroke();
  const pairs = 22;
  for (let k = 2; k < pairs; k++) {
    const f = k / pairs;
    const y = base - f * len;
    const x = cx + 6 * Math.sin(f * Math.PI) * 0.5;
    const pl = HALF * 0.42 * Math.sin(Math.min(1, f * 1.1) * Math.PI) ** 0.8 * (0.85 + r() * 0.2);
    for (const side of [-1, 1]) {
      const a = side * (1.05 + r() * 0.15);
      const ex = x + Math.sin(a) * pl;
      const ey = y - Math.cos(a) * pl;
      // 小羽片：一串小圆齿
      const lobes = Math.max(3, Math.round(pl / 5));
      for (let n = 0; n < lobes; n++) {
        const q = n / lobes;
        const lx = x + (ex - x) * q;
        const ly = y + (ey - y) * q;
        const rad = (pl / lobes) * 0.75 * (1 - q * 0.55);
        g.fillStyle = g255(0.55 + 0.4 * q + (r() - 0.5) * 0.12);
        g.beginPath();
        g.ellipse(lx, ly, rad * 1.1, rad * 1.6, a, 0, Math.PI * 2);
        g.fill();
      }
    }
  }
};

/** 卡片图集（第一次调用时生成，之后复用）。 */
export const getCardAtlas = (): THREE.DataTexture => {
  if (atlas) return atlas;
  const cv = document.createElement('canvas');
  cv.width = S;
  cv.height = S;
  const g = cv.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
  g.clearRect(0, 0, S, S);
  g.lineCap = 'round';
  const regions: [CardRegion, (g: CanvasRenderingContext2D, x: number, y: number) => void][] = [
    ['pine', drawPine],
    ['leaf', drawLeaf],
    ['grass', drawGrass],
    ['fern', drawFern],
  ];
  for (const [name, fn] of regions) {
    const [u0, v0] = ORIGIN[name];
    g.save();
    g.beginPath();
    g.rect(u0 * S + 2, v0 * S + 2, HALF - 4, HALF - 4);
    g.clip();
    fn(g, u0 * S, v0 * S);
    g.restore();
  }
  const img = g.getImageData(0, 0, S, S).data;
  const out = new Uint8Array(S * S * 4);
  // 每块：透明像素的 RGB 填平均色（不发黑的边）；alpha 二值化附近保留一点软边
  for (const [name] of regions) {
    const [u0, v0] = ORIGIN[name];
    const x0 = u0 * S;
    const y0 = v0 * S;
    let sum = 0;
    let cnt = 0;
    for (let y = y0; y < y0 + HALF; y++) {
      for (let x = x0; x < x0 + HALF; x++) {
        const i = (y * S + x) * 4;
        if (img[i + 3] > 128) {
          sum += img[i];
          cnt++;
        }
      }
    }
    const mean = cnt ? sum / cnt : 128;
    for (let y = y0; y < y0 + HALF; y++) {
      for (let x = x0; x < x0 + HALF; x++) {
        const i = (y * S + x) * 4;
        const a = img[i + 3];
        const v = a > 8 ? img[i] : mean;
        out[i] = v;
        out[i + 1] = v;
        out[i + 2] = v;
        out[i + 3] = a;
      }
    }
  }
  const tex = new THREE.DataTexture(out, S, S, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  atlas = tex;
  return tex;
};

/** 调试：把图集画到一个画布上（截图检查用）。 */
export const cardAtlasDataURL = (): string => {
  const t = getCardAtlas();
  const cv = document.createElement('canvas');
  cv.width = S;
  cv.height = S;
  const g = cv.getContext('2d') as CanvasRenderingContext2D;
  const id = g.createImageData(S, S);
  const d = t.image.data as Uint8Array;
  for (let i = 0; i < d.length; i += 4) {
    id.data[i] = d[i];
    id.data[i + 1] = d[i + 1];
    id.data[i + 2] = d[i + 2];
    id.data[i + 3] = 255;
    if (d[i + 3] < 128) {
      id.data[i] = 40;
      id.data[i + 1] = 90;
      id.data[i + 2] = 160;
    }
  }
  g.putImageData(id, 0, 0);
  return cv.toDataURL();
};
