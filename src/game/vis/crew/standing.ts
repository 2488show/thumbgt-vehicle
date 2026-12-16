/**
 * ② 人：站着的低面数人物（赛道工作人员 / 观众），给物品包放在起终点、跳台、木屋村旁边。
 * 本包只导出，不往场景里放。
 *
 * 用法（物品包）：
 *   import { buildStandingFigure, buildStandingFigureGeometry, standingFigureMaterial } from '../crew';
 *   // 单个：
 *   const m = buildStandingFigure({ outfit: 'vest', pose: 'flag', flagColor: 0xe0453a, seed: 3 });
 *   m.position.set(x, heightAt(x, z), z); m.rotation.y = 朝向路面; group.add(m);
 *   // 很多个（推荐，一次绘制）：取几何体，自己 applyMatrix4 摆好位置后 mergeGeometries，材质用 standingFigureMaterial()。
 *   const g = buildStandingFigureGeometry({ outfit: 'winter', seed: i }); g.applyMatrix4(m4); parts.push(g);
 *
 * 坐标：原点在两脚中间的地面，+y 向上，面朝 +z，身高约 1.72 m（seed 会在 ±5% 内变化）。
 * 几何体带 position / normal / color / uv（uv 全 0），非索引，材质只用顶点色（MeshStandardMaterial，无描边）。
 * 三角形：约 490（抱臂便装）到 840（冬装举旗），工作人员站立约 670（`figureTriangles` 可查）。
 *
 * outfit：
 *   'vest'   工作人员：深色外套 + 荧光黄绿反光背心（两道银色反光条），棒球帽；
 *   'marshal' 工作人员：橙色反光背心；
 *   'winter' 观众：鼓鼓的羽绒服（随机颜色）、毛线帽带球、围巾；
 *   'casual' 观众：夹克 + 牛仔裤，有时戴帽子。
 * pose：'stand' 双手下垂；'wave' 一只手举起；'flag' 一只手举旗（flagColor，默认红）；'arms' 抱臂。
 */
import * as THREE from 'three';
import { Acc, V, clamp, eul, lin, loft, mat, mix, sweep, type RGB } from './geom';

export type FigureOutfit = 'vest' | 'marshal' | 'winter' | 'casual';
export type FigurePose = 'stand' | 'wave' | 'flag' | 'arms';

export interface StandingFigureOpts {
  outfit?: FigureOutfit;
  pose?: FigurePose;
  /** 旗子颜色（sRGB 十六进制），pose = 'flag' 时用。 */
  flagColor?: number;
  /** 随机种子：决定肤色、衣服颜色、身高、帽子。 */
  seed?: number;
  /** 细节：1 默认；0.6 远景用（截面边数更少）。 */
  detail?: number;
}

const SKIN = [0xe8b896, 0xd49a74, 0xb07a55, 0x8a5a3c, 0xf0c8a8];
const JACKETS = [0x2b3f66, 0xc23b32, 0x2f6b4f, 0x3a3a44, 0xe0a030, 0x6a3c7a, 0x1f8a8a, 0xe8e8ea];
const PANTS = [0x2a2e38, 0x3a4560, 0x4a4038, 0x1d2230];

function rng(seed: number): () => number {
  let s = (Math.floor(seed * 9301 + 49297) % 233280) + 1;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
}

export function buildStandingFigureGeometry(o: StandingFigureOpts = {}): THREE.BufferGeometry {
  const outfit = o.outfit ?? 'vest';
  const pose = o.pose ?? 'stand';
  const r = rng(o.seed ?? 1);
  const d = o.detail ?? 1;
  const sides = Math.max(5, Math.round(7 * d));
  const acc = new Acc();
  const H = 1.72 * (0.95 + r() * 0.1);
  const k = H / 1.72;
  const skin = lin(SKIN[Math.floor(r() * SKIN.length)]);
  const pants = lin(PANTS[Math.floor(r() * PANTS.length)]);
  const boots = lin(outfit === 'winter' ? 0x3a2a20 : 0x1a1c20);
  const winter = outfit === 'winter';
  const jacket = lin(outfit === 'vest' || outfit === 'marshal' ? 0x23293a : JACKETS[Math.floor(r() * JACKETS.length)]);
  const vest: RGB | null = outfit === 'vest' ? lin(0xd4ec2a) : outfit === 'marshal' ? lin(0xff7418) : null;
  const reflect = lin(0xd8dde2);
  const bulk = winter ? 1.18 : 1;

  /* 腿 + 靴子 */
  const hipY = 0.92 * k;
  for (const s of [1, -1]) {
    const top = V(s * 0.095, hipY, 0);
    const knee = V(s * 0.1, 0.5 * k, 0.015);
    const ankle = V(s * 0.1, 0.1, -0.005);
    acc.geo(sweep([top, knee, ankle], [0.085 * bulk, 0.065 * bulk, 0.055], sides, V(0, 0, 1), false, false), pants);
    acc.geo(new THREE.BoxGeometry(0.11, 0.11, 0.25), boots, mat(V(s * 0.1, 0.055, 0.04)));
  }

  /* 躯干（放样）：胯 → 腰 → 胸 → 肩 */
  const shY = 1.42 * k;
  // 截面按高度分段线性插值；颜色分界处都放一环，条带边缘才干净。
  const prof: [number, number, number][] = [
    [hipY - 0.04, 0.18, 0.12],
    [hipY + 0.12, 0.17, 0.115],
    [1.2 * k, 0.19, 0.125],
    [shY - 0.03, 0.2, 0.11],
  ];
  const at = (y: number): [number, number] => {
    for (let i = 0; i < prof.length - 1; i++) {
      const [y0, a0, b0] = prof[i];
      const [y1, a1, b1] = prof[i + 1];
      if (y <= y1) {
        const t = clamp((y - y0) / (y1 - y0), 0, 1);
        return [a0 + (a1 - a0) * t, b0 + (b1 - b0) * t];
      }
    }
    return [prof[prof.length - 1][1], prof[prof.length - 1][2]];
  };
  const ys = new Set<number>(prof.map((q) => q[0]));
  const span = shY - hipY;
  if (vest) for (const f of [0.02 / span, 0.22, 0.3, 0.5, 0.58]) ys.add(hipY + f * span);
  if (winter) for (let y = hipY; y < shY - 0.05; y += 0.11 * k) ys.add(y);
  ys.add(hipY + 0.04);
  const rings = [...ys].sort((x, y) => x - y).map((y) => {
    const [a, b] = at(y);
    return { c: V(0, y, 0), a: a * bulk, b: b * bulk, e: 2.4 };
  });
  rings.push({ c: V(0, shY + 0.03, -0.005), a: 0.09, b: 0.07, e: 2 });
  const torso = loft(rings, Math.max(8, Math.round(12 * d)), true, true);
  acc.geo(
    torso,
    (p) => {
      if (winter) {
        // 羽绒服的横向绗缝：深浅相间。
        const band = Math.floor((p.y - hipY + 0.001) / (0.11 * k));
        return band % 2 === 0 ? jacket : mix(jacket, [0, 0, 0], 0.18);
      }
      if (vest && p.y > hipY + 0.02 && p.y < shY - 0.02) {
        // 反光条：两道横条。
        const y = (p.y - hipY) / (shY - hipY);
        if ((y > 0.22 && y < 0.3) || (y > 0.5 && y < 0.58)) return reflect;
        return vest;
      }
      if (vest && p.y >= shY - 0.02 && Math.abs(p.x) > 0.1) return vest; // 肩带
      return p.y < hipY + 0.04 ? pants : jacket;
    },
    undefined,
    0,
    true,
  );

  /* 头、脖子、帽子 */
  const headC = V(0, shY + 0.2 * k, 0.01);
  acc.geo(new THREE.CylinderGeometry(0.05, 0.055, 0.1, sides), skin, mat(V(0, shY + 0.06, 0)));
  {
    const g = new THREE.SphereGeometry(0.105, Math.max(6, Math.round(9 * d)), Math.max(5, Math.round(7 * d)));
    g.scale(0.92, 1.08, 1);
    acc.geo(g, skin, mat(headC));
  }
  const hatRoll = r();
  if (winter) {
    // 毛线帽 + 球 + 围巾。
    const hatCol = lin(JACKETS[Math.floor(r() * JACKETS.length)]);
    const hat = new THREE.SphereGeometry(0.112, Math.max(6, Math.round(9 * d)), 4, 0, Math.PI * 2, 0, Math.PI * 0.5);
    hat.scale(0.95, 1.15, 1.03);
    acc.geo(hat, hatCol, mat(headC.clone().add(V(0, 0.015, -0.005))));
    acc.geo(new THREE.CylinderGeometry(0.108, 0.108, 0.035, Math.max(6, Math.round(9 * d))), mix(hatCol, [1, 1, 1], 0.5), mat(headC.clone().add(V(0, 0.02, -0.003))));
    acc.geo(new THREE.SphereGeometry(0.035, 5, 4), lin(0xf2f2f0), mat(headC.clone().add(V(0, 0.15, -0.01))));
    acc.geo(new THREE.TorusGeometry(0.075, 0.03, 4, Math.max(6, Math.round(9 * d))).rotateX(Math.PI / 2), mix(hatCol, [0.8, 0.8, 0.8], 0.3), mat(V(0, shY + 0.07, 0.005)));
  } else if (outfit === 'vest' || outfit === 'marshal' || hatRoll < 0.5) {
    // 棒球帽。
    const capCol = outfit === 'marshal' ? lin(0xff7418) : outfit === 'vest' ? lin(0x23293a) : lin(JACKETS[Math.floor(r() * JACKETS.length)]);
    const cap = new THREE.SphereGeometry(0.11, Math.max(6, Math.round(9 * d)), 3, 0, Math.PI * 2, 0, Math.PI * 0.45);
    cap.scale(0.95, 0.9, 1.02);
    acc.geo(cap, capCol, mat(headC.clone().add(V(0, 0.03, 0))));
    acc.geo(new THREE.BoxGeometry(0.16, 0.012, 0.09), capCol, mat(headC.clone().add(V(0, 0.045, 0.12)), eul(0.12, 0, 0)));
  }

  /* 手臂 */
  const sleeve = vest ? jacket : jacket;
  const armR = 0.05 * bulk;
  const shoulder = (s: number): THREE.Vector3 => V(s * 0.205 * bulk, shY - 0.05, 0);
  const arm = (s: number, elbow: THREE.Vector3, hand: THREE.Vector3): void => {
    const sh = shoulder(s);
    acc.geo(sweep([sh, elbow, hand], [armR, armR * 0.88, armR * 0.75], sides, V(0, 0, 1), true, false), sleeve);
    acc.geo(new THREE.SphereGeometry(0.045, 5, 4), winter ? lin(0x2a2a30) : skin, mat(hand));
  };
  // 右手（−x）做动作，左手（+x）下垂或抱臂。
  if (pose === 'arms') {
    for (const s of [1, -1]) arm(s, V(s * 0.24 * bulk, shY - 0.3, 0.06), V(-s * 0.08, shY - 0.27, 0.16));
  } else {
    arm(1, V(0.25 * bulk, shY - 0.3, -0.01), V(0.26 * bulk, shY - 0.58 * k, 0.03));
    if (pose === 'stand') arm(-1, V(-0.25 * bulk, shY - 0.3, -0.01), V(-0.26 * bulk, shY - 0.58 * k, 0.03));
    else {
      const hand = V(-0.34 * bulk, shY + 0.42 * k, 0.05);
      arm(-1, V(-0.34 * bulk, shY + 0.04, 0.02), hand);
      if (pose === 'flag') {
        // 旗杆 + 旗面（两面各一层，免得背面看不见）。
        const top = hand.clone().add(V(-0.08, 0.62, 0));
        const bot = hand.clone().add(V(0.03, -0.25, 0));
        const dir = top.clone().sub(bot);
        const len = dir.length();
        const q = new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), dir.normalize());
        acc.geo(new THREE.CylinderGeometry(0.012, 0.012, len, 5), lin(0x3a3a3a), mat(bot.clone().add(top).multiplyScalar(0.5), q));
        const flag = lin(o.flagColor ?? 0xe0453a);
        const fw = 0.55;
        const fh = 0.36;
        const g = new THREE.PlaneGeometry(fw, fh, 3, 1);
        // 旗面微微飘起。
        const pa = g.getAttribute('position') as THREE.BufferAttribute;
        for (let i = 0; i < pa.count; i++) pa.setZ(i, Math.sin(((pa.getX(i) + fw / 2) / fw) * Math.PI * 1.2) * 0.05);
        g.computeVertexNormals();
        const at = top.clone().add(V(-fw / 2 - 0.01, -fh / 2, 0));
        acc.geo(g.clone(), flag, mat(at));
        g.rotateY(Math.PI);
        acc.geo(g, flag, mat(at.clone().add(V(0, 0, -0.004))));
      }
    }
  }
  const geo = acc.build();
  return geo;
}

let sharedMat: THREE.MeshStandardMaterial | null = null;
/** 所有站立人物共用的材质（顶点色，粗糙）。不要 dispose 它，除非整局结束。 */
export function standingFigureMaterial(): THREE.MeshStandardMaterial {
  if (!sharedMat) sharedMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0 });
  return sharedMat;
}

/** 一个现成的网格（投影打开）。数量多时请用 buildStandingFigureGeometry 合批。 */
export function buildStandingFigure(o: StandingFigureOpts = {}): THREE.Mesh {
  const m = new THREE.Mesh(buildStandingFigureGeometry(o), standingFigureMaterial());
  m.castShadow = true;
  m.receiveShadow = true;
  m.name = `figure-${o.outfit ?? 'vest'}-${o.pose ?? 'stand'}`;
  return m;
}

/** 某个配置的三角形数（给物品包估预算）。 */
export function figureTriangles(o: StandingFigureOpts = {}): number {
  const g = buildStandingFigureGeometry(o);
  const n = g.getAttribute('position').count / 3;
  g.dispose();
  return clamp(n, 0, 1e9);
}
