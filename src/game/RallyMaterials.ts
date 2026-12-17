/**
 * Procedural PBR textures, livery decals and PMREM environment maps for the Rally visual upgrade.
 * All textures are generated in-memory (512–1024px max, zero external assets, fast mobile load).
 */
import * as THREE from 'three';

export type RallyTheme = 'dirt' | 'snow' | 'alpine';

const texCache = new Map<string, THREE.CanvasTexture>();
const envCache = new Map<string, THREE.Texture>();

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext('2d') as CanvasRenderingContext2D;
  return [cv, ctx];
}

function finalizeTex(cv: HTMLCanvasElement, srgb = true, repeatX = 1, repeatY = 1): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = repeatX > 1 || repeatY > 1 ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.wrapT = repeatX > 1 || repeatY > 1 ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/** Deterministic PRNG for repeatable procedural grain. */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * Procedural PMREM environment map for crisp car paint & glass reflections without loading external HDRs.
 */
export function getRallyEnvMap(renderer: THREE.WebGLRenderer, theme: RallyTheme): THREE.Texture {
  const cached = envCache.get(theme);
  if (cached) return cached;

  const [cv, g] = makeCanvas(512, 256);
  const grad = g.createLinearGradient(0, 0, 0, 256);
  if (theme === 'snow') {
    grad.addColorStop(0.0, '#466891');
    grad.addColorStop(0.32, '#8cb1d4');
    grad.addColorStop(0.49, '#ffe2b0');
    grad.addColorStop(0.52, '#d5e2f2');
    grad.addColorStop(1.0, '#7289a8');
  } else {
    grad.addColorStop(0.0, '#3a6899');
    grad.addColorStop(0.34, '#8db4cf');
    grad.addColorStop(0.49, '#ffdca3');
    grad.addColorStop(0.52, '#3b4a2c');
    grad.addColorStop(1.0, '#4e3c29');
  }
  g.fillStyle = grad;
  g.fillRect(0, 0, 512, 256);

  // Dark forest tree silhouettes along horizon for authentic dappled hood/windshield reflections
  const rand = lcg(theme === 'snow' ? 881 : 337);
  g.fillStyle = theme === 'snow' ? 'rgba(42, 62, 74, 0.72)' : 'rgba(28, 48, 30, 0.78)';
  for (let x = 0; x < 512; x += 10) {
    const h = 14 + rand() * 30;
    g.beginPath();
    g.moveTo(x - 6, 132);
    g.lineTo(x + 4, 132 - h);
    g.lineTo(x + 14, 132);
    g.closePath();
    g.fill();
  }

  // Bright warm sun bloom spot in env map
  const sunGrad = g.createRadialGradient(130, 108, 2, 130, 108, 52);
  sunGrad.addColorStop(0, 'rgba(255, 250, 230, 1)');
  sunGrad.addColorStop(0.25, 'rgba(255, 224, 165, 0.75)');
  sunGrad.addColorStop(1, 'rgba(255, 200, 130, 0)');
  g.fillStyle = sunGrad;
  g.fillRect(70, 50, 120, 120);

  const equirect = new THREE.CanvasTexture(cv);
  equirect.mapping = THREE.EquirectangularReflectionMapping;
  equirect.colorSpace = THREE.SRGBColorSpace;
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const target = pmrem.fromEquirectangular(equirect);
  equirect.dispose();
  pmrem.dispose();
  envCache.set(theme, target.texture);
  return target.texture;
}

/**
 * Roof number decal (#37) + longitudinal rally stripes.
 */
export function getRoofDecalTex(num: string, tealHex: string, redHex: string, darkHex = '#1a1e24'): THREE.CanvasTexture {
  const key = `roof:${num}:${tealHex}:${redHex}:${darkHex}`;
  const ex = texCache.get(key);
  if (ex) return ex;
  const [cv, g] = makeCanvas(256, 256);
  g.fillStyle = '#f2f4f6';
  g.fillRect(0, 0, 256, 256);
  // Twin stripes down center edges
  g.fillStyle = tealHex;
  g.fillRect(28, 0, 26, 256);
  g.fillRect(202, 0, 26, 256);
  g.fillStyle = darkHex;
  g.fillRect(58, 0, 10, 256);
  g.fillRect(188, 0, 10, 256);
  g.fillStyle = redHex;
  g.fillRect(16, 0, 8, 256);
  g.fillRect(232, 0, 8, 256);
  // Number square
  g.fillStyle = '#f8fafc';
  g.fillRect(74, 62, 108, 128);
  g.strokeStyle = darkHex;
  g.lineWidth = 4;
  g.strokeRect(76, 64, 104, 124);
  g.fillStyle = darkHex;
  g.font = 'italic 900 76px "DIN Condensed", "Arial Narrow", Impact, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(num, 128, 128);
  const tex = finalizeTex(cv, true);
  texCache.set(key, tex);
  return tex;
}

/**
 * Door / side quarter rally livery (#37 + sweeping diagonal teal/dark/red stripes).
 */
export function getSideDecalTex(
  num: string,
  tealHex: string,
  redHex: string,
  darkHex = '#1a1e24',
  mirrorStripes = false,
): THREE.CanvasTexture {
  const key = `side:${num}:${tealHex}:${redHex}:${darkHex}:${mirrorStripes ? 'R' : 'L'}`;
  const ex = texCache.get(key);
  if (ex) return ex;
  const [cv, g] = makeCanvas(512, 256);
  g.fillStyle = '#f2f4f6';
  g.fillRect(0, 0, 512, 256);

  // Diagonal forward-sweeping rally stripes across door & rear quarter
  const stripe = (x0: number, w: number, col: string): void => {
    g.fillStyle = col;
    g.beginPath();
    if (!mirrorStripes) {
      g.moveTo(x0, 256);
      g.lineTo(x0 + 135, 0);
      g.lineTo(x0 + 135 + w, 0);
      g.lineTo(x0 + w, 256);
    } else {
      g.moveTo(512 - x0, 256);
      g.lineTo(512 - (x0 + 135), 0);
      g.lineTo(512 - (x0 + 135 + w), 0);
      g.lineTo(512 - (x0 + w), 256);
    }
    g.closePath();
    g.fill();
  };
  stripe(120, 48, tealHex);
  stripe(174, 18, darkHex);
  stripe(198, 28, redHex);
  stripe(236, 44, tealHex);

  // Bottom cyan & dark skirt band
  g.fillStyle = darkHex;
  g.fillRect(0, 218, 512, 38);
  g.fillStyle = tealHex;
  g.fillRect(0, 210, 512, 8);

  // Bold number door plate (positioned symmetrically toward rear door while keeping digits upright left-to-right)
  g.fillStyle = '#f8fafc';
  g.beginPath();
  if (!mirrorStripes) {
    g.moveTo(270, 56);
    g.lineTo(420, 56);
    g.lineTo(400, 186);
    g.lineTo(250, 186);
  } else {
    g.moveTo(512 - 420, 56);
    g.lineTo(512 - 270, 56);
    g.lineTo(512 - 250, 186);
    g.lineTo(512 - 400, 186);
  }
  g.closePath();
  g.fill();
  g.strokeStyle = darkHex;
  g.lineWidth = 6;
  g.stroke();

  g.fillStyle = darkHex;
  g.font = 'italic 900 108px "DIN Condensed", "Arial Narrow", Impact, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(num, mirrorStripes ? 512 - 334 : 334, 124);

  const tex = finalizeTex(cv, true);
  texCache.set(key, tex);
  return tex;
}

/**
 * Rear bumper rally license plate (`/// 37 \\\`).
 */
export function getPlateTex(num: string, tealHex: string, redHex: string): THREE.CanvasTexture {
  const key = `plate:${num}:${tealHex}:${redHex}`;
  const ex = texCache.get(key);
  if (ex) return ex;
  const [cv, g] = makeCanvas(256, 96);
  g.fillStyle = '#181c22';
  g.fillRect(0, 0, 256, 96);
  g.strokeStyle = '#d4dbe4';
  g.lineWidth = 4;
  g.strokeRect(4, 4, 248, 88);
  // Slashes on left & right
  for (let i = 0; i < 3; i++) {
    g.fillStyle = i === 1 ? redHex : tealHex;
    g.fillRect(24 + i * 16, 26, 8, 44);
    g.fillRect(200 + i * 16, 26, 8, 44);
  }
  g.fillStyle = '#f2f4f6';
  g.font = 'italic 900 58px "DIN Condensed", "Arial Narrow", Impact, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(num, 128, 51);
  const tex = finalizeTex(cv, true);
  texCache.set(key, tex);
  return tex;
}

/** Slatted front rally intake grille. */
export function getGrilleTex(): THREE.CanvasTexture {
  const key = 'grille';
  const ex = texCache.get(key);
  if (ex) return ex;
  const [cv, g] = makeCanvas(256, 128);
  g.fillStyle = '#121418';
  g.fillRect(0, 0, 256, 128);
  for (let y = 8; y < 128; y += 16) {
    g.fillStyle = '#2b303a';
    g.fillRect(0, y, 256, 5);
    g.fillStyle = '#08090c';
    g.fillRect(0, y + 5, 256, 4);
  }
  const tex = finalizeTex(cv, true);
  texCache.set(key, tex);
  return tex;
}

/** Glowing circular rally pod lens. */
export function getPodLensTex(): THREE.CanvasTexture {
  const key = 'podLens';
  const ex = texCache.get(key);
  if (ex) return ex;
  const [cv, g] = makeCanvas(128, 128);
  const grad = g.createRadialGradient(64, 64, 4, 64, 64, 62);
  grad.addColorStop(0, '#ffffff');
  grad.addColorStop(0.55, '#fff6dc');
  grad.addColorStop(0.85, '#ffe0a2');
  grad.addColorStop(1, '#4a3d28');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  g.strokeStyle = 'rgba(255,255,255,0.45)';
  g.lineWidth = 2;
  g.beginPath();
  g.arc(64, 64, 42, 0, Math.PI * 2);
  g.stroke();
  const tex = finalizeTex(cv, true);
  texCache.set(key, tex);
  return tex;
}

/** Horizontal twin-blade LED taillight texture. */
export function getTaillightTex(): THREE.CanvasTexture {
  const key = 'taillight';
  const ex = texCache.get(key);
  if (ex) return ex;
  const [cv, g] = makeCanvas(256, 64);
  g.fillStyle = '#38090c';
  g.fillRect(0, 0, 256, 64);
  g.fillStyle = '#ff3828';
  g.fillRect(10, 10, 236, 16);
  g.fillRect(10, 38, 210, 14);
  g.fillStyle = '#ffb599';
  g.fillRect(16, 14, 224, 6);
  g.fillRect(16, 41, 196, 5);
  const tex = finalizeTex(cv, true);
  texCache.set(key, tex);
  return tex;
}

/** Multi-spoke rally wheel rim + tyre tread texture (applied to rim face). */
export function getRallyWheelFaceTex(rimHex: string): THREE.CanvasTexture {
  const key = `wheel:${rimHex}`;
  const ex = texCache.get(key);
  if (ex) return ex;
  const [cv, g] = makeCanvas(256, 256);
  g.fillStyle = '#1b1e24';
  g.fillRect(0, 0, 256, 256);
  // Brake disc inside
  g.fillStyle = '#6f7782';
  g.beginPath();
  g.arc(128, 128, 76, 0, Math.PI * 2);
  g.fill();
  // Red brake caliper
  g.fillStyle = '#e84028';
  g.beginPath();
  g.arc(128, 128, 66, -0.5, 0.5);
  g.lineTo(128, 128);
  g.closePath();
  g.fill();
  // Outer rim barrel ring
  g.strokeStyle = rimHex;
  g.lineWidth = 20;
  g.beginPath();
  g.arc(128, 128, 110, 0, Math.PI * 2);
  g.stroke();
  // 8 crisp rally spokes
  g.strokeStyle = rimHex;
  g.lineWidth = 16;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    g.beginPath();
    g.moveTo(128 + Math.cos(a) * 26, 128 + Math.sin(a) * 26);
    g.lineTo(128 + Math.cos(a) * 108, 128 + Math.sin(a) * 108);
    g.stroke();
  }
  // Center hub & lug nuts
  g.fillStyle = rimHex;
  g.beginPath();
  g.arc(128, 128, 30, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = '#1b1e24';
  g.beginPath();
  g.arc(128, 128, 10, 0, Math.PI * 2);
  g.fill();
  const tex = finalizeTex(cv, true);
  texCache.set(key, tex);
  return tex;
}

export interface RoadTextureSet {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
}

/**
 * Generates seamless rally road PBR maps (Color + Normal + Roughness) with twin compacted tire ruts!
 * U = across road [0..1], V = along road.
 */
export function getRoadTextures(theme: RallyTheme): RoadTextureSet {
  const key = `road:${theme}`;
  if (texCache.has(`${key}:map`)) {
    return {
      map: texCache.get(`${key}:map`)!,
      normalMap: texCache.get(`${key}:norm`)!,
      roughnessMap: texCache.get(`${key}:rough`)!,
    };
  }

  const W = 512;
  const H = 512;
  const [cCv, cCtx] = makeCanvas(W, H);
  const [nCv, nCtx] = makeCanvas(W, H);
  const [rCv, rCtx] = makeCanvas(W, H);

  const cImg = cCtx.createImageData(W, H);
  const nImg = nCtx.createImageData(W, H);
  const rImg = rCtx.createImageData(W, H);

  const rand = lcg(theme === 'snow' ? 4242 : theme === 'alpine' ? 7777 : 1337);
  // Precompute tileable height field for realistic surface normal & pebbles
  const hField = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const u = x / W;
      const v = y / H;
      // Twin tire ruts centered around u = 0.34 and u = 0.66
      const dL = (u - 0.33) / 0.085;
      const dR = (u - 0.67) / 0.085;
      const rut = Math.exp(-dL * dL) + Math.exp(-dR * dR);
      // Center crown slightly raised + soft roadside bank rise
      const edge = Math.pow(Math.max(0, Math.abs(u - 0.5) - 0.36) / 0.14, 1.8);
      const grain = (rand() - 0.5) * 0.55;
      const coarse = Math.sin(u * Math.PI * 10 + Math.sin(v * Math.PI * 4) * 0.6) * 0.12 + Math.sin(v * Math.PI * 12) * 0.08;
      hField[y * W + x] = grain * (theme === 'snow' ? 0.35 : theme === 'alpine' ? 0.42 : 0.7) + coarse - rut * (theme === 'alpine' ? 0.35 : 0.75) + edge * 0.8;
    }
  }

  for (let y = 0; y < H; y++) {
    const ym = (y - 1 + H) % H;
    const yp = (y + 1) % H;
    const v = y / H;
    for (let x = 0; x < W; x++) {
      const xm = (x - 1 + W) % W;
      const xp = (x + 1) % W;
      const u = x / W;
      const idx = (y * W + x) * 4;
      const dL = (u - 0.33) / 0.09;
      const dR = (u - 0.67) / 0.09;
      const rut = Math.min(1, Math.exp(-dL * dL) + Math.exp(-dR * dR));
      const shoulder = Math.min(1, Math.pow(Math.max(0, Math.abs(u - 0.5) - 0.38) / 0.12, 1.4));
      const h = hField[y * W + x];

      // Color
      let r: number, g: number, b: number, rough: number;
      if (theme === 'snow') {
        // Crisp snowy white with deeper cool-blue compacted tire ruts & brighter snowbank edges
        const baseR = 230 + h * 12;
        const baseG = 237 + h * 11;
        const baseB = 248 + h * 9;
        r = baseR - rut * 52 + shoulder * 18;
        g = baseG - rut * 34 + shoulder * 14;
        b = baseB - rut * 10 + shoulder * 6;
        rough = 0.84 - rut * 0.3;
      } else if (theme === 'alpine') {
        // Weathered Dolomites pass tarmac: cool charcoal aggregate, darker wheel polish, white edge lines & dashed yellow/white center
        const peb = (rand() - 0.5) * 14;
        const baseR = 76 + h * 12 + peb - rut * 10;
        const baseG = 78 + h * 12 + peb - rut * 10;
        const baseB = 84 + h * 12 + peb - rut * 9;
        r = baseR * (1 - shoulder * 0.45) + 122 * shoulder * 0.45;
        g = baseG * (1 - shoulder * 0.45) + 114 * shoulder * 0.45;
        b = baseB * (1 - shoulder * 0.45) + 102 * shoulder * 0.45;
        rough = 0.78 - rut * 0.14 + shoulder * 0.18;
        // Edge white strips
        if (Math.abs(Math.abs(u - 0.5) - 0.415) < 0.011) {
          r = 228;
          g = 226;
          b = 220;
          rough = 0.65;
        }
        // Dashed center stripe
        if (Math.abs(u - 0.5) < 0.012 && (v * 4) % 1 < 0.52) {
          r = 236;
          g = 216;
          b = 148;
          rough = 0.62;
        }
      } else {
        // Warm ochre forest dirt road with darker compacted twin ruts & lighter dusty edges
        const peb = rand() > 0.985 ? -28 : 0;
        const baseR = 166 + h * 20 + peb;
        const baseG = 124 + h * 16 + peb;
        const baseB = 82 + h * 12 + peb;
        r = baseR - rut * 28 + shoulder * 12;
        g = baseG - rut * 24 + shoulder * 10;
        b = baseB - rut * 18 + shoulder * 6;
        rough = 0.99 - rut * 0.04;
      }
      cImg.data[idx] = Math.max(0, Math.min(255, r));
      cImg.data[idx + 1] = Math.max(0, Math.min(255, g));
      cImg.data[idx + 2] = Math.max(0, Math.min(255, b));
      cImg.data[idx + 3] = 255;

      // Normal map from height derivatives
      const dx = (hField[y * W + xp] - hField[y * W + xm]) * 1.4;
      const dy = (hField[yp * W + x] - hField[ym * W + x]) * 1.4;
      let nx = -dx;
      let ny = -dy;
      let nz = 1.0;
      const inv = 1 / Math.hypot(nx, ny, nz);
      nx *= inv;
      ny *= inv;
      nz *= inv;
      nImg.data[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      nImg.data[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      nImg.data[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      nImg.data[idx + 3] = 255;

      const rv = Math.max(20, Math.min(255, Math.round(rough * 255)));
      rImg.data[idx] = rv;
      rImg.data[idx + 1] = rv;
      rImg.data[idx + 2] = rv;
      rImg.data[idx + 3] = 255;
    }
  }

  cCtx.putImageData(cImg, 0, 0);
  nCtx.putImageData(nImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  const map = finalizeTex(cCv, true, 1, 1);
  map.wrapS = THREE.ClampToEdgeWrapping;
  map.wrapT = THREE.RepeatWrapping;
  const normalMap = finalizeTex(nCv, false, 1, 1);
  normalMap.wrapS = THREE.ClampToEdgeWrapping;
  normalMap.wrapT = THREE.RepeatWrapping;
  const roughnessMap = finalizeTex(rCv, false, 1, 1);
  roughnessMap.wrapS = THREE.ClampToEdgeWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;

  texCache.set(`${key}:map`, map);
  texCache.set(`${key}:norm`, normalMap);
  texCache.set(`${key}:rough`, roughnessMap);
  return { map, normalMap, roughnessMap };
}

/** Red-white striped rally barrier tape texture. */
export function getRallyTapeTex(): THREE.CanvasTexture {
  const key = 'rallyTape';
  const ex = texCache.get(key);
  if (ex) return ex;
  const [cv, g] = makeCanvas(256, 32);
  g.fillStyle = '#f2f2f2';
  g.fillRect(0, 0, 256, 32);
  g.fillStyle = '#dc3626';
  for (let x = -32; x < 288; x += 48) {
    g.beginPath();
    g.moveTo(x, 32);
    g.lineTo(x + 22, 0);
    g.lineTo(x + 44, 0);
    g.lineTo(x + 22, 32);
    g.closePath();
    g.fill();
  }
  const tex = finalizeTex(cv, true, 4, 1);
  texCache.set(key, tex);
  return tex;
}

/** Alpine chalet timber wall + glowing warm yellow windows (`frame_09`). */
export function getChaletWindowTex(): { map: THREE.CanvasTexture; emissiveMap: THREE.CanvasTexture } {
  const key = 'chaletWin';
  if (texCache.has(`${key}:map`)) {
    return { map: texCache.get(`${key}:map`)!, emissiveMap: texCache.get(`${key}:em`)! };
  }
  const [cCv, cg] = makeCanvas(256, 256);
  const [eCv, eg] = makeCanvas(256, 256);

  // Dark weathered timber planks
  cg.fillStyle = '#5c493b';
  cg.fillRect(0, 0, 256, 256);
  cg.fillStyle = '#47372c';
  for (let y = 0; y < 256; y += 16) cg.fillRect(0, y, 256, 2);

  eg.fillStyle = '#000000';
  eg.fillRect(0, 0, 256, 256);

  // Glowing warm amber windows (2 rows)
  const wins = [
    [28, 36, 54, 48],
    [102, 36, 52, 48],
    [174, 36, 54, 48],
    [32, 134, 86, 62],
    [142, 134, 86, 62],
  ];
  for (const [x, y, w, h] of wins) {
    cg.fillStyle = '#ffd16b';
    cg.fillRect(x, y, w, h);
    cg.strokeStyle = '#32241c';
    cg.lineWidth = 4;
    cg.strokeRect(x, y, w, h);
    cg.fillStyle = '#32241c';
    cg.fillRect(x + w / 2 - 2, y, 4, h);

    eg.fillStyle = '#ffcb57';
    eg.fillRect(x + 2, y + 2, w - 4, h - 4);
    eg.fillStyle = '#000000';
    eg.fillRect(x + w / 2 - 2, y, 4, h);
  }

  const map = finalizeTex(cCv, true);
  const emissiveMap = finalizeTex(eCv, true);
  texCache.set(`${key}:map`, map);
  texCache.set(`${key}:em`, emissiveMap);
  return { map, emissiveMap };
}

/* ───────────────────────── livery atlas (one texture, one draw call per car) ───────────────────────── */

/** Regions of the livery atlas, in canvas pixels (x, y, w, h) on a 1024×1024 sheet. */
export const LIVERY_RECTS = {
  sideL: [0, 0, 1024, 256],
  sideR: [0, 256, 1024, 256],
  roof: [0, 512, 256, 256],
  hood: [256, 512, 256, 256],
  plate: [512, 512, 256, 96],
  quarter: [768, 512, 128, 128],
  banner: [512, 640, 512, 64],
  blank: [512, 704, 64, 64],
} as const;
export type LiveryRect = keyof typeof LIVERY_RECTS;

/** UV rectangle [u0, v0, u1, v1] (v0 = bottom) of an atlas region, for three's flipped canvas textures. */
export function liveryUv(name: LiveryRect): [number, number, number, number] {
  const [x, y, w, h] = LIVERY_RECTS[name];
  return [x / 1024, 1 - (y + h) / 1024, (x + w) / 1024, 1 - y / 1024];
}

/**
 * 主角车（现代拉力掀背车）的侧面拉花（参考 v066 v093 v012）。这一块贴在车身侧面「前轴 → 车尾前」整段上
 * （约 2.77 m × 0.55 m，CarMesh 的 rally 贴花），横向每米的像素比竖向少，所以字和斜条横向先压到 0.8。
 * 画面：从前翼子板到前门几道平行的青绿 / 深蓝 / 红斜条（往后上方倾斜）；后门大号斜体号码（白字黑边，白底黑框的斜牌）；
 * 号码前一组细斜条；后翼子板一块红色平行四边形，后面一道青绿斜条；底边一条青绿细线。
 */
function drawRally1Sides(
  g: CanvasRenderingContext2D,
  num: string,
  tealHex: string,
  redHex: string,
  darkHex: string,
  panelHex: string,
  font: (px: number) => string,
): void {
  const navy = '#1d2a44';
  // 画布横坐标（车头 0 → 车尾 1024）对应的车身 z：x = (1.265 − z) / 2.765 × 1024。前门 ≈ 167–580，后门 ≈ 580–776，后轮拱 ≈ 776–1024。
  const SLANT = 120; // 斜条从底边到顶边往后挪多少像素
  for (const mirror of [false, true]) {
    const oy = mirror ? 256 : 0;
    g.save();
    g.beginPath();
    g.rect(0, oy, 1024, 256);
    g.clip();
    const X = (x: number): number => (mirror ? 1024 - x : x);
    /** 斜条：底边从 x0 开始、宽 w，顶边往后挪 SLANT；y0..y1 是竖向范围（0 = 腰线，256 = 下沿）。 */
    const band = (x0: number, w: number, col: string, y0 = 0, y1 = 256): void => {
      const k = SLANT / 256;
      g.fillStyle = col;
      g.beginPath();
      g.moveTo(X(x0 + (256 - y1) * k), oy + y1);
      g.lineTo(X(x0 + (256 - y0) * k), oy + y0);
      g.lineTo(X(x0 + (256 - y0) * k + w), oy + y0);
      g.lineTo(X(x0 + (256 - y1) * k + w), oy + y1);
      g.closePath();
      g.fill();
    };
    // 前翼子板到前门：宽青绿、深蓝、红、青绿。
    band(10, 74, tealHex, 30);
    band(94, 18, navy, 20);
    band(122, 36, redHex, 12);
    band(168, 20, tealHex, 6);
    // 号码前一组细斜条。
    band(430, 14, navy, 30, 236);
    band(452, 26, tealHex, 30, 236);
    // 后翼子板的红色平行四边形和后面一道青绿。
    band(760, 130, redHex, 16, 226);
    band(900, 26, tealHex, 16, 226);
    band(934, 10, navy, 16, 226);
    // 底边青绿细线。
    g.fillStyle = tealHex;
    g.fillRect(0, oy + 238, 1024, 9);
    // 号码牌：白底黑框的斜平行四边形，大号斜体白字黑边。
    const cx = X(640);
    g.save();
    g.translate(cx, oy + 128);
    g.scale(0.8, 1);
    g.transform(1, 0, -0.18, 1, 0, 0);
    g.fillStyle = panelHex;
    g.strokeStyle = darkHex;
    g.lineWidth = 9;
    g.beginPath();
    g.rect(-118, -96, 236, 192);
    g.fill();
    g.stroke();
    g.restore();
    g.save();
    g.translate(cx, oy + 136);
    g.scale(0.8, 1);
    g.font = font(196);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    // [D 第四轮] 参考 v066 / v093：深色粗体数字，外面一圈白色内描边，再一圈深色外边，远看也醒目。
    g.lineWidth = 24;
    g.strokeStyle = darkHex;
    g.strokeText(num, 0, 0);
    g.lineWidth = 11;
    g.strokeStyle = panelHex;
    g.strokeText(num, 0, 0);
    g.fillStyle = '#1e2433';
    g.fillText(num, 0, 0);
    g.restore();
    // 前门下方小字。
    g.save();
    g.translate(X(330), oy + 200);
    g.scale(0.8, 1);
    g.font = '900 30px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';
    g.textAlign = 'center';
    g.fillStyle = darkHex;
    g.fillText('拇指 GT  RALLY TEAM', 0, 0);
    g.restore();
    g.restore();
  }
}

/**
 * The whole livery of one car on one 1024² canvas with a transparent background (the paint shows through):
 * door panels (both sides, number upright on each), roof number, hood stripes, rear plate, quarter-window
 * number sticker and the windscreen banner.
 */
export function getLiveryAtlas(num: string, tealHex: string, redHex: string, darkHex: string, panelHex = '#f8fafc', scale = 1, anisotropy = 4, layout: 'classic' | 'rally1' = 'classic'): THREE.CanvasTexture {
  const key = `livery:${num}:${tealHex}:${redHex}:${darkHex}:${panelHex}:${scale}:${layout}`;
  const ex = texCache.get(key);
  if (ex) return ex;
  // 画布按 scale 放大（高画质 2048²，拉花边缘更清楚），下面的绘制一律用 1024 坐标。
  const [cv, g] = makeCanvas(1024 * scale, 1024 * scale);
  g.clearRect(0, 0, 1024 * scale, 1024 * scale);
  g.scale(scale, scale);
  const font = (px: number): string => `italic 900 ${px}px "DIN Condensed", "Arial Narrow", Impact, sans-serif`;
  const round = (x: number, y: number, w: number, h: number, r: number): void => {
    g.beginPath();
    g.moveTo(x + r, y);
    g.arcTo(x + w, y, x + w, y + h, r);
    g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r);
    g.arcTo(x, y, x + w, y, r);
    g.closePath();
  };

  // Door panels. Canvas left = front of the car on the left flank; the right flank is drawn mirrored in layout but
  // with upright digits.
  if (layout === 'rally1') drawRally1Sides(g, num, tealHex, redHex, darkHex, panelHex, font);
  else for (const mirror of [false, true]) {
    const oy = mirror ? 256 : 0;
    g.save();
    g.beginPath();
    g.rect(0, oy, 1024, 256);
    g.clip();
    const X = (x: number): number => (mirror ? 1024 - x : x);
    const band = (x0: number, w: number, col: string): void => {
      g.fillStyle = col;
      g.beginPath();
      g.moveTo(X(x0), oy + 256);
      g.lineTo(X(x0 + 150), oy);
      g.lineTo(X(x0 + 150 + w), oy);
      g.lineTo(X(x0 + w), oy + 256);
      g.closePath();
      g.fill();
    };
    // Sweeping stripes from the front wing back over the door.
    band(40, 70, tealHex);
    band(118, 16, darkHex);
    band(142, 34, redHex);
    band(184, 22, tealHex);
    // A long low speed stripe along the sill.
    g.fillStyle = tealHex;
    g.fillRect(0, oy + 214, 1024, 14);
    g.fillStyle = redHex;
    g.fillRect(0, oy + 232, 1024, 6);
    // Number panel on the door.
    const px = mirror ? 1024 - 600 : 420;
    g.fillStyle = panelHex;
    round(px, oy + 46, 180, 140, 16);
    g.fill();
    g.lineWidth = 6;
    g.strokeStyle = darkHex;
    g.stroke();
    g.fillStyle = darkHex;
    g.font = font(132);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(num, px + 90, oy + 122);
    // Sponsor lettering on the rear quarter.
    g.font = '900 44px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';
    g.fillStyle = darkHex;
    g.fillText('拇指 GT', mirror ? 1024 - 780 : 780, oy + 120);
    g.font = font(30);
    g.fillStyle = redHex;
    g.fillText('RALLY TEAM', mirror ? 1024 - 780 : 780, oy + 162);
    g.restore();
  }

  // Roof: number square between twin stripes.
  {
    const [x, y] = LIVERY_RECTS.roof;
    g.fillStyle = tealHex;
    g.fillRect(x + 22, y, 22, 256);
    g.fillRect(x + 212, y, 22, 256);
    g.fillStyle = redHex;
    g.fillRect(x + 50, y, 8, 256);
    g.fillRect(x + 198, y, 8, 256);
    g.fillStyle = panelHex;
    round(x + 70, y + 58, 116, 140, 12);
    g.fill();
    g.lineWidth = 5;
    g.strokeStyle = darkHex;
    g.stroke();
    g.fillStyle = darkHex;
    g.font = font(104);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(num, x + 128, y + 130);
  }
  // Hood: twin centre stripes (canvas top = front of the car).
  {
    const [x, y] = LIVERY_RECTS.hood;
    g.fillStyle = tealHex;
    g.fillRect(x + 78, y, 36, 256);
    g.fillRect(x + 142, y, 36, 256);
    g.fillStyle = darkHex;
    g.fillRect(x + 118, y, 20, 256);
    g.fillStyle = redHex;
    g.fillRect(x + 64, y, 8, 256);
    g.fillRect(x + 184, y, 8, 256);
  }
  // Rear plate.
  {
    const [x, y, w, h] = LIVERY_RECTS.plate;
    g.fillStyle = '#181c22';
    round(x + 2, y + 2, w - 4, h - 4, 10);
    g.fill();
    g.strokeStyle = '#d4dbe4';
    g.lineWidth = 4;
    g.stroke();
    for (let i = 0; i < 3; i++) {
      g.fillStyle = i === 1 ? redHex : tealHex;
      g.fillRect(x + 22 + i * 15, y + 26, 8, 44);
      g.fillRect(x + 196 + i * 15, y + 26, 8, 44);
    }
    g.fillStyle = '#f2f4f6';
    g.font = font(58);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(num, x + w / 2, y + h / 2 + 2);
  }
  // Quarter-window number sticker.
  {
    const [x, y] = LIVERY_RECTS.quarter;
    g.fillStyle = '#f8ba24';
    g.font = font(92);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineWidth = 7;
    g.strokeStyle = 'rgba(18,22,28,0.95)';
    g.strokeText(num, x + 64, y + 68);
    g.fillText(num, x + 64, y + 68);
  }
  // Windscreen banner.
  {
    const [x, y, w, h] = LIVERY_RECTS.banner;
    g.fillStyle = '#12151b';
    g.fillRect(x, y, w, h);
    g.fillStyle = tealHex;
    g.fillRect(x, y + h - 8, w, 4);
    g.fillStyle = '#f2f4f6';
    g.font = '900 38px "PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('拇指 GT  ·  RALLY  ·  ' + num, x + w / 2, y + h / 2 - 2);
  }
  // A solid white swatch (for plain patches that still want the atlas material).
  {
    const [x, y, w, h] = LIVERY_RECTS.blank;
    g.fillStyle = '#ffffff';
    g.fillRect(x, y, w, h);
  }
  const tex = finalizeTex(cv, true);
  tex.anisotropy = anisotropy;
  texCache.set(key, tex);
  return tex;
}

/** Crisp mountain-pass signpost texture (used at Sella Ronda real-world pass elevations). */
export function getPassSignTex(title: string, elevM?: number): THREE.CanvasTexture {
  const key = `passSign:${title}:${elevM ?? 0}`;
  const ex = texCache.get(key);
  if (ex) return ex;
  const [cv, g] = makeCanvas(512, 160);
  g.fillStyle = '#182430';
  g.fillRect(0, 0, 512, 160);
  g.strokeStyle = '#f4ecd8';
  g.lineWidth = 8;
  g.strokeRect(8, 8, 496, 144);
  g.fillStyle = '#ffc65a';
  g.fillRect(16, 16, 480, 14);
  g.fillStyle = '#f4ecd8';
  g.font = '900 34px "PingFang SC","Microsoft YaHei",sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(title, 256, 74);
  if (elevM) {
    g.fillStyle = '#7ff0da';
    g.font = 'italic 900 28px "DIN Condensed","Arial Narrow",sans-serif';
    g.fillText(`ALT. ${elevM} m · DOLOMITI`, 256, 122);
  }
  const tex = finalizeTex(cv, true);
  texCache.set(key, tex);
  return tex;
}

/* ───────────────────────── [视] 加速带、跳台和坡顶的路面标识 ───────────────────────── */

/**
 * Cells of the stage-sign atlas (4 × 3 cells of 256 px). The banner takes the top half of cells 8–9 (512 × 128).
 * Cells that are boards (boost, jump, crest, wash) are cut out by alpha (diamond warning signs).
 */
export const SIGN_CELL = { boost: 0, jump: 1, crest: 2, hazard: 3, planks: 4, white: 5, back: 6, wash: 7, banner: 8 } as const;
export const SIGN_COLS = 4;
export const SIGN_ROWS = 3;
/** uv rectangle [u0, v0, u1, v1] of a cell (the banner: two cells wide, half a cell high). */
export function signCellUv(cell: number): [number, number, number, number] {
  const cx = cell % SIGN_COLS;
  const cy = Math.floor(cell / SIGN_COLS);
  const u0 = cx / SIGN_COLS;
  const v1 = 1 - cy / SIGN_ROWS;
  if (cell === SIGN_CELL.banner) return [u0, v1 - 0.5 / SIGN_ROWS, u0 + 2 / SIGN_COLS, v1];
  return [u0 + 0.5 / 1024, v1 - 1 / SIGN_ROWS + 0.5 / 768, u0 + 1 / SIGN_COLS - 0.5 / 1024, v1 - 0.5 / 768];
}

const BOOST_CYAN = '#2fe6ff';
const BOOST_CORE = '#e8fdff';
const SIGN_INK = '#14161c';
const SIGN_FONT = '"PingFang SC","HarmonyOS Sans SC","Noto Sans SC","Microsoft YaHei","Heiti SC",sans-serif';

/** Two chevrons ▶▶ (pointing right when `up` is false, pointing to the top of the canvas when true). */
function chevrons(g: CanvasRenderingContext2D, cx: number, cy: number, s: number, n: number, fill: string, core: string, outline: string | null): void {
  for (let k = 0; k < n; k++) {
    const x = cx + (k - (n - 1) / 2) * s * 0.78;
    const path = (): void => {
      g.beginPath();
      g.moveTo(x - s * 0.34, cy - s * 0.5);
      g.lineTo(x + s * 0.26, cy);
      g.lineTo(x - s * 0.34, cy + s * 0.5);
    };
    g.lineJoin = 'miter';
    g.lineCap = 'butt';
    if (outline) {
      path();
      g.strokeStyle = outline;
      g.lineWidth = s * 0.38;
      g.stroke();
    }
    path();
    g.strokeStyle = fill;
    g.lineWidth = s * 0.26;
    g.stroke();
    path();
    g.strokeStyle = core;
    g.lineWidth = s * 0.09;
    g.stroke();
  }
}

/** A yellow diamond warning board with a black rim (the classic rally "caution" sign). */
function diamond(g: CanvasRenderingContext2D, x: number, y: number, size: number): void {
  const c = size / 2;
  const d = (r: number): void => {
    g.beginPath();
    g.moveTo(x + c, y + c - r);
    g.lineTo(x + c + r, y + c);
    g.lineTo(x + c, y + c + r);
    g.lineTo(x + c - r, y + c);
    g.closePath();
  };
  d(c - 2);
  g.fillStyle = SIGN_INK;
  g.fill();
  d(c - 12);
  g.fillStyle = '#ffd21f';
  g.fill();
  d(c - 22);
  g.strokeStyle = SIGN_INK;
  g.lineWidth = 5;
  g.stroke();
}

function signLabel(g: CanvasRenderingContext2D, text: string, x: number, y: number, size: number, fill = SIGN_INK): void {
  g.font = `900 ${size}px ${SIGN_FONT}`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = fill;
  g.fillText(text, x, y);
}

/**
 * The atlas for everything built at the roadside for boost strips, jumps and crests: sign faces, hazard stripes,
 * the plank deck of a jump ramp, a white cell for plain vertex-coloured parts. `emissiveMap` lights the sign faces a
 * little (retro-reflective), so they read in shade and at dusk; the boost cells glow fully.
 */
export function getStageSignAtlas(): { map: THREE.CanvasTexture; emissiveMap: THREE.CanvasTexture } {
  const key = 'stageSigns';
  if (texCache.has(`${key}:map`)) return { map: texCache.get(`${key}:map`)!, emissiveMap: texCache.get(`${key}:emi`)! };
  const C = 256;
  const [cv, g] = makeCanvas(C * SIGN_COLS, C * SIGN_ROWS);
  const [ce, e] = makeCanvas(C * SIGN_COLS, C * SIGN_ROWS);
  e.fillStyle = '#000';
  e.fillRect(0, 0, ce.width, ce.height);
  const at = (cell: number): [number, number] => [(cell % SIGN_COLS) * C, Math.floor(cell / SIGN_COLS) * C];
  const rand = lcg(4242);

  // Boost board: dark navy, cyan rim, ▶▶ and 加速.
  const boostBoard = (ctx: CanvasRenderingContext2D, x: number, y: number, glowOnly: boolean): void => {
    ctx.fillStyle = glowOnly ? '#000' : '#0c1a2b';
    ctx.fillRect(x + 6, y + 6, C - 12, C - 12);
    ctx.strokeStyle = BOOST_CYAN;
    ctx.lineWidth = 12;
    ctx.strokeRect(x + 16, y + 16, C - 32, C - 32);
    chevrons(ctx, x + C / 2, y + C * 0.42, 86, 2, BOOST_CYAN, BOOST_CORE, null);
    signLabel(ctx, '加速', x + C / 2, y + C * 0.8, 52, glowOnly ? '#bfefff' : '#e8fdff');
  };
  {
    const [x, y] = at(SIGN_CELL.boost);
    boostBoard(g, x, y, false);
    boostBoard(e, x, y, true);
  }
  // Jump: car leaving a ramp, 飞跃.
  const jumpIcon = (ctx: CanvasRenderingContext2D, x: number, y: number): void => {
    ctx.fillStyle = SIGN_INK;
    // ramp
    ctx.beginPath();
    ctx.moveTo(x + 62, y + 150);
    ctx.lineTo(x + 122, y + 150);
    ctx.lineTo(x + 122, y + 128);
    ctx.closePath();
    ctx.fill();
    // car in the air, nose up
    ctx.save();
    ctx.translate(x + 150, y + 104);
    ctx.rotate(-0.28);
    ctx.fillRect(-30, -9, 60, 16);
    ctx.fillRect(-16, -22, 30, 14);
    ctx.beginPath();
    ctx.arc(-17, 9, 8, 0, Math.PI * 2);
    ctx.arc(19, 9, 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    // landing ground
    ctx.fillRect(x + 150, y + 150, 48, 7);
  };
  {
    const [x, y] = at(SIGN_CELL.jump);
    diamond(g, x, y, C);
    jumpIcon(g, x, y - 18);
    signLabel(g, '飞跃', x + C / 2, y + 178, 40);
    diamond(e, x, y, C);
  }
  {
    // Blind crest: a hill with an arrow over it, 盲坡.
    const [x, y] = at(SIGN_CELL.crest);
    diamond(g, x, y, C);
    g.fillStyle = SIGN_INK;
    g.beginPath();
    g.moveTo(x + 58, y + 140);
    g.quadraticCurveTo(x + 128, y + 56, x + 198, y + 140);
    g.closePath();
    g.fill();
    g.strokeStyle = '#ffd21f';
    g.lineWidth = 6;
    g.beginPath();
    g.moveTo(x + 104, y + 124);
    g.lineTo(x + 128, y + 96);
    g.lineTo(x + 152, y + 124);
    g.stroke();
    signLabel(g, '盲坡', x + C / 2, y + 176, 40);
    diamond(e, x, y, C);
  }
  {
    // Washboard: three wavy lines, 搓板.
    const [x, y] = at(SIGN_CELL.wash);
    diamond(g, x, y, C);
    g.strokeStyle = SIGN_INK;
    g.lineWidth = 9;
    for (let k = 0; k < 3; k++) {
      g.beginPath();
      for (let i = 0; i <= 24; i++) {
        const px = x + 70 + i * 5;
        const py = y + 92 + k * 22 + Math.sin(i * 0.9) * 7;
        if (i) g.lineTo(px, py);
        else g.moveTo(px, py);
      }
      g.stroke();
    }
    signLabel(g, '搓板', x + C / 2, y + 180, 40);
    diamond(e, x, y, C);
  }
  // Dim the warning boards' glow (only a little retro-reflection).
  {
    for (const cell of [SIGN_CELL.jump, SIGN_CELL.crest, SIGN_CELL.wash]) {
      const [x, y] = at(cell);
      e.fillStyle = 'rgba(0,0,0,0.55)';
      e.fillRect(x, y, C, C);
    }
  }
  {
    // Hazard stripes, yellow and black at 45°.
    const [x, y] = at(SIGN_CELL.hazard);
    g.save();
    g.beginPath();
    g.rect(x, y, C, C);
    g.clip();
    g.fillStyle = '#ffd21f';
    g.fillRect(x, y, C, C);
    g.fillStyle = SIGN_INK;
    for (let k = -C; k < C * 2; k += 64) {
      g.beginPath();
      g.moveTo(x + k, y);
      g.lineTo(x + k + 32, y);
      g.lineTo(x + k + 32 - C, y + C);
      g.lineTo(x + k - C, y + C);
      g.closePath();
      g.fill();
    }
    g.restore();
    e.fillStyle = '#3a3000';
    e.fillRect(x, y, C, C);
  }
  {
    // Ramp deck: weathered planks running across the road, dark gaps and grain.
    const [x, y] = at(SIGN_CELL.planks);
    const planks = 6;
    const h = C / planks;
    for (let k = 0; k < planks; k++) {
      const shade = 0.82 + rand() * 0.25;
      const r = Math.round(176 * shade);
      const gg = Math.round(132 * shade);
      const b = Math.round(86 * shade);
      g.fillStyle = `rgb(${r},${gg},${b})`;
      g.fillRect(x, y + k * h, C, h);
      g.strokeStyle = `rgba(70,45,25,0.35)`;
      g.lineWidth = 1.5;
      for (let l = 0; l < 5; l++) {
        const yy = y + k * h + 5 + rand() * (h - 10);
        g.beginPath();
        g.moveTo(x, yy);
        g.bezierCurveTo(x + C * 0.3, yy + (rand() - 0.5) * 6, x + C * 0.6, yy + (rand() - 0.5) * 6, x + C, yy);
        g.stroke();
      }
      g.fillStyle = '#2b1d12';
      g.fillRect(x, y + k * h, C, 5);
      // nail heads
      g.fillStyle = '#5b5550';
      for (const nx of [18, C / 2, C - 18]) g.fillRect(x + nx - 3, y + k * h + h / 2 - 3, 6, 6);
    }
  }
  {
    const [x, y] = at(SIGN_CELL.white);
    g.fillStyle = '#ffffff';
    g.fillRect(x, y, C, C);
  }
  {
    // Sign back: galvanised grey (drawn through the board's own alpha, see the material).
    const [x, y] = at(SIGN_CELL.back);
    g.fillStyle = '#7d838b';
    g.fillRect(x, y, C, C);
  }
  {
    // Banner over the road: 512 × 128, ▶▶▶ 加速带 ▶▶▶ on navy, cyan rims.
    const [x, y] = at(SIGN_CELL.banner);
    const draw = (ctx: CanvasRenderingContext2D, glow: boolean): void => {
      ctx.fillStyle = glow ? '#000' : '#0c1a2b';
      ctx.fillRect(x, y, 512, 128);
      ctx.fillStyle = BOOST_CYAN;
      ctx.fillRect(x, y + 6, 512, 10);
      ctx.fillRect(x, y + 112, 512, 10);
      chevrons(ctx, x + 84, y + 64, 50, 3, BOOST_CYAN, BOOST_CORE, null);
      chevrons(ctx, x + 428, y + 64, 50, 3, BOOST_CYAN, BOOST_CORE, null);
      signLabel(ctx, '加速带', x + 256, y + 66, 64, glow ? '#bfefff' : '#e8fdff');
    };
    draw(g, false);
    draw(e, true);
  }
  const map = finalizeTex(cv, true);
  const emissiveMap = finalizeTex(ce, true);
  map.anisotropy = 4;
  texCache.set(`${key}:map`, map);
  texCache.set(`${key}:emi`, emissiveMap);
  return { map, emissiveMap };
}

/**
 * One tile of the boost strip painted on the road (repeats along the road; v runs forward): a glowing cyan chevron
 * pointing the way, outlined dark so it reads on white snow too, with a glowing rail along each edge. Transparent
 * elsewhere, so the road shows through.
 */
export function getBoostStripTex(): THREE.CanvasTexture {
  const key = 'boostStrip';
  const ex = texCache.get(key);
  if (ex) return ex;
  const W = 256;
  const H = 256;
  const [cv, g] = makeCanvas(W, H);
  g.clearRect(0, 0, W, H);
  // Edge rails.
  for (const x of [6, W - 22]) {
    g.fillStyle = 'rgba(8,20,32,0.85)';
    g.fillRect(x - 3, 0, 22, H);
    g.fillStyle = BOOST_CYAN;
    g.fillRect(x, 0, 16, H);
    g.fillStyle = BOOST_CORE;
    g.fillRect(x + 5, 0, 6, H);
  }
  // One chevron pointing up the canvas (= forward along the road).
  // (Flat and fat: seen low along the road a pointed chevron squashes into thin lines.)
  const path = (): void => {
    g.beginPath();
    g.moveTo(W * 0.1, H * 0.78);
    g.lineTo(W * 0.5, H * 0.36);
    g.lineTo(W * 0.9, H * 0.78);
  };
  g.lineJoin = 'miter';
  g.miterLimit = 4;
  path();
  g.strokeStyle = 'rgba(8,20,32,0.92)';
  g.lineWidth = 96;
  g.stroke();
  path();
  g.strokeStyle = BOOST_CYAN;
  g.lineWidth = 72;
  g.stroke();
  path();
  g.strokeStyle = BOOST_CORE;
  g.lineWidth = 26;
  g.stroke();
  const tex = finalizeTex(cv, true, 1, 2);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.repeat.set(1, 1);
  tex.anisotropy = 8;
  texCache.set(key, tex);
  return tex;
}
