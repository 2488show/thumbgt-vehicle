/**
 * 原来的漫画风：三阶硬光 + 反壳描边。[光] 第 4 轮画面升级改成「低多边形造型 + 真实光照」：
 * - 描边总开关 INK_OUTLINES 关掉：`inked` 只返回实体，`outlineMat` 返回不可见的材质（不产生绘制次数）；
 * - `toonMat` 保留函数名，但返回 MeshStandardMaterial（粗糙度 0.9），其他文件不用改。
 */
import * as THREE from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export const INK = 0x1a1420;

/** Limited dusk palette (sRGB hex). */
export const PAL = {
  skyTop: 0x2b2a5a,
  skyMid: 0x8a3f7c,
  skyLow: 0xf2703a,
  skyHorizon: 0xffc65a,
  sun: 0xfff3c4,
  sunHalo: 0xffd070,
  fog: 0xf0906a,
  mountainFar: 0x6a3d73,
  mountainNear: 0x4a2f63,
  asphalt: 0x4c4659,
  asphaltDark: 0x423d4f,
  paint: 0xf4ecd8,
  paintYellow: 0xf2c24b,
  kerbRed: 0xd8442a,
  grass: 0x4a7a4e,
  grassDark: 0x35603f,
  earth: 0x7a5a48,
  rock: 0x7a6474,
  rockDark: 0x5d4a5e,
  rail: 0xece6da,
  railDark: 0x8e8798,
  tree: 0x2f6a4a,
  treeDark: 0x234d3d,
  trunk: 0x3b2a2a,
  lamp: 0xffe9a8,
  gravel: 0x9c7c5c,
  gravelDark: 0x84664c,
  gravelLight: 0xb39472,
} as const;

let gradient: THREE.DataTexture | null = null;
/** Three hard steps: shadow, half-light, light. */
export const toonGradient = (): THREE.DataTexture => {
  if (gradient) return gradient;
  const data = new Uint8Array([96, 96, 96, 255, 178, 178, 178, 255, 255, 255, 255, 255]);
  const tex = new THREE.DataTexture(data, 3, 1, THREE.RGBAFormat);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  gradient = tex;
  return tex;
};

/** [光] 描边总开关：参考视频没有描边，全部关掉。 */
export const INK_OUTLINES = false;

/** [光] 名字沿用，返回标准材质（粗糙、无金属），在新光照下和其他材质一致。 */
export const toonMat = (opts: THREE.MeshStandardMaterialParameters = {}): THREE.MeshStandardMaterial =>
  new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0, ...opts });

/** sRGB hex → linear rgb triple, for vertex colours. */
const _c = new THREE.Color();
export const lin = (hex: number): [number, number, number] => {
  _c.setHex(hex);
  return [_c.r, _c.g, _c.b];
};

const OUTLINE_VERT = /* glsl */ `
uniform float thickness;
#include <common>
#include <fog_pars_vertex>
void main() {
  #ifdef USE_INSTANCING
    vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
    vec3 n = normalize(normalMatrix * mat3(instanceMatrix) * normal);
  #else
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    vec3 n = normalize(normalMatrix * normal);
  #endif
  // A line of constant width on the page: world thickness grows with distance (thickness is per metre of distance).
  float d = clamp(-mvPosition.z, 2.5, 110.0);
  mvPosition.xyz += n * thickness * d;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;
const OUTLINE_FRAG = /* glsl */ `
uniform vec3 ink;
#include <common>
#include <fog_pars_fragment>
void main() {
  gl_FragColor = vec4(ink, 1.0);
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;

const outlineMats = new Map<number, THREE.ShaderMaterial>();
/** `thickness` is in metres per metre of distance: 0.004 is about three pixels on a phone. */
export const outlineMat = (thickness = 0.004): THREE.ShaderMaterial => {
  const key = Math.round(thickness * 100000);
  let m = outlineMats.get(key);
  if (!m) {
    m = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { thickness: { value: thickness }, ink: { value: new THREE.Color(INK) } }]),
      vertexShader: OUTLINE_VERT,
      fragmentShader: OUTLINE_FRAG,
      side: THREE.BackSide,
      fog: true,
    });
    // [光] 描边关掉时材质不可见：three 会跳过它，不占绘制次数。
    m.visible = INK_OUTLINES;
    outlineMats.set(key, m);
  }
  return m;
};

/** Geometry for an outline hull: positions welded so that hard edges do not split open, with smooth normals. */
export const outlineGeometry = (src: THREE.BufferGeometry): THREE.BufferGeometry => {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', src.getAttribute('position').clone());
  if (src.index) g.setIndex(src.index.clone());
  const welded = mergeVertices(g, 1e-3);
  welded.computeVertexNormals();
  return welded;
};

/** Mesh + its ink hull, as one object. */
export const inked = (geometry: THREE.BufferGeometry, material: THREE.Material, thickness = 0.004): THREE.Group => {
  const group = new THREE.Group();
  group.add(new THREE.Mesh(geometry, material));
  if (INK_OUTLINES) group.add(new THREE.Mesh(outlineGeometry(geometry), outlineMat(thickness)));
  return group;
};

/**
 * Growable triangle soup with per-vertex colour; `build()` gives a flat-shaded geometry. [戊] Stored in growable typed
 * arrays with the face normal written as each triangle goes in: pushing into plain arrays and computing the normals
 * afterwards was most of the time it took to build a course.
 */
export class Soup {
  private pos: Float32Array<ArrayBuffer>;
  private col: Float32Array<ArrayBuffer>;
  private nor: Float32Array<ArrayBuffer>;
  private n = 0;

  /** `triangles`: a first guess at the size, to save regrowing a big soup. */
  constructor(triangles = 256) {
    this.pos = new Float32Array(9 * triangles);
    this.col = new Float32Array(9 * triangles);
    this.nor = new Float32Array(9 * triangles);
  }

  get triangles(): number {
    return this.n / 9;
  }

  private grow(): void {
    const size = this.pos.length * 2;
    const g = (a: Float32Array<ArrayBuffer>): Float32Array<ArrayBuffer> => {
      const b = new Float32Array(size);
      b.set(a);
      return b;
    };
    this.pos = g(this.pos);
    this.col = g(this.col);
    this.nor = g(this.nor);
  }

  tri(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, rgb: [number, number, number]): void {
    if (this.n + 9 > this.pos.length) this.grow();
    const o = this.n;
    const p = this.pos;
    p[o] = a.x;
    p[o + 1] = a.y;
    p[o + 2] = a.z;
    p[o + 3] = b.x;
    p[o + 4] = b.y;
    p[o + 5] = b.z;
    p[o + 6] = c.x;
    p[o + 7] = c.y;
    p[o + 8] = c.z;
    // Face normal (c − b) × (a − b), as BufferGeometry.computeVertexNormals would give a non-indexed triangle.
    const ex = c.x - b.x;
    const ey = c.y - b.y;
    const ez = c.z - b.z;
    const fx = a.x - b.x;
    const fy = a.y - b.y;
    const fz = a.z - b.z;
    let nx = ey * fz - ez * fy;
    let ny = ez * fx - ex * fz;
    let nz = ex * fy - ey * fx;
    const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (l > 0) {
      nx /= l;
      ny /= l;
      nz /= l;
    }
    const q = this.nor;
    const k = this.col;
    for (let i = 0; i < 9; i += 3) {
      q[o + i] = nx;
      q[o + i + 1] = ny;
      q[o + i + 2] = nz;
      k[o + i] = rgb[0];
      k[o + i + 1] = rgb[1];
      k[o + i + 2] = rgb[2];
    }
    this.n += 9;
  }

  /** Quad a-b-c-d (counter-clockwise seen from the visible side). */
  quad(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, rgb: [number, number, number]): void {
    this.tri(a, b, c, rgb);
    this.tri(a, c, d, rgb);
  }

  /** Axis-aligned-in-local-frame box centred at `c` with half extents, rotated by yaw. */
  box(c: THREE.Vector3, hx: number, hy: number, hz: number, yaw: number, rgb: [number, number, number]): void {
    const cs = Math.cos(yaw);
    const sn = Math.sin(yaw);
    const P = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(c.x + x * cs + z * sn, c.y + y, c.z - x * sn + z * cs);
    const v = [P(-hx, -hy, -hz), P(hx, -hy, -hz), P(hx, hy, -hz), P(-hx, hy, -hz), P(-hx, -hy, hz), P(hx, -hy, hz), P(hx, hy, hz), P(-hx, hy, hz)];
    this.quad(v[1], v[0], v[3], v[2], rgb); // -z
    this.quad(v[4], v[5], v[6], v[7], rgb); // +z
    this.quad(v[0], v[4], v[7], v[3], rgb); // -x
    this.quad(v[5], v[1], v[2], v[6], rgb); // +x
    this.quad(v[3], v[7], v[6], v[2], rgb); // +y
    this.quad(v[0], v[1], v[5], v[4], rgb); // -y
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    // Nothing drawn: keep the geometry valid (a zero-size triangle) rather than empty.
    const n = Math.max(9, this.n);
    g.setAttribute('position', new THREE.BufferAttribute(this.pos.slice(0, n), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(this.nor.slice(0, n), 3));
    g.setAttribute('color', new THREE.BufferAttribute(this.col.slice(0, n), 3));
    g.computeBoundingSphere();
    return g;
  }
}

/** Small deterministic PRNG. */
export const rng = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/** Cheap value noise, 2 octaves, in [-1, 1]. */
export const noise2 = (x: number, z: number): number => {
  const h = (ix: number, iz: number): number => {
    let n = (ix * 374761393 + iz * 668265263) | 0;
    n = (n ^ (n >> 13)) * 1274126177;
    return (((n ^ (n >> 16)) >>> 0) / 4294967296) * 2 - 1;
  };
  const oct = (px: number, pz: number): number => {
    const ix = Math.floor(px);
    const iz = Math.floor(pz);
    const fx = px - ix;
    const fz = pz - iz;
    const ux = fx * fx * (3 - 2 * fx);
    const uz = fz * fz * (3 - 2 * fz);
    const a = h(ix, iz);
    const b = h(ix + 1, iz);
    const c = h(ix, iz + 1);
    const d = h(ix + 1, iz + 1);
    return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
  };
  return oct(x, z) * 0.67 + oct(x * 2.13 + 11.7, z * 2.13 - 5.3) * 0.33;
};
