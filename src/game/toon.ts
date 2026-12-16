/**
 * The comic look: flat colour in three hard steps of light, and ink outlines drawn as an inverted hull (the mesh's
 * back faces, pushed out along smoothed normals and painted black).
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

export const toonMat = (opts: THREE.MeshToonMaterialParameters = {}): THREE.MeshToonMaterial => new THREE.MeshToonMaterial({ gradientMap: toonGradient(), ...opts });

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
  group.add(new THREE.Mesh(outlineGeometry(geometry), outlineMat(thickness)));
  return group;
};

/** Growable triangle soup with per-vertex colour; `build()` gives a flat-shaded geometry. */
export class Soup {
  private pos: number[] = [];
  private col: number[] = [];

  get triangles(): number {
    return this.pos.length / 9;
  }

  tri(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, rgb: [number, number, number]): void {
    this.pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    for (let i = 0; i < 3; i++) this.col.push(rgb[0], rgb[1], rgb[2]);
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
    if (this.pos.length === 0) {
      // Nothing drawn: keep the geometry valid (a zero-size triangle) rather than empty.
      this.pos.push(0, 0, 0, 0, 0, 0, 0, 0, 0);
      this.col.push(0, 0, 0, 0, 0, 0, 0, 0, 0);
    }
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.computeVertexNormals();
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
