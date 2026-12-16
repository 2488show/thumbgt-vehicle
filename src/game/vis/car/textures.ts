/**
 * 车包（③）自己的程序贴图：碳纤维、胎侧字、射灯光晕材质。
 * 全部用画布现场生成，不下载素材。贴图按 key 缓存，整局共用。
 */
import * as THREE from 'three';
import { visQuality } from '../quality';

const cache = new Map<string, THREE.Texture>();

/** 贴图的各向异性：高档 8（three 会按显卡上限截断），中档 4，低档 2。 */
export const carAniso = (): number => (visQuality() === 'high' ? 8 : visQuality() === 'mid' ? 4 : 2);

/** 2×2 斜纹碳纤维（256²，可平铺）。每一格是一束纤维，明暗交替成斜纹。 */
export function getCarbonTex(): THREE.CanvasTexture {
  const hit = cache.get('carbon');
  if (hit) return hit as THREE.CanvasTexture;
  const N = 256;
  const cv = document.createElement('canvas');
  cv.width = N;
  cv.height = N;
  const g = cv.getContext('2d') as CanvasRenderingContext2D;
  g.fillStyle = '#0b0d11';
  g.fillRect(0, 0, N, N);
  const cells = 8;
  const s = N / cells;
  for (let j = 0; j < cells; j++) {
    for (let i = 0; i < cells; i++) {
      // 2×2 斜纹：每两格错一位。
      const horiz = ((i + j) >> 1) % 2 === 0;
      const x = i * s;
      const y = j * s;
      const gr = horiz ? g.createLinearGradient(x, y, x, y + s) : g.createLinearGradient(x, y, x + s, y);
      gr.addColorStop(0, '#15181e');
      gr.addColorStop(0.45, '#2c3139');
      gr.addColorStop(0.55, '#262a31');
      gr.addColorStop(1, '#101317');
      g.fillStyle = gr;
      g.fillRect(x + 1, y + 1, s - 2, s - 2);
      // 纤维丝。
      g.strokeStyle = 'rgba(255,255,255,0.05)';
      g.lineWidth = 1;
      for (let k = 3; k < s - 2; k += 4) {
        g.beginPath();
        if (horiz) {
          g.moveTo(x + 2, y + k);
          g.lineTo(x + s - 2, y + k);
        } else {
          g.moveTo(x + k, y + 2);
          g.lineTo(x + k, y + s - 2);
        }
        g.stroke();
      }
    }
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = carAniso();
  cache.set('carbon', tex);
  return tex;
}

/**
 * 按法线主方向给几何体重新算 uv（盒式投影），这样大块小块的碳纤维纹理密度一致。
 * `tile` = 一张贴图覆盖多少米。
 */
export function boxProjectUv(geo: THREE.BufferGeometry, tile: number): void {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const nor = geo.getAttribute('normal') as THREE.BufferAttribute;
  const uv = new Float32Array(pos.count * 2);
  const k = 1 / tile;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const ax = Math.abs(nor.getX(i));
    const ay = Math.abs(nor.getY(i));
    const az = Math.abs(nor.getZ(i));
    let u: number;
    let v: number;
    if (ax >= ay && ax >= az) {
      u = z;
      v = y;
    } else if (ay >= az) {
      u = x;
      v = z;
    } else {
      u = x;
      v = y;
    }
    uv[i * 2] = u * k;
    uv[i * 2 + 1] = v * k;
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}

/**
 * 射灯 / 前灯的光晕：一张朝前的方片，在着色器里算径向衰减，叠加混合，不写深度。
 * 用 ShaderMaterial 有两个原因：不要贴图；影子车（Ghost.ts）会自动隐藏着色器材质，不会变成半透明方块。
 * `strength` 是 HDR 亮度（>1 让后期泛光能抓到）。
 */
export function makeGlowMaterial(color: number, strength: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color(color) }, uStrength: { value: strength } },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uStrength;
      varying vec2 vUv;
      void main() {
        float r = length(vUv - 0.5) * 2.0;
        float core = exp(-r * r * 9.0);
        float halo = exp(-r * 3.2) * (1.0 - smoothstep(0.82, 1.0, r));
        float a = (core * 0.9 + halo * 0.45) * uStrength;
        gl_FragColor = vec4(uColor * a, 1.0);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
    fog: false,
  });
}
