/**
 * 外部贴图（public/assets/tex/，来源见 docs/素材来源.md 和 manifest.json）的统一加载入口。
 *
 * 用法：
 *   const t = loadTex('dirt_road', 'color');   // 立即返回 THREE.Texture，图片异步加载，到了以后自动刷新
 *   mat.map = t;  mat.normalMap = loadTex('dirt_road', 'normal');
 *
 * - 同一张图只加载一次，所有材质共用（不要 clone 后改 repeat：平铺尺度请在着色器里用世界坐标算，
 *   或者自己 clone 一份并在报告里说明）。
 * - color 是 sRGB，normal / rough 是线性。默认 RepeatWrapping、mipmap、各向异性按画质档。
 * - 画质档 low 时用 512 分辨率（在 GPU 上降一档 mip 起点），省显存和带宽。
 * - 加载失败只打一条警告，材质保持原来的程序化效果（调用方应先保留原 fallback，再在 onReady 里切换）。
 */
import * as THREE from 'three';
import { visQuality } from './quality';

export type TexName =
  | 'dirt_road' | 'dirt_rut' | 'grass_verge' | 'forest_floor' | 'rock'
  | 'snow_road' | 'snow_field' | 'ice' | 'asphalt'
  | 'bark_pine' | 'wood_planks' | 'carbon';
export type TexKind = 'color' | 'normal' | 'rough';

const BASE = './assets/tex/';
const cache = new Map<string, THREE.Texture>();
const waiters = new Map<string, Array<(t: THREE.Texture) => void>>();
const loader = new THREE.TextureLoader();

export function loadTex(name: TexName | 'mountain_far', kind: TexKind = 'color'): THREE.Texture {
  const file = name === 'mountain_far' ? 'mountain_far.png' : `${name}_${kind}.webp`;
  const hit = cache.get(file);
  if (hit) return hit;
  const tex = loader.load(
    BASE + file,
    (t) => {
      t.needsUpdate = true;
      const ws = waiters.get(file);
      waiters.delete(file);
      if (ws) for (const f of ws) f(t);
    },
    undefined,
    () => console.warn('[tex] 加载失败', file),
  );
  tex.name = file;
  tex.colorSpace = kind === 'color' ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = name === 'mountain_far' ? THREE.RepeatWrapping : THREE.RepeatWrapping;
  tex.wrapT = name === 'mountain_far' ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  tex.anisotropy = visQuality() === 'high' ? 8 : visQuality() === 'mid' ? 4 : 2;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  cache.set(file, tex);
  return tex;
}

/** 图片到了以后回调（已经到了就立即回调）。用于加载前保留程序化效果、到了再切换。 */
export function onTexReady(name: TexName | 'mountain_far', kind: TexKind, f: (t: THREE.Texture) => void): void {
  const t = loadTex(name, kind);
  const img = t.image as HTMLImageElement | undefined;
  if (img && (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth > 0) {
    f(t);
    return;
  }
  const file = t.name;
  const ws = waiters.get(file) ?? [];
  ws.push(f);
  waiters.set(file, ws);
}

/** [报告 9] 已经下载解码好、还没传上 GPU 的贴图（启动时分帧预上传用，见 boot/warm.ts）。 */
export function loadedTextures(): THREE.Texture[] {
  const out: THREE.Texture[] = [];
  for (const t of cache.values()) {
    const img = t.image as HTMLImageElement | undefined;
    if (img && img.complete && img.naturalWidth > 0 && t.version > 0) out.push(t);
  }
  return out;
}
