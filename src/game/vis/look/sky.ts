/**
 * [光] 程序生成的天空：天顶蓝 → 地平线暖白的渐变、太阳一侧更暖、远处薄云（被太阳从侧面照亮）、太阳光晕和日轮。
 * 日轮是 HDR（远大于 1），后期的泛光和光柱从它这里取光。
 *
 * 同一个着色器也用来生成场景环境贴图（PMREM）：车漆、玻璃、水面、冰的反射，以及标准材质的天光。
 */
import * as THREE from 'three';
import type { LookPreset } from './presets';

export interface SkyUniforms {
  [k: string]: THREE.IUniform;
  uZenith: { value: THREE.Color };
  uMid: { value: THREE.Color };
  uHorizon: { value: THREE.Color };
  uHorizonSun: { value: THREE.Color };
  uHalo: { value: THREE.Color };
  uSunCol: { value: THREE.Color };
  uCloudCol: { value: THREE.Color };
  uGround: { value: THREE.Color };
  uSunDir: { value: THREE.Vector3 };
  uCloud: { value: number };
  /** 日轮亮度（环境贴图里调低，免得反射里一个刺眼的点）。 */
  uSunDisc: { value: number };
  /** [气氛] 0..1：太阳周围的大片柔光（雪雾里的太阳）。 */
  uSunHaze: { value: number };
  uTime: { value: number };
}

export const makeSkyUniforms = (): SkyUniforms => ({
  uZenith: { value: new THREE.Color() },
  uMid: { value: new THREE.Color() },
  uHorizon: { value: new THREE.Color() },
  uHorizonSun: { value: new THREE.Color() },
  uHalo: { value: new THREE.Color() },
  uSunCol: { value: new THREE.Color() },
  uCloudCol: { value: new THREE.Color() },
  uGround: { value: new THREE.Color() },
  uSunDir: { value: new THREE.Vector3(0, 0.3, 1).normalize() },
  uCloud: { value: 0.5 },
  uSunDisc: { value: 1 },
  uSunHaze: { value: 0 },
  uTime: { value: 0 },
});

/** 把一套预设写进天空 uniform（颜色转线性）。 */
export const applySkyPreset = (u: SkyUniforms, p: LookPreset): void => {
  u.uZenith.value.setHex(p.skyZenith);
  u.uMid.value.setHex(p.skyMid);
  u.uHorizon.value.setHex(p.skyHorizon);
  u.uHorizonSun.value.setHex(p.skyHorizonSun);
  u.uHalo.value.setHex(p.sunHalo);
  u.uSunCol.value.setHex(p.sunColor);
  u.uCloudCol.value.setHex(p.cloudColor);
  u.uGround.value.setHex(p.fogColor).multiplyScalar(0.55);
  u.uCloud.value = p.cloud;
  u.uSunHaze.value = p.sunHaze;
};

const SKY_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 p = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
  gl_Position = vec4( p.xy, p.w * 0.999999, p.w ); // 永远在最远处
}`;

const SKY_FRAG = /* glsl */ `
uniform vec3 uZenith, uMid, uHorizon, uHorizonSun, uHalo, uSunCol, uCloudCol, uGround, uSunDir;
uniform float uCloud, uSunDisc, uSunHaze, uTime;
varying vec3 vDir;
float hash( vec2 p ) { return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453 ); }
float vnoise( vec2 p ) {
  vec2 i = floor( p ); vec2 f = fract( p ); f = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( hash( i ), hash( i + vec2( 1, 0 ) ), f.x ), mix( hash( i + vec2( 0, 1 ) ), hash( i + vec2( 1, 1 ) ), f.x ), f.y );
}
float fbm( vec2 p ) {
  float a = 0.0, w = 0.5;
  for ( int i = 0; i < 4; i ++ ) { a += vnoise( p ) * w; p = p * 2.07 + vec2( 3.1, -1.7 ); w *= 0.5; }
  return a;
}
void main() {
  vec3 d = normalize( vDir );
  float h = d.y;
  float sunDot = dot( d, uSunDir );
  // 太阳方位上的地平线更暖（只看水平方向的夹角）。
  vec2 dh = normalize( d.xz + 1e-5 );
  vec2 sh = normalize( uSunDir.xz + 1e-5 );
  float az = dot( dh, sh ) * 0.5 + 0.5;
  vec3 horizon = mix( uHorizon, uHorizonSun, pow( az, 4.0 ) * 0.8 );
  float hp = max( h, 0.0 );
  vec3 c = mix( horizon, uMid, smoothstep( 0.0, 0.22, hp ) );
  c = mix( c, uZenith, smoothstep( 0.18, 0.75, hp ) );
  // 远处薄云：拉长的条云，地平线附近更密，被太阳那一侧照亮。
  if ( uCloud > 0.0 && h > 0.0 ) {
    vec2 uv = d.xz / ( h + 0.18 );
    uv = vec2( uv.x * 0.55 + uv.y * 0.2, uv.y * 1.6 - uv.x * 0.15 ) * 1.3 + vec2( uTime * 0.004, 0.0 );
    float n = fbm( uv );
    float band = smoothstep( 0.02, 0.12, h ) * ( 1.0 - smoothstep( 0.35, 0.8, h ) );
    float m = smoothstep( 0.58 - 0.24 * uCloud, 0.8, n ) * band * min( 1.0, uCloud * 1.6 );
    float lit = 0.75 + 0.5 * pow( max( sunDot, 0.0 ), 4.0 );
    vec3 cc = mix( horizon, uCloudCol, 0.7 ) * lit;
    cc += uHalo * pow( max( sunDot, 0.0 ), 12.0 ) * 0.8;
    c = mix( c, cc, m * 0.85 );
  }
  // 太阳光晕（宽、柔）+ 日冕 + 日轮（HDR）。
  float a = max( sunDot, 0.0 );
  c += uHalo * ( pow( a, 8.0 ) * 0.2 + pow( a, 64.0 ) * 0.55 );
  // [气氛] 雪雾把太阳散开：一大团暖白柔光，地平线附近更宽（雾层更厚）。
  if ( uSunHaze > 0.0 ) {
    float lowK = 1.0 - smoothstep( 0.0, 0.45, hp );
    c += uHalo * uSunHaze * ( pow( a, 3.0 ) * ( 0.22 + 0.25 * lowK ) + pow( a, 20.0 ) * 0.6 + pow( a, 160.0 ) * 1.2 );
  }
  c += uSunCol * pow( a, 600.0 ) * 3.0 * uSunDisc;
  c = mix( c, uSunCol * 24.0 * uSunDisc, smoothstep( 0.99935, 0.99965, sunDot ) * step( 0.001, uSunDisc ) );
  // 地平线以下：雾色渐暗（几乎不会露出来）。
  c = mix( c, uGround, smoothstep( 0.0, -0.12, h ) );
  gl_FragColor = vec4( c, 1.0 );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export const makeSkyMaterial = (u: SkyUniforms): THREE.ShaderMaterial =>
  new THREE.ShaderMaterial({
    uniforms: u,
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: true,
    fog: false,
  });

/** 天空球：每帧跟着相机走，画在最远处。 */
export const makeSkyMesh = (u: SkyUniforms): THREE.Mesh => {
  const geo = new THREE.SphereGeometry(100, 48, 24);
  const mesh = new THREE.Mesh(geo, makeSkyMaterial(u));
  mesh.name = 'look-sky';
  mesh.frustumCulled = false;
  mesh.renderOrder = -100;
  mesh.userData.lookSky = true;
  return mesh;
};

/* ───────── 场景环境贴图 ───────── */

const envCache = new Map<string, THREE.Texture>();
let pmrem: THREE.PMREMGenerator | null = null;

/** 用天空着色器（日轮调暗）生成 PMREM 环境贴图。按 key 缓存。 */
export const buildSkyEnv = (renderer: THREE.WebGLRenderer, key: string, p: LookPreset, sunDir: THREE.Vector3): THREE.Texture => {
  const hit = envCache.get(key);
  if (hit) return hit;
  if (!pmrem) pmrem = new THREE.PMREMGenerator(renderer);
  const u = makeSkyUniforms();
  applySkyPreset(u, p);
  u.uSunDir.value.copy(sunDir);
  u.uSunDisc.value = 0.12 * p.sunDisc;
  const scene = new THREE.Scene();
  const mat = makeSkyMaterial(u);
  mat.depthTest = false;
  const geo = new THREE.SphereGeometry(50, 32, 16);
  scene.add(new THREE.Mesh(geo, mat));
  // 地面：下半球是暗一点的暖灰（地面反光），让车底和车侧下部不会反射出天空。
  const ground = new THREE.Mesh(
    new THREE.CircleGeometry(48, 24).rotateX(-Math.PI / 2).translate(0, -2, 0),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(p.hemiGround).multiplyScalar(0.6), side: THREE.DoubleSide }),
  );
  scene.add(ground);
  const prevTarget = renderer.getRenderTarget();
  const rt = pmrem.fromScene(scene, 0, 0.1, 200);
  renderer.setRenderTarget(prevTarget);
  geo.dispose();
  mat.dispose();
  ground.geometry.dispose();
  (ground.material as THREE.Material).dispose();
  envCache.set(key, rt.texture);
  return rt.texture;
};
