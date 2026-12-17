/**
 * 每种路边物品的模型（局部坐标：x 沿路前进，y 向上，z 指向路右侧；高度从地面 y = 0 起，往下埋一点防止悬空）。
 * 全部用共享图集材质：纯色部件顶点色，图案部件映射进图集。低到中等面数，有倒角和体积，不画描边。
 *
 * 「跨段」模型（警示带、护栏梁、栅栏横木、石墙、串灯电线）沿 x 是 0..1 的单位长度，放置时用剪切矩阵
 * 把 x 轴拉到两根桩之间（见 place.ts 的 span），所以竖直方向的下垂、高度不会被拉伸。
 */
import * as THREE from 'three';
import { UV, type UvRect } from './atlas';
import { GeoBuilder, trs } from './geo';

const V = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z);

/* ── 颜色（十六进制按 sRGB） ── */
export const COL = {
  stake: 0x6e4c32,
  stakeDark: 0x4e3524,
  postWhite: 0xf2f1ec,
  postBlack: 0x1c1d21,
  rail: 0xd9dde1,
  railPost: 0x8d949b,
  board: 0xffffff,
  signBack: 0x7c838b,
  signPost: 0x5b6168,
  bark: 0xffffff,
  woodFence: 0x7d5a3c,
  woodGrey: 0x8a7a66,
  redBrown: 0x7b3b26,
  redBrownDark: 0x5c2a1b,
  stone: 0xffffff,
  snow: 0xf3f7fc,
  chaletWood: 0x8a5634,
  chaletWood2: 0x6e3f2a,
  chaletTrim: 0xe9dfc9,
  plinth: 0x8c877f,
  iron: 0x23262c,
  red: 0xc8261c,
  white: 0xf4f2ee,
  bridgeRed: 0xc23a22,
} as const;

/** 拉力警示带的木桩：细方木，有倒角，顶部削尖一点。 */
export function stakeGeo(): THREE.BufferGeometry {
  const b = new GeoBuilder();
  b.bevelBox(0, 0.42, 0, 0.055, 1.24, 0.055, 0.01, COL.stake, UV.woodV);
  b.cyl(0, 1.04, 0, 0.0, 0.038, 0.09, 4, COL.stakeDark, UV.woodV, 'solid', false, 0, 0, Math.PI / 4);
  return b.build();
}

/** 警示带一段：单位长度，带宽 7 cm，中间下垂 6 cm，正反两面。高度 0（放置时抬到桩上）。 */
export function tapeSpanGeo(sag = 0.09): THREE.BufferGeometry {
  const b = new GeoBuilder();
  const n = 6;
  const h = 0.1;
  const r = UV.tape;
  for (let k = 0; k < n; k++) {
    const t0 = k / n;
    const t1 = (k + 1) / n;
    const y0 = -sag * 4 * t0 * (1 - t0);
    const y1 = -sag * 4 * t1 * (1 - t1);
    // 轻微扭转：带子中间朝上翻一点，受光更好看
    const tw0 = Math.sin(t0 * Math.PI) * 0.012;
    const tw1 = Math.sin(t1 * Math.PI) * 0.012;
    const u0 = r[0] + (r[2] - r[0]) * t0;
    const u1 = r[0] + (r[2] - r[0]) * t1;
    b.quad(V(t0, y0 - h / 2, tw0), V(t1, y1 - h / 2, tw1), V(t1, y1 + h / 2, -tw1), V(t0, y0 + h / 2, -tw0), 0xffffff, [u0, r[1], u1, r[3]], true, 0xe8e8e8, [u1, r[1], u0, r[3]]);
  }
  return b.build();
}

/** 黑白反光桩（参考 v000.5 / v009）：白色桩身、顶部黑带、两面红色反光片。 */
export function reflectorPostGeo(): THREE.BufferGeometry {
  const b = new GeoBuilder();
  b.bevelBox(0, 0.36, 0, 0.11, 1.32, 0.09, 0.018, COL.postWhite);
  b.bevelBox(0, 0.86, 0, 0.116, 0.26, 0.096, 0.012, COL.postBlack);
  // 反光片：前后各一片（朝来车方向是 −x）
  b.box(-0.06, 0.88, 0, 0.012, 0.15, 0.05, 0xffffff, UV.reflector);
  b.box(0.06, 0.88, 0, 0.012, 0.15, 0.05, 0xffffff, UV.reflector);
  // 顶帽略斜
  b.box(0, 1.03, 0, 0.115, 0.03, 0.095, COL.postWhite, UV.white, 'solid', 0, 0, 0.12);
  return b.build();
}

/** 雪地红白标杆（参考 v093）：细圆杆，红白相间六段，顶端红色。 */
export function snowPoleGeo(): THREE.BufferGeometry {
  const b = new GeoBuilder();
  const segs = 7;
  const h = 0.3;
  b.cyl(0, -0.3, 0, 0.035, 0.035, 0.3, 6, COL.red);
  for (let k = 0; k < segs; k++) b.cyl(0, k * h, 0, 0.033, 0.035, h, 6, k % 2 ? COL.white : COL.red);
  b.cyl(0, segs * h, 0, 0.0, 0.033, 0.06, 6, COL.red);
  return b.build();
}

/** 冰面两侧的小红旗（参考 v081）：深色细杆 + 红旗。 */
export function iceFlagGeo(): THREE.BufferGeometry {
  const b = new GeoBuilder();
  b.cyl(0, -0.25, 0, 0.022, 0.03, 2.45, 5, COL.iron, UV.paintedMetal);
  // 旗面：略有弯曲的两片四边形，正反两面
  const top = 2.15;
  const h = 0.62;
  const w = 0.46;
  const r = UV.flag;
  const p = [V(0, top, 0), V(w * 0.5, top - 0.03, 0.07), V(w, top - 0.07, 0.0)];
  for (let k = 0; k < 2; k++) {
    const a = p[k];
    const c = p[k + 1];
    const u0 = r[0] + ((r[2] - r[0]) * k) / 2;
    const u1 = r[0] + ((r[2] - r[0]) * (k + 1)) / 2;
    b.quad(V(a.x, a.y - h, a.z), V(c.x, c.y - h, c.z), V(c.x, c.y, c.z), V(a.x, a.y, a.z), 0xffffff, [u0, r[1], u1, r[3]], true, 0xdddddd);
  }
  return b.build();
}

/** 护栏波形梁（W 形截面），单位长度，梁中心高 0.62 m，面朝 −z（路的一侧在右边时）。双面。 */
export function railBeamGeo(): THREE.BufferGeometry {
  const b = new GeoBuilder();
  // W 截面：(y, z) 点列，z 向外为正
  const prof: [number, number][] = [
    [0.78, 0.0],
    [0.73, -0.045],
    [0.67, -0.05],
    [0.62, 0.0],
    [0.57, -0.05],
    [0.51, -0.045],
    [0.46, 0.0],
  ];
  for (let k = 0; k < prof.length - 1; k++) {
    const [y0, z0] = prof[k];
    const [y1, z1] = prof[k + 1];
    // 外侧（朝路，−z 法线）和内侧
    b.quad(V(0, y1, z1), V(1, y1, z1), V(1, y0, z0), V(0, y0, z0), COL.rail, UV.metal, true, 0xb9bec4, UV.metal);
  }
  return b.build();
}

/** 护栏立柱：H 型钢 + 防阻块。 */
export function railPostGeo(): THREE.BufferGeometry {
  const b = new GeoBuilder();
  b.box(0, 0.25, 0.12, 0.1, 1.1, 0.12, COL.railPost, UV.metal);
  b.box(0, 0.62, 0.06, 0.08, 0.28, 0.12, COL.railPost, UV.metal);
  return b.build();
}

/** 弯道牌：黑底黄箭头方牌，单立柱。`left`：箭头朝左（来车看）。 */
export function chevronGeo(left: boolean): THREE.BufferGeometry {
  const b = new GeoBuilder();
  b.cyl(0, -0.3, 0.02, 0.03, 0.035, 1.25, 6, COL.signPost, UV.paintedMetal, 'solid', true);
  const s = 0.62;
  const y0 = 0.62;
  const r = UV.chevron;
  const ru: UvRect = left ? [r[2], r[1], r[0], r[3]] : r;
  // 牌子正面朝 −x（来车）：图像左边在 −z
  const x = -0.03;
  b.quad(V(x, y0, -s / 2), V(x, y0, s / 2), V(x, y0 + s, s / 2), V(x, y0 + s, -s / 2), 0xffffff, ru);
  b.box(0.0, y0 + s / 2, 0, 0.05, s, s, COL.signBack, UV.paintedMetal);
  return b.build();
}

/** 普通标志牌：方牌 + 单柱或双柱。`uv` 是牌面，`size` 边长，`h` 牌子下沿高度。 */
export function signGeo(uv: UvRect, w: number, hgt: number, h: number, twoPosts = false): THREE.BufferGeometry {
  const b = new GeoBuilder();
  const posts = twoPosts ? [-w * 0.32, w * 0.32] : [0];
  for (const z of posts) b.cyl(0.02, -0.3, z, 0.032, 0.036, h + hgt + 0.3 - 0.05, 6, COL.signPost, UV.paintedMetal, 'solid', true);
  const x = -0.02;
  b.quad(V(x, h, -w / 2), V(x, h, w / 2), V(x, h + hgt, w / 2), V(x, h + hgt, -w / 2), 0xffffff, uv);
  b.box(0.01, h + hgt / 2, 0, 0.04, hgt + 0.02, w + 0.02, COL.signBack, UV.paintedMetal);
  return b.build();
}

/** 原木堆：三层圆木（3+2+1 或 4+3+2），树皮侧面 + 年轮端面，`snow` 顶上盖雪。 */
export function logPileGeo(big: boolean, snow: boolean): THREE.BufferGeometry {
  const b = new GeoBuilder();
  const r = big ? 0.24 : 0.2;
  const len = big ? 3.6 : 2.6;
  const rows = big ? [4, 3, 2] : [3, 2, 1];
  const seg = 9;
  let y = r;
  let rowY = 0;
  for (let ri = 0; ri < rows.length; ri++) {
    const n = rows[ri];
    for (let k = 0; k < n; k++) {
      const z = (k - (n - 1) / 2) * r * 2.02;
      const jitter = ((k * 7 + ri * 3) % 5) * 0.06 - 0.12;
      const rr = r * (0.9 + ((k * 13 + ri * 5) % 7) * 0.03);
      const side = new THREE.CylinderGeometry(rr, rr, len + jitter, seg, 1, true);
      b.add(side, trs(jitter * 0.5, y, z, 0, 0, Math.PI / 2), COL.bark, UV.bark, 'fit');
      side.dispose();
      const cap = new THREE.CircleGeometry(rr * 0.97, seg);
      for (const sgn of [1, -1]) {
        b.add(cap, trs(jitter * 0.5 + (sgn * (len + jitter)) / 2, y, z, 0, (sgn * Math.PI) / 2, 0), 0xffffff, UV.endgrain, 'fit');
      }
      cap.dispose();
    }
    rowY = y;
    y += r * 1.75;
  }
  // 两侧挡桩
  for (const z of [-(rows[0] / 2) * r * 2.1 - 0.06, (rows[0] / 2) * r * 2.1 + 0.06]) {
    for (const x of [-len * 0.3, len * 0.3]) b.bevelBox(x, 0.3, z, 0.09, 1.0, 0.09, 0.015, COL.stake, UV.woodV);
  }
  if (snow) {
    const w = rows[rows.length - 1] * r * 2 + 0.25;
    b.bevelBox(0, rowY + r * 0.85, 0, len * 0.96, 0.16, w, 0.07, COL.snow, UV.snow);
    b.bevelBox(0, r * 1.75 + r * 0.7, 0, len * 0.9, 0.1, rows[1] * r * 2 + 0.2, 0.04, COL.snow, UV.snow);
  }
  return b.build();
}

/** 木栅栏（劈开的原木横杆）一段，单位长度：两根横杆，高 0.45 / 0.85。 */
export function railFenceSpanGeo(color: number = COL.woodFence): THREE.BufferGeometry {
  const b = new GeoBuilder();
  for (const y of [0.45, 0.86]) b.box(0.5, y, 0, 1.02, 0.09, 0.06, color, UV.woodH);
  return b.build();
}

/** 栅栏立柱。 */
export function fencePostGeo(color: number = COL.woodFence, h = 1.05, snowCap = false): THREE.BufferGeometry {
  const b = new GeoBuilder();
  b.bevelBox(0, h / 2 - 0.15, 0, 0.1, h + 0.3, 0.1, 0.02, color, UV.woodV);
  if (snowCap) b.bevelBox(0, h + 0.02, 0, 0.14, 0.07, 0.14, 0.03, COL.snow, UV.snow);
  return b.build();
}

/** 木屋村的红棕色木栏杆一段（参考 v078）：上下横木 + X 形斜撑，单位长度。`snow`：上横木积雪。 */
export function xRailSpanGeo(snow: boolean): THREE.BufferGeometry {
  const b = new GeoBuilder();
  b.box(0.5, 1.0, 0, 1.0, 0.1, 0.1, COL.redBrown, UV.woodH);
  b.box(0.5, 0.18, 0, 1.0, 0.08, 0.08, COL.redBrownDark, UV.woodH);
  // 斜撑在单位空间里画，放置后随段长拉伸（木纹按横纹走，斜撑很细，看不出方向差）
  b.beam(V(0.03, 0.2, 0), V(0.97, 0.96, 0), 0.06, 0.07, COL.redBrown, UV.woodH, 'solid', V(0, 0, 1));
  b.beam(V(0.03, 0.96, 0), V(0.97, 0.2, 0), 0.06, 0.07, COL.redBrown, UV.woodH, 'solid', V(0, 0, 1));
  if (snow) b.box(0.5, 1.08, 0, 1.0, 0.06, 0.15, COL.snow, UV.snow);
  return b.build();
}

/** 石墙一段（单位长度 = 放置时的 1.5 m 左右），高 0.75 m、厚 0.55 m，顶上一排压顶石。 */
export function stoneWallSpanGeo(snow: boolean): THREE.BufferGeometry {
  const b = new GeoBuilder();
  b.box(0.5, 0.3, 0, 1.0, 0.9, 0.55, 0xd9d4cb, UV.stone, 'fit');
  b.box(0.5, 0.79, 0, 1.0, 0.1, 0.62, 0xb7b0a6, UV.stone, 'fit');
  if (snow) b.box(0.5, 0.87, 0, 1.0, 0.07, 0.58, COL.snow, UV.snow);
  return b.build();
}

/** 老式路灯（参考 v075 / v078）：铸铁灯杆、底座、四面玻璃灯笼（暖黄发光）、尖顶。 */
export function lampGeo(): THREE.BufferGeometry {
  const b = new GeoBuilder();
  b.cyl(0, -0.3, 0, 0.13, 0.16, 0.75, 8, COL.iron, UV.paintedMetal);
  b.cyl(0, 0.45, 0, 0.055, 0.075, 3.0, 8, COL.iron, UV.paintedMetal, 'solid', true);
  b.cyl(0, 3.45, 0, 0.11, 0.06, 0.12, 8, COL.iron, UV.paintedMetal);
  // 灯笼：上宽下窄的发光体 + 四根框条 + 帽
  b.cyl(0, 3.57, 0, 0.2, 0.15, 0.5, 4, 0xffffff, UV.glow, 'solid', false, 0, 0, Math.PI / 4);
  for (let k = 0; k < 4; k++) {
    const a = Math.PI / 4 + (k * Math.PI) / 2;
    b.rod(V(Math.cos(a) * 0.15, 3.57, Math.sin(a) * 0.15), V(Math.cos(a) * 0.205, 4.07, Math.sin(a) * 0.205), 0.016, 4, COL.iron);
  }
  b.cyl(0, 4.07, 0, 0.0, 0.3, 0.26, 4, COL.iron, UV.paintedMetal, 'solid', false, 0, 0, Math.PI / 4);
  b.cyl(0, 4.32, 0, 0.0, 0.04, 0.14, 6, COL.iron);
  return b.build();
}

/** 串灯立杆（比路灯高的细杆，顶上有挂钩）。 */
export function stringPoleGeo(): THREE.BufferGeometry {
  const b = new GeoBuilder();
  b.cyl(0, -0.3, 0, 0.06, 0.08, 6.0, 6, 0x3a3027, UV.white, 'solid', true);
  b.box(0, 5.55, 0, 0.06, 0.06, 0.5, 0x3a3027);
  return b.build();
}

/** 串灯电线一段（单位长度，下垂 `sag` m），细线。灯泡单独放（避免被拉伸）。 */
export function stringWireGeo(sag: number): THREE.BufferGeometry {
  const b = new GeoBuilder();
  const n = 10;
  for (let k = 0; k < n; k++) {
    const t0 = k / n;
    const t1 = (k + 1) / n;
    const y0 = -sag * 4 * t0 * (1 - t0);
    const y1 = -sag * 4 * t1 * (1 - t1);
    b.quad(V(t0, y0 - 0.012, 0), V(t1, y1 - 0.012, 0), V(t1, y1 + 0.012, 0), V(t0, y0 + 0.012, 0), 0x2a2622, UV.white, true);
  }
  return b.build();
}

/** 串灯灯泡：小八面体，发光。 */
export function bulbGeo(): THREE.BufferGeometry {
  const b = new GeoBuilder();
  const g = new THREE.OctahedronGeometry(0.075, 0);
  b.add(g, trs(0, 0, 0, 0, 0, 0, 1, 1.3, 1), 0xffffff, UV.glow);
  g.dispose();
  return b.build();
}

/**
 * 木屋（参考 v072–v078）：石砌基座、木板墙、暖光窗、雪顶双坡屋顶（挑檐）、烟囱。`tall`：两层带阳台。
 * 正面朝 −z（放在路右侧时朝路）。
 */
export function chaletGeo(tall: boolean, variant: number): THREE.BufferGeometry {
  const b = new GeoBuilder();
  const W = tall ? 7.2 : 8.4; // 沿路
  const D = tall ? 7.0 : 6.2; // 进深
  const H = tall ? 5.6 : 3.2; // 墙高
  const wood = variant % 2 ? COL.chaletWood2 : COL.chaletWood;
  // 基座：往下埋 1.6 m，地面以上 0.6 m
  b.box(0, -0.5, 0, W + 0.3, 2.2, D + 0.3, COL.plinth, UV.stone, 'fit');
  // 墙：竖板（图集 plankV × 木色）。分四面加，保证 uv 比例合理。
  const wall = (w: number, h: number, m: THREE.Matrix4): void => {
    const g = new THREE.PlaneGeometry(w, h);
    b.add(g, m, wood, UV.plankV, 'fit');
    g.dispose();
  };
  const y0 = 0.6;
  wall(W, H, trs(0, y0 + H / 2, -D / 2, 0, Math.PI, 0));
  wall(W, H, trs(0, y0 + H / 2, D / 2, 0, 0, 0));
  wall(D, H, trs(-W / 2, y0 + H / 2, 0, 0, -Math.PI / 2, 0));
  wall(D, H, trs(W / 2, y0 + H / 2, 0, 0, Math.PI / 2, 0));
  // 转角立柱（浅色装饰）
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) b.box((sx * W) / 2, y0 + H / 2, (sz * D) / 2, 0.2, H, 0.2, COL.chaletTrim);
  // 窗：正面（−z）一排或两排，侧面各一到两扇
  const win = (x: number, y: number, z: number, ry: number, w: number, h: number, dim: boolean): void => {
    const g = new THREE.PlaneGeometry(w, h);
    b.add(g, trs(x, y, z, 0, ry, 0), 0xffffff, dim ? UV.windowDim : UV.window, 'fit');
    g.dispose();
    // 窗台和窗楣
    const n = new THREE.Vector3(0, 0, 1).applyAxisAngle(new THREE.Vector3(0, 1, 0), ry);
    b.box(x + n.x * 0.06, y - h / 2 - 0.05, z + n.z * 0.06, Math.abs(n.z) > 0.5 ? w + 0.2 : 0.14, 0.08, Math.abs(n.z) > 0.5 ? 0.14 : w + 0.2, COL.chaletTrim);
    b.box(x + n.x * 0.05, y + h / 2 + 0.05, z + n.z * 0.05, Math.abs(n.z) > 0.5 ? w + 0.2 : 0.12, 0.08, Math.abs(n.z) > 0.5 ? 0.12 : w + 0.2, COL.chaletTrim);
  };
  const floors = tall ? [y0 + 1.5, y0 + 4.2] : [y0 + 1.6];
  const front = -D / 2 - 0.02;
  floors.forEach((fy, fi) => {
    const nWin = tall ? 3 : 3;
    for (let k = 0; k < nWin; k++) {
      const x = (k - (nWin - 1) / 2) * (W / nWin);
      if (fi === 0 && k === 1 && !tall) continue; // 门的位置
      win(x, fy, front, Math.PI, 1.05, 1.15, (k + fi + variant) % 3 === 2);
    }
    win(-W / 2 - 0.02, fy, 0, -Math.PI / 2, 1.0, 1.1, (fi + variant) % 2 === 1);
    win(W / 2 + 0.02, fy, -D * 0.15, Math.PI / 2, 1.0, 1.1, (fi + variant) % 2 === 0);
    win(0, fy, D / 2 + 0.02, 0, 1.0, 1.1, true);
  });
  // 门
  {
    const g = new THREE.PlaneGeometry(1.1, 2.0);
    const dx = tall ? W * 0.33 : 0;
    b.add(g, trs(dx, y0 + 1.0, front - 0.01, 0, Math.PI, 0), 0xffffff, UV.door, 'fit');
    g.dispose();
    b.box(dx, y0 + 2.15, front - 0.35, 1.6, 0.08, 0.8, wood, UV.woodH); // 门檐
  }
  // 阳台（两层的房子）
  if (tall) {
    const by = y0 + 2.9;
    b.box(0, by, front - 0.6, W - 0.6, 0.14, 1.2, wood, UV.woodH);
    b.box(0, by + 0.55, front - 1.18, W - 0.6, 0.1, 0.08, COL.chaletTrim);
    for (let k = 0; k <= 12; k++) b.box(-W / 2 + 0.3 + (k * (W - 0.6)) / 12, by + 0.3, front - 1.18, 0.06, 0.5, 0.06, COL.chaletTrim);
    b.box(0, by + 0.62, front - 1.16, W - 0.5, 0.06, 0.16, COL.snow, UV.snow);
  }
  // 屋顶：双坡，屋脊沿 x，挑檐 0.7 m；上表面雪，下表面木
  const rY = y0 + H;
  const ov = 0.7;
  const ridgeH = tall ? 2.6 : 2.9;
  const x0 = -W / 2 - ov;
  const x1 = W / 2 + ov;
  const zf = -D / 2 - ov;
  const zb = D / 2 + ov;
  const t = 0.28; // 屋面厚度（雪层）
  // 雪面
  b.quad(V(x1, rY - 0.15, zf), V(x0, rY - 0.15, zf), V(x0, rY + ridgeH, 0), V(x1, rY + ridgeH, 0), COL.snow, UV.roofSnow);
  b.quad(V(x0, rY - 0.15, zb), V(x1, rY - 0.15, zb), V(x1, rY + ridgeH, 0), V(x0, rY + ridgeH, 0), COL.snow, UV.roofSnow);
  // 屋檐下的木面
  b.quad(V(x0, rY - 0.15 - t, zf), V(x1, rY - 0.15 - t, zf), V(x1, rY + ridgeH - t, 0), V(x0, rY + ridgeH - t, 0), COL.chaletWood2, UV.woodH);
  b.quad(V(x1, rY - 0.15 - t, zb), V(x0, rY - 0.15 - t, zb), V(x0, rY + ridgeH - t, 0), V(x1, rY + ridgeH - t, 0), COL.chaletWood2, UV.woodH);
  // 屋檐边（雪层厚度）
  b.quad(V(x1, rY - 0.15 - t, zf), V(x0, rY - 0.15 - t, zf), V(x0, rY - 0.15, zf), V(x1, rY - 0.15, zf), 0xdfe7f2, UV.snow);
  b.quad(V(x0, rY - 0.15 - t, zb), V(x1, rY - 0.15 - t, zb), V(x1, rY - 0.15, zb), V(x0, rY - 0.15, zb), 0xdfe7f2, UV.snow);
  // 山墙三角（木）
  for (const sx of [-1, 1]) {
    const x = (sx * W) / 2;
    const a = V(x, rY, -D / 2);
    const c = V(x, rY, D / 2);
    const top = V(x, rY + ridgeH - 0.35, 0);
    if (sx > 0) b.tri(a, top, c, wood, UV.plankV);
    else b.tri(c, top, a, wood, UV.plankV);
    // 山墙上的小窗
    const g = new THREE.PlaneGeometry(0.8, 0.8);
    b.add(g, trs(x + sx * 0.02, rY + ridgeH * 0.4, 0, 0, (sx * Math.PI) / 2, 0), 0xffffff, UV.window, 'fit');
    g.dispose();
    // 山墙两侧的屋顶端面
    for (const zz of [-1, 1]) {
      const e0 = V(x + sx * ov, rY - 0.15, zz * (D / 2 + ov));
      const e1 = V(x + sx * ov, rY + ridgeH, 0);
      const e2 = V(x + sx * ov, rY + ridgeH - t, 0);
      const e3 = V(x + sx * ov, rY - 0.15 - t, zz * (D / 2 + ov));
      if (sx * zz > 0) b.quad(e3, e2, e1, e0, 0xdfe7f2, UV.snow);
      else b.quad(e0, e1, e2, e3, 0xdfe7f2, UV.snow);
    }
  }
  // 烟囱
  b.box(W * 0.22, rY + ridgeH * 0.6, D * 0.22, 0.6, ridgeH * 0.9 + 0.6, 0.6, COL.plinth, UV.stone, 'fit');
  b.box(W * 0.22, rY + ridgeH * 1.08 + 0.2, D * 0.22, 0.72, 0.1, 0.72, COL.snow, UV.snow);
  return b.build();
}

/** 地面光斑（路灯下暖黄的一圈），单位尺寸的水平四边形，用加色材质单独画。 */
export function lightPoolGeo(): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(1, 1);
  g.rotateX(-Math.PI / 2);
  return g;
}
