/**
 * [气氛] 飘雪：围着镜头的一团雪花，一次绘制（实例化的四边形）。
 *
 * - 雪花在世界里固定（按时间往下落、被风吹、左右飘），用 mod 把它们折回镜头附近的一个盒子里，所以镜头怎么走身边都有雪；
 *   盒子中心放在镜头前方，视野里的雪多、身后的少。
 * - 每片雪花画成一条「胶囊」：从现在的位置往回拉到 (雪花速度 − 镜头速度) × 快门时间，车开得快时近处的雪拉成丝。
 * - 大小有远近：近处大而软，远处小（不小于约 0.8 像素，更小就降不透明度，免得闪）。离镜头 0.9 m 以内淡掉
 *   （车内视角风挡以内不会有雪），盒子边缘淡掉（折回时不会突然冒出来）。
 * - 受光：和 Fx.ts 的粒子一样从场景里找太阳和半球光，另加逆光时的前向散射（看向太阳时雪花发暖白光）；
 *   受雾：ShaderMaterial 开了 fog，走 look/fog.ts 换过的雾片段（距离雾、高度雾、向阳暖雾都对）。
 * - 下多少雪由 Look 的预设决定（`lookSnowfall()`：雪林 1、木屋村 1.25、塞拉隆达雪区 0.85、其余 0，生态区过渡时跟着渐变）。
 * - 画质档：high 6000 片、mid 3000 片、low 关。
 *
 * Game.ts 里只有三行：`new Weather(scene)`、每帧 `weather.update(dt, camera)`、（需要时）`weather.dispose()`。
 */
import * as THREE from 'three';
import { onQualityChange, visQuality, type VisQuality } from '../quality';
import { lookSnowfall, lookVillage } from './index';

const COUNT: Record<VisQuality, number> = { high: 6000, mid: 3000, low: 0 };
/** 盒子边长（米）。 */
const BOX = 36;
/** 盒子中心在镜头前方多远（水平）。 */
const AHEAD = 11;

const VERT = /* glsl */ `
attribute vec2 corner;
attribute vec4 aSeed;
uniform vec3 uCentre;
uniform float uBox, uTime, uFall, uSize, uShutter, uPixK, uNear;
uniform vec3 uWind, uCamVel;
varying vec2 vLocal;
varying float vLen, vRad, vAlpha, vBack;
#include <fog_pars_vertex>
float h1( float n ) { return fract( sin( n ) * 43758.5453 ); }
void main() {
  float id = aSeed.w * 997.0;
  float sz = h1( id + 1.7 );
  float ph = h1( id + 3.1 ) * 6.2831;
  // 大片落得快一点；每片自己左右、前后飘。
  float fall = uFall * ( 0.65 + 0.7 * sz );
  float sw = 0.45 + 0.4 * h1( id + 5.3 );
  float w1 = 0.8 + 0.6 * h1( id + 7.9 );
  vec3 drift = uWind * uTime + vec3( sin( uTime * w1 + ph ) * sw, - fall * uTime, cos( uTime * w1 * 0.8 + ph * 1.3 ) * sw );
  vec3 vel = uWind + vec3( cos( uTime * w1 + ph ) * sw * w1, - fall, - sin( uTime * w1 * 0.8 + ph * 1.3 ) * sw * w1 * 0.8 );
  vec3 rel = aSeed.xyz * uBox + drift - uCentre;
  vec3 wp = uCentre + mod( rel + 0.5 * uBox, uBox ) - 0.5 * uBox;
  // 到盒子边缘的距离（折回处淡掉）。
  vec3 q = abs( wp - uCentre ) / ( 0.5 * uBox );
  float edge = 1.0 - smoothstep( 0.72, 1.0, max( q.x, max( q.y, q.z ) ) );

  vec4 hv = viewMatrix * vec4( wp, 1.0 );
  float depth = max( - hv.z, 0.01 );
  // 半径：0.6–2.4 cm，大片少；远处至少约 0.8 像素，更小的降不透明度。
  float r = uSize * ( 0.6 + 1.8 * sz * sz );
  float pix = depth * uPixK;
  float minR = pix * 1.1;
  float a = 1.0;
  if ( r < minR ) { a = r / minR; r = minR; }
  // 拉丝：屏幕上的运动 = 雪花速度 − 镜头速度，往回拉快门时间那么长（最长 2.5 m）。
  vec3 mv = mat3( viewMatrix ) * ( vel - uCamVel ) * uShutter;
  float ml = length( mv );
  if ( ml > 2.5 ) { mv *= 2.5 / ml; ml = 2.5; }
  vec3 tail = hv.xyz - mv;
  vec3 axis = tail - hv.xyz;
  float L = length( axis );
  vec3 dir = L > 1e-4 ? axis / L : vec3( 0.0, 1.0, 0.0 );
  vec3 side = cross( dir, normalize( hv.xyz ) );
  float sl = length( side );
  side = sl > 1e-4 ? side / sl : vec3( 1.0, 0.0, 0.0 );
  // 屏幕上的拉丝不短于直径时才当拉丝（否则只是一个圆点）。
  float ext = corner.y * ( L + 2.0 * r ) - r;
  vec3 pos = hv.xyz + side * corner.x * r + dir * ext;
  vLocal = vec2( corner.x * r, ext );
  vLen = L;
  vRad = r;
  // 拉长了的雪花把同样的光摊到更长的一条上。
  a *= mix( 1.0, ( 2.0 * r ) / ( L + 2.0 * r ), 0.75 );
  // 近处淡掉（车内风挡以内没有雪）、盒子边缘淡掉。
  a *= smoothstep( uNear, uNear * 1.9, depth ) * edge;
  vAlpha = a;
  vec4 mvPosition = vec4( pos, 1.0 );
  // 逆光程度在片元里算（要世界方向）：这里只传视线方向。
  vBack = 0.0;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;

const FRAG = /* glsl */ `
uniform vec3 uLight, uSunCol, uSunDir;
uniform float uBackK, uOpacity;
varying vec2 vLocal;
varying float vLen, vRad, vAlpha, vBack;
#include <fog_pars_fragment>
void main() {
  // 到线段 [0, L] 的距离（胶囊）。
  float dy = max( 0.0, max( - vLocal.y, vLocal.y - vLen ) );
  float d = length( vec2( vLocal.x, dy ) ) / vRad;
  float m = 1.0 - smoothstep( 0.25, 1.0, d );
  float a = m * vAlpha * uOpacity;
  if ( a < 0.004 ) discard;
  vec3 col = uLight;
  #ifdef USE_FOG
    // 逆光：看向太阳时，雪花把阳光往前散射，发暖白光（参考 v078 v102 逆光里的雪）。
    vec3 vd = normalize( vFogWorld - cameraPosition );
    float back = pow( max( dot( vd, uSunDir ), 0.0 ), 6.0 );
    col += uSunCol * back * uBackK;
  #endif
  gl_FragColor = vec4( col, a );
  #include <fog_fragment>
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/**
 * 路灯的体积光：在物品包的路灯光晕点（场景里名为 'props:halo' 的点精灵，只读、共用它的几何体）上
 * 再画一层大而软的暖色光团（半径约 2.6 m，加法混合），雪雾里路灯周围一圈发光的空气。受雾（越远越淡）。
 */
const GLOW_VERT = /* glsl */ `
uniform float uScale, uRadius;
varying float vFade;
#include <fog_pars_vertex>
void main() {
  vec4 mvPosition = modelViewMatrix * vec4( position, 1.0 );
  float depth = max( - mvPosition.z, 0.1 );
  gl_PointSize = min( uScale * uRadius / depth, 900.0 );
  // 太近的淡掉（贴脸的一大团不好看）。
  vFade = smoothstep( 2.0, 6.0, depth );
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;
const GLOW_FRAG = /* glsl */ `
uniform vec3 uGlowCol;
varying float vFade;
#include <fog_pars_fragment>
void main() {
  vec2 d = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot( d, d );
  if ( r2 > 1.0 ) discard;
  float g = exp( - r2 * 5.0 ) - 0.0067;
  vec3 col = uGlowCol * g * vFade;
  #ifdef USE_FOG
    if ( uHFog.w > 0.0 ) col *= 1.0 - 0.7 * lookFog( vFogWorld ).a;
  #endif
  gl_FragColor = vec4( col, 1.0 );
}`;

const _fwd = new THREE.Vector3();
const _vel = new THREE.Vector3();

export class Weather {
  readonly mesh: THREE.Mesh;
  private readonly geo: THREE.InstancedBufferGeometry;
  private readonly mat: THREE.ShaderMaterial;
  private max = 0;
  private time = 0;
  private sun: THREE.DirectionalLight | null = null;
  private hemi: THREE.HemisphereLight | null = null;
  private readonly lastCam = new THREE.Vector3();
  private hasLast = false;
  private readonly camVel = new THREE.Vector3();
  private readonly offQuality: () => void;
  /** 路灯体积光（共用物品包光晕点的几何体）。 */
  private readonly glowMat: THREE.ShaderMaterial;
  private glow: THREE.Points | null = null;
  private haloSrc: THREE.Points | null = null;
  private haloLook = 0;

  constructor(private readonly scene: THREE.Scene) {
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('corner', new THREE.Float32BufferAttribute([-1, 0, 1, 0, -1, 1, 1, 1], 2));
    // three 要一个 position 才肯画（不用它）。
    geo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(12), 3));
    geo.setIndex([0, 1, 2, 2, 1, 3]);
    this.geo = geo;
    this.mat = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.merge([
        THREE.UniformsLib.fog,
        {
          uCentre: { value: new THREE.Vector3() },
          uBox: { value: BOX },
          uTime: { value: 0 },
          uFall: { value: 1.25 },
          uSize: { value: 0.024 },
          uShutter: { value: 1 / 40 },
          uPixK: { value: 0.002 },
          uNear: { value: 0.9 },
          uWind: { value: new THREE.Vector3(1.4, 0, 0.5) },
          uCamVel: { value: new THREE.Vector3() },
          uLight: { value: new THREE.Color(1, 1, 1) },
          uSunCol: { value: new THREE.Color(1, 0.85, 0.6) },
          uSunDir: { value: new THREE.Vector3(0, 0.3, 1) },
          uBackK: { value: 1 },
          uOpacity: { value: 0.9 },
        },
      ]),
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthWrite: false,
      // 四边形的绕向随拉丝方向变，两面都画。
      side: THREE.DoubleSide,
      fog: true,
    });
    // merge 会克隆 uniform：look/fog.ts 的共享 uniform 是普通对象，克隆后仍是同一个引用吗？保险起见重新指回去。
    const lib = THREE.UniformsLib.fog as Record<string, THREE.IUniform>;
    for (const k of ['uHFog', 'uFogSun', 'uFogSunCol']) if (lib[k]) this.mat.uniforms[k] = { value: lib[k].value };
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.name = 'weather-snow';
    this.mesh.frustumCulled = false;
    // 透明物体里最先画：风挡玻璃、尘雾画在它上面。
    this.mesh.renderOrder = -1;
    this.mesh.visible = false;
    scene.add(this.mesh);
    this.glowMat = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.merge([
        THREE.UniformsLib.fog,
        { uScale: { value: 400 }, uRadius: { value: 2.6 }, uGlowCol: { value: new THREE.Color(1, 0.72, 0.36) } },
      ]),
      vertexShader: GLOW_VERT,
      fragmentShader: GLOW_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: true,
    });
    for (const k of ['uHFog', 'uFogSun', 'uFogSunCol']) if (lib[k]) this.glowMat.uniforms[k] = { value: lib[k].value };
    this.build(COUNT[visQuality()]);
    this.offQuality = onQualityChange((q) => this.build(COUNT[q]));
  }

  private build(n: number): void {
    if (n === this.max) return;
    this.max = n;
    if (this.geo.getAttribute('aSeed')) this.geo.deleteAttribute('aSeed');
    const seeds = new Float32Array(Math.max(1, n) * 4);
    let s = 12345;
    const rnd = (): number => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
    for (let i = 0; i < n; i++) {
      seeds[i * 4] = rnd();
      seeds[i * 4 + 1] = rnd();
      seeds[i * 4 + 2] = rnd();
      seeds[i * 4 + 3] = (i + 0.5) / n;
    }
    this.geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));
    this.geo.instanceCount = 0;
  }

  private findLights(): void {
    if (this.sun && this.hemi) return;
    this.scene.traverse((o) => {
      if (!this.sun && (o as THREE.DirectionalLight).isDirectionalLight) this.sun = o as THREE.DirectionalLight;
      if (!this.hemi && (o as THREE.HemisphereLight).isHemisphereLight) this.hemi = o as THREE.HemisphereLight;
    });
  }

  /** 找物品包的路灯光晕点，挂上体积光（换赛道后重新找）。 */
  private updateGlow(camera: THREE.PerspectiveCamera, amount: number): void {
    if (this.haloSrc && !this.haloSrc.parent) this.haloSrc = null;
    if (!this.haloSrc && this.haloLook-- <= 0) {
      this.haloLook = 5;
      this.haloSrc = (this.scene.getObjectByName('props:halo') as THREE.Points) ?? null;
    }
    if (this.glow && (!this.haloSrc || this.glow.geometry !== this.haloSrc.geometry)) {
      this.scene.remove(this.glow);
      this.glow = null;
    }
    const src = this.haloSrc;
    if (!src) return;
    if (!this.glow) {
      this.glow = new THREE.Points(src.geometry, this.glowMat);
      this.glow.name = 'weather-lamp-glow';
      this.glow.frustumCulled = false;
      this.glow.matrixAutoUpdate = false;
      this.glow.renderOrder = 4;
      this.scene.add(this.glow);
    }
    // 只在下雪的地方、灯亮着（光晕点可见）时画；村子里更浓。
    const k = Math.min(1, amount) * (0.45 + 0.55 * lookVillage());
    this.glow.visible = src.visible && k > 0.02 && visQuality() !== 'low';
    this.glow.matrix.copy(src.matrixWorld);
    this.glow.matrixWorld.copy(src.matrixWorld);
    const h = Math.max(1, window.innerHeight || 720) * Math.max(1, window.devicePixelRatio || 1);
    this.glowMat.uniforms.uScale.value = camera.projectionMatrix.elements[5] * h;
    (this.glowMat.uniforms.uGlowCol.value as THREE.Color).setRGB(1, 0.72, 0.36).multiplyScalar(0.9 * k);
  }

  /** 每帧（dt = 0 时只按当前镜头摆好，不走时间、不拉丝）。 */
  update(dt: number, camera: THREE.PerspectiveCamera): void {
    const amount = lookSnowfall();
    this.updateGlow(camera, amount);
    const n = Math.round(this.max * Math.min(1, amount));
    if (n < 16) {
      this.mesh.visible = false;
      this.hasLast = false;
      return;
    }
    this.mesh.visible = true;
    this.geo.instanceCount = n;
    this.time += dt;
    const u = this.mat.uniforms;
    u.uTime.value = this.time;
    // 镜头速度（拉丝用）：跳机位（一帧走超过 6 m）或 dt = 0 时当静止。
    if (dt > 0 && this.hasLast) {
      _vel.subVectors(camera.position, this.lastCam).divideScalar(dt);
      if (_vel.length() > 6 / Math.max(dt, 1 / 120) || _vel.length() > 120) _vel.set(0, 0, 0);
      this.camVel.lerp(_vel, 1 - Math.exp(-dt * 12));
    } else if (dt === 0) this.camVel.set(0, 0, 0);
    this.lastCam.copy(camera.position);
    this.hasLast = true;
    (u.uCamVel.value as THREE.Vector3).copy(this.camVel);
    camera.getWorldDirection(_fwd);
    _fwd.y = 0;
    if (_fwd.lengthSq() < 1e-4) _fwd.set(0, 0, 1);
    _fwd.normalize();
    // 盒子底在镜头下方 4 m（再往下是地面，画了也被挡住），其余都在上面和前面。
    (u.uCentre.value as THREE.Vector3).copy(camera.position).addScaledVector(_fwd, AHEAD);
    (u.uCentre.value as THREE.Vector3).y += BOX * 0.5 - 4;
    // 像素大小：深度 1 m 处一个像素多少米。
    const h = Math.max(1, (camera.view?.enabled ? camera.view.fullHeight : 0) || window.innerHeight || 720);
    u.uPixK.value = (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) / (h * Math.max(1, window.devicePixelRatio || 1));
    // 雪大时风也大一点（木屋村里雪更密更斜）。
    const v = lookVillage();
    (u.uWind.value as THREE.Vector3).set(1.3 + 0.6 * v, 0, 0.45);
    u.uOpacity.value = 1.0 * Math.min(1.3, Math.max(0.6, amount));
    // 受光：和 Fx.updateLight 同样的估算（太阳 + 半球光，three 的物理光照单位 / π），雪花反照率约 0.95。
    this.findLights();
    const L = u.uLight.value as THREE.Color;
    L.setRGB(0, 0, 0);
    if (this.sun) {
      const k = this.sun.intensity * 0.3;
      L.r += this.sun.color.r * k;
      L.g += this.sun.color.g * k;
      L.b += this.sun.color.b * k;
      (u.uSunDir.value as THREE.Vector3).subVectors(this.sun.position, this.sun.target.position).normalize();
      (u.uSunCol.value as THREE.Color).copy(this.sun.color).multiplyScalar(this.sun.intensity / Math.PI);
    }
    if (this.hemi) {
      const hm = this.hemi;
      const k = hm.intensity * 1.7;
      L.r += (hm.color.r * 0.75 + hm.groundColor.r * 0.25) * k;
      L.g += (hm.color.g * 0.75 + hm.groundColor.g * 0.25) * k;
      L.b += (hm.color.b * 0.75 + hm.groundColor.b * 0.25) * k;
    }
    L.multiplyScalar(0.95 / Math.PI);
    // 雪花半透明、四面受光：颜色只带三成灯光的色调，其余按亮度当白色（暖光下也不会变成橙点），再亮一点让它在雪雾前能看出来。
    const lum = L.r * 0.2126 + L.g * 0.7152 + L.b * 0.0722;
    L.setRGB(lum + (L.r - lum) * 0.3, lum + (L.g - lum) * 0.3, lum + (L.b - lum) * 0.3).multiplyScalar(1.2);
    u.uBackK.value = 1.6 + 1.2 * v;
  }

  dispose(): void {
    this.offQuality();
    this.scene.remove(this.mesh);
    if (this.glow) this.scene.remove(this.glow);
    this.glowMat.dispose();
    this.geo.dispose();
    this.mat.dispose();
  }
}
