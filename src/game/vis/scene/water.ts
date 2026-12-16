/**
 * 水面和冰面。
 * - 河：沿一条折线的带状网格，宽度可变（末端可以放宽成一个小湖）。风格化的青绿水（参考 v030 / v031）：
 *   深处偏蓝、浅处偏青，表面有顺流的碎波纹，岸边和石头周围有白色水花（顶点属性 aFoam 标出哪里起水花）。
 * - 冰湖：雪图冰面路段两侧的平冰（参考 v081），很光滑，反射天空；带一点裂纹和吹上去的雪。
 */
import * as THREE from 'three';
import { sceneUniforms } from './material';
import { visQuality } from '../quality';

export interface RiverSpec {
  /** 河道中心线（xz），从上游到下游。 */
  path: THREE.Vector2[];
  /** 沿河道每个点的水面宽度（米），和 path 一一对应。 */
  widths: number[];
  /** 水面高度。 */
  level: number;
}

const WATER_VERT_PARS = /* glsl */ `
attribute float aFoam;
attribute float aFlow;
varying float vFoam;
varying float vFlow;
varying vec3 vWPos;
`;
const WATER_FRAG_PARS = /* glsl */ `
uniform float uTime;
varying float vFoam;
varying float vFlow;
varying vec3 vWPos;
float wHash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float wNoise(vec2 p){
  vec2 i = floor(p); vec2 f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(wHash(i), wHash(i+vec2(1,0)), f.x), mix(wHash(i+vec2(0,1)), wHash(i+vec2(1,1)), f.x), f.y);
}
`;

/** 河水材质：光照、雾都照常吃（MeshStandardMaterial），颜色和水花在片元里加。 */
export const riverMaterial = (): THREE.MeshStandardMaterial => {
  const mat = new THREE.MeshStandardMaterial({ color: 0x2b8c92, roughness: 0.22, metalness: 0.0 });
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = sceneUniforms.uTime;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>\n${WATER_VERT_PARS}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n vFoam = aFoam; vFlow = aFlow; vWPos = (modelMatrix * vec4(position, 1.0)).xyz;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\n${WATER_FRAG_PARS}`)
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          // 顺流的条纹波：沿流向拉长的噪声，往下游流动
          vec2 p = vWPos.xz;
          float t = uTime;
          float n1 = wNoise(vec2(p.x * 0.22, p.y * 0.22) + vec2(t * 0.35, t * 0.21));
          float n2 = wNoise(vec2(p.x * 0.9, p.y * 0.9) - vec2(t * 0.7, t * 0.45));
          vec3 deep = vec3(0.020, 0.135, 0.20);
          vec3 shallow = vec3(0.045, 0.36, 0.38);
          diffuseColor.rgb = mix(deep, shallow, clamp(0.35 + 0.5 * vFlow + 0.25 * (n1 - 0.5), 0.0, 1.0));
          // 水花：岸边和石头周围（aFoam），被噪声打碎成一块块白
          float foam = smoothstep(0.35, 0.75, vFoam * (0.55 + 0.75 * n2) + 0.25 * n1 * vFoam);
          float spark = smoothstep(0.78, 0.92, n2) * 0.25 * (1.0 - vFoam);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.92, 0.93), clamp(foam + spark, 0.0, 1.0));
        }`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>\n roughnessFactor = mix(roughnessFactor, 0.85, smoothstep(0.35, 0.75, vFoam));`,
      );
  };
  mat.customProgramCacheKey = () => 'scene-river';
  return mat;
};

/** 河道在弧长比例 u（0..1）处的水面宽度。 */
export const riverWidthAt = (spec: RiverSpec, u: number): number => {
  const f = Math.min(1, Math.max(0, u)) * (spec.widths.length - 1);
  const i = Math.min(spec.widths.length - 2, Math.floor(f));
  const t = f - i;
  const s = t * t * (3 - 2 * t);
  return spec.widths[i] + (spec.widths[i + 1] - spec.widths[i]) * s;
};

/**
 * 河面网格。`foamAt(x, z, edge)` 给出某点的水花强度（0..1），edge 是到岸边的距离（米）。
 * 网格沿河每 `step` 米一排，横向 `cols` 列。
 */
export const riverGeometry = (spec: RiverSpec, foamAt: (x: number, z: number, edge: number) => number): THREE.BufferGeometry => {
  const step = visQuality() === 'low' ? 3 : 1.6;
  // 把折线按弧长重采样
  const curve = new THREE.SplineCurve(spec.path);
  const len = curve.getLength();
  const rows = Math.max(2, Math.ceil(len / step));
  const pos: number[] = [];
  const foam: number[] = [];
  const flow: number[] = [];
  const idx: number[] = [];
  const maxW = Math.max(...spec.widths);
  const cols = Math.max(6, Math.ceil(maxW / (visQuality() === 'low' ? 4 : 2)));
  const widthAt = (u: number): number => riverWidthAt(spec, u);
  for (let r = 0; r <= rows; r++) {
    const u = r / rows;
    const p = curve.getPointAt(u);
    const tg = curve.getTangentAt(u);
    const nx = -tg.y;
    const nz = tg.x;
    const w = widthAt(u);
    for (let c = 0; c <= cols; c++) {
      const v = c / cols - 0.5;
      // 岸边不规则：横向偏移带一点噪声
      const x = p.x + nx * v * w;
      const z = p.y + nz * v * w;
      pos.push(x, spec.level, z);
      const edge = (0.5 - Math.abs(v)) * w;
      foam.push(foamAt(x, z, edge));
      flow.push(1 - Math.abs(v) * 2);
    }
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const a = r * (cols + 1) + c;
      const b = a + 1;
      const d = a + cols + 1;
      const e = d + 1;
      idx.push(a, b, d, b, e, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aFoam', new THREE.Float32BufferAttribute(foam, 1));
  g.setAttribute('aFlow', new THREE.Float32BufferAttribute(flow, 1));
  g.setIndex(idx);
  g.computeVertexNormals();
  // 网格可能翻面：保证法线朝上
  const nrm = g.getAttribute('normal');
  for (let i = 0; i < nrm.count; i++) nrm.setXYZ(i, 0, 1, 0);
  g.computeBoundingSphere();
  return g;
};

/* ── 冰湖 ── */
let iceTex: THREE.CanvasTexture | null = null;
/** 冰面贴图：淡蓝底，白色裂纹，吹散的雪斑。 */
const getIceTex = (): THREE.CanvasTexture => {
  if (iceTex) return iceTex;
  const S = 512;
  const cv = document.createElement('canvas');
  cv.width = S;
  cv.height = S;
  const g = cv.getContext('2d') as CanvasRenderingContext2D;
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, S, S);
  let seed = 11;
  const r = (): number => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  // 深一点的冰斑
  for (let i = 0; i < 40; i++) {
    g.fillStyle = `rgba(170,195,220,${0.12 + r() * 0.12})`;
    g.beginPath();
    g.ellipse(r() * S, r() * S, 20 + r() * 70, 10 + r() * 30, r() * 3, 0, Math.PI * 2);
    g.fill();
  }
  // 裂纹
  g.strokeStyle = 'rgba(255,255,255,0.85)';
  for (let i = 0; i < 26; i++) {
    let x = r() * S;
    let y = r() * S;
    let a = r() * Math.PI * 2;
    g.lineWidth = 0.6 + r() * 1.3;
    g.beginPath();
    g.moveTo(x, y);
    for (let k = 0; k < 10; k++) {
      a += (r() - 0.5) * 1.1;
      x += Math.cos(a) * (6 + r() * 16);
      y += Math.sin(a) * (6 + r() * 16);
      g.lineTo(x, y);
    }
    g.stroke();
  }
  // 吹上去的雪：长条的白
  for (let i = 0; i < 60; i++) {
    g.fillStyle = `rgba(255,255,255,${0.25 + r() * 0.35})`;
    g.beginPath();
    g.ellipse(r() * S, r() * S, 12 + r() * 40, 2 + r() * 5, 0.4 + r() * 0.2, 0, Math.PI * 2);
    g.fill();
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  iceTex = tex;
  return tex;
};

export const iceMaterial = (): THREE.MeshStandardMaterial =>
  new THREE.MeshStandardMaterial({
    color: 0xc8dcee,
    map: getIceTex(),
    roughness: 0.08,
    metalness: 0.05,
    envMapIntensity: 1.2,
  });

/** 椭圆形的平冰面（中心、长轴方向、半长、半宽），uv 按世界坐标每 24 米铺一次。 */
export const iceLakeGeometry = (cx: number, cz: number, y: number, dirX: number, dirZ: number, halfLen: number, halfWid: number, seed: number): THREE.BufferGeometry => {
  const seg = 48;
  const pos: number[] = [cx, y, cz];
  const uv: number[] = [cx / 24, cz / 24];
  const idx: number[] = [];
  const nx = -dirZ;
  const nz = dirX;
  for (let k = 0; k < seg; k++) {
    const a = (k / seg) * Math.PI * 2;
    const wob = 1 + 0.1 * Math.sin(a * 3 + seed) + 0.06 * Math.sin(a * 7 + seed * 2.3);
    const lx = Math.cos(a) * halfLen * wob;
    const lz = Math.sin(a) * halfWid * wob;
    const x = cx + dirX * lx + nx * lz;
    const z = cz + dirZ * lx + nz * lz;
    pos.push(x, y, z);
    uv.push(x / 24, z / 24);
    idx.push(0, 1 + ((k + 1) % seg), 1 + k);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  const nrm = g.getAttribute('normal');
  for (let i = 0; i < nrm.count; i++) nrm.setXYZ(i, 0, 1, 0);
  g.computeBoundingSphere();
  return g;
};
