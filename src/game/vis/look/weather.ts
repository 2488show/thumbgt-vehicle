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

  /** 每帧（dt = 0 时只按当前镜头摆好，不走时间、不拉丝）。 */
  update(dt: number, camera: THREE.PerspectiveCamera): void {
    const amount = lookSnowfall();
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
    this.geo.dispose();
    this.mat.dispose();
  }
}
