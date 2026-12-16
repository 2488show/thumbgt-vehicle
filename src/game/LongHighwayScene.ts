/**
 * Chunked streaming multi-biome scenery renderer for ultra-long real-world highways (e.g. 19 km Sella Ronda).
 * Splits the spline into ~500m contiguous chunks, dynamically hides/shows chunks within 1.6km/2km of the car,
 * keeps a moving Dolomites sky dome + mountain horizon centered on the player, and shifts sky/fog atmosphere
 * seamlessly across the 4 real-world alpine biomes: forest -> limestone cliff -> sunlit meadow -> high snow.
 */
import * as THREE from 'three';
import type { TrackSpline, TrackSample } from '../core/track/TrackSpline';
import type { HighwayBiome, TrackDefinition } from '../core/types';
import { getChaletWindowTex, getPassSignTex, getRallyTapeTex, getRoadTextures } from './RallyMaterials';
import { INK, PAL, Soup, lin, noise2, rng } from './toon';
import { buildStageFeatures, stageFeatureSignature, tickStageFeatures, type StageFeatures } from './TrackScene';
import { PROPS_V2 } from './vis/props';
import { visDensity } from './vis/quality';
import { Scatter } from './vis/scene/scatter';
import { K as VK, buildKit, pick } from './vis/scene/kit';
import { fbm, vnoise } from './vis/scene/geo';
import { tickSceneTime } from './vis/scene/material';
import { hazeUniform, mountainLayers, mountainMaterial, mountainRingGeometry } from './vis/scene/mountains';

const STEP = 2.5;
const CHUNK_LEN = 620;
const VIS_ARC = 1400;
const VIS_DIST2 = 1300 * 1300;

type Side = 'cliff' | 'rail' | 'trees' | 'open' | 'wall' | 'field';
type RGB = [number, number, number];

export interface HighwayScene {
  group: THREE.Group;
  heightAt(x: number, z: number): number;
  outline: { x: number; z: number }[];
  sunDir: THREE.Vector3;
  triangles: number;
  update(
    carPos: THREE.Vector3,
    carS: number,
    scene?: THREE.Scene,
    renderer?: THREE.WebGLRenderer,
    hemi?: THREE.HemisphereLight,
    sunLight?: THREE.DirectionalLight,
  ): void;
  dispose(): void;
}

interface BiomeAtmos {
  skyTop: THREE.Color;
  skyMid: THREE.Color;
  skyHorizon: THREE.Color;
  halo: THREE.Color;
  fog: THREE.Color;
  hemiSky: THREE.Color;
  hemiGnd: THREE.Color;
  hemiInt: number;
}

const ATMOS: Record<HighwayBiome, BiomeAtmos> = {
  forest: {
    skyTop: new THREE.Color(0x4a76a3),
    skyMid: new THREE.Color(0x8bb0cc),
    skyHorizon: new THREE.Color(0xe6d2b0),
    halo: new THREE.Color(0xffd28e),
    fog: new THREE.Color(0xdccbb0),
    hemiSky: new THREE.Color(0xdce8f7),
    hemiGnd: new THREE.Color(0x5b4f3b),
    hemiInt: 1.08,
  },
  cliff: {
    skyTop: new THREE.Color(0x3a679e),
    skyMid: new THREE.Color(0x7ca6cf),
    skyHorizon: new THREE.Color(0xd7e1ea),
    halo: new THREE.Color(0xffe1b5),
    fog: new THREE.Color(0xcfd9e2),
    hemiSky: new THREE.Color(0xd9e9fa),
    hemiGnd: new THREE.Color(0x69645c),
    hemiInt: 1.15,
  },
  meadow: {
    skyTop: new THREE.Color(0x4679ae),
    skyMid: new THREE.Color(0x90badb),
    skyHorizon: new THREE.Color(0xebd8b8),
    halo: new THREE.Color(0xffd896),
    fog: new THREE.Color(0xe0d1b8),
    hemiSky: new THREE.Color(0xe6f0fa),
    hemiGnd: new THREE.Color(0x5c6639),
    hemiInt: 1.16,
  },
  snow: {
    skyTop: new THREE.Color(0x4b74a2),
    skyMid: new THREE.Color(0x8db2d6),
    skyHorizon: new THREE.Color(0xd8e2ed),
    halo: new THREE.Color(0xffdfb0),
    fog: new THREE.Color(0xcbd9eb),
    hemiSky: new THREE.Color(0xd2e4fa),
    hemiGnd: new THREE.Color(0x6f84a6),
    hemiInt: 1.25,
  },
};

const BIOME_ID: Record<HighwayBiome, number> = { forest: 0, cliff: 1, meadow: 2, snow: 3 };

const scratch = (): TrackSample => ({
  s: 0,
  position: new THREE.Vector3(),
  tangent: new THREE.Vector3(),
  left: new THREE.Vector3(),
  normal: new THREE.Vector3(),
  width: 0,
  curvature: 0,
  grade: 0,
  heading: 0,
  kerbL: false,
  kerbR: false,
  runoffL: 'grass',
  runoffR: 'grass',
  barrierL: 0,
  barrierR: 0,
  sector: 0,
  cpIndex: 0,
});

function buildPineAssets(snow: boolean, cTrunk: RGB): {
  spruce: THREE.BufferGeometry;
  med: THREE.BufferGeometry;
  aut: THREE.BufferGeometry;
} {
  const addCone = (target: Soup, y0: number, y1: number, r: number, col: RGB, seg = 6, twist = 0): void => {
    const apex = new THREE.Vector3(0, y1, 0);
    for (let k = 0; k < seg; k++) {
      const a0 = twist + (k / seg) * Math.PI * 2;
      const a1 = twist + ((k + 1) / seg) * Math.PI * 2;
      target.tri(new THREE.Vector3(Math.cos(a0) * r, y0, Math.sin(a0) * r), apex, new THREE.Vector3(Math.cos(a1) * r, y0, Math.sin(a1) * r), col);
    }
  };
  const cPineDark = lin(0x1b321e);
  const cPine = lin(0x264128);
  const cPineTip = lin(snow ? 0xe0eaf7 : 0x335430);
  const cAut1 = lin(0x9b451c);
  const cAut2 = lin(0xbd6b24);
  const cAut3 = lin(0xd18c30);

  const sp = new Soup();
  sp.box(new THREE.Vector3(0, 1.1, 0), 0.22, 1.2, 0.22, 0, cTrunk);
  addCone(sp, 1.4, 4.6, 2.08, cPineDark, 6, 0);
  addCone(sp, 2.9, 6.4, 1.72, cPine, 6, 0.35);
  addCone(sp, 4.5, 8.2, 1.32, cPineDark, 6, 0.7);
  addCone(sp, 6.2, 10.6, 0.86, cPineTip, 6, 0.2);
  if (snow) {
    addCone(sp, 2.0, 4.75, 1.94, cPineTip, 6, 0.5);
    addCone(sp, 3.6, 6.55, 1.58, cPineTip, 6, 0.9);
  }

  const md = new Soup();
  md.box(new THREE.Vector3(0, 0.9, 0), 0.18, 1.0, 0.18, 0, cTrunk);
  addCone(md, 1.2, 4.1, 1.85, cPineDark, 6, 0);
  addCone(md, 2.6, 5.7, 1.42, cPine, 6, 0.45);
  addCone(md, 4.2, 7.6, 0.9, cPineTip, 6, 0.2);
  if (snow) addCone(md, 1.8, 4.25, 1.72, cPineTip, 6, 0.6);

  const au = new Soup();
  au.box(new THREE.Vector3(0, 1.2, 0), 0.19, 1.3, 0.19, 0, cTrunk);
  if (snow) {
    addCone(au, 1.5, 4.8, 1.98, cPineDark, 6, 0);
    addCone(au, 2.1, 5.1, 1.84, cPineTip, 6, 0.5);
    addCone(au, 3.7, 6.9, 1.2, cPineTip, 6, 0.9);
  } else {
    const ico = new THREE.IcosahedronGeometry(1.6, 0);
    const posA = ico.getAttribute('position');
    for (const [ox, oy, oz, sx, sy, col] of [
      [0, 3.5, 0, 1.15, 0.75, cAut1],
      [0.7, 4.2, 0.5, 0.85, 0.65, cAut2],
      [-0.65, 4.4, -0.45, 0.88, 0.65, cAut3],
    ] as const) {
      for (let k = 0; k < posA.count; k += 3) {
        const v0 = new THREE.Vector3().fromBufferAttribute(posA, k);
        const v1 = new THREE.Vector3().fromBufferAttribute(posA, k + 1);
        const v2 = new THREE.Vector3().fromBufferAttribute(posA, k + 2);
        for (const v of [v0, v1, v2]) {
          v.x = v.x * sx + ox;
          v.y = v.y * sy + oy;
          v.z = v.z * sx + oz;
        }
        au.tri(v0, v1, v2, col);
      }
    }
    ico.dispose();
  }
  return { spruce: sp.build(), med: md.build(), aut: au.build() };
}

export const buildLongHighwayScene = (track: TrackSpline, def: TrackDefinition): HighwayScene => {
  const group = new THREE.Group();
  const disposables: { dispose(): void }[] = [];
  const N = Math.round(track.length / STEP);
  const ds = track.length / N;
  const sm = scratch();

  const X = new Float32Array(N);
  const Y = new Float32Array(N);
  const Z = new Float32Array(N);
  const LX = new Float32Array(N);
  const LZ = new Float32Array(N);
  const HW = new Float32Array(N);
  const BL = new Float32Array(N);
  const BR = new Float32Array(N);
  const K = new Float32Array(N);
  const S = new Float32Array(N);
  const BIOME = new Uint8Array(N);
  const sideL: Side[] = new Array(N);
  const sideR: Side[] = new Array(N);
  const corridor = { kind: 'track' as const, minLateral: 0, maxLateral: 0 };

  for (let i = 0; i < N; i++) {
    const s = i * ds;
    track.sample(s, sm);
    S[i] = s;
    X[i] = sm.position.x;
    Y[i] = sm.position.y;
    Z[i] = sm.position.z;
    LX[i] = sm.left.x;
    LZ[i] = sm.left.z;
    HW[i] = sm.width / 2;
    K[i] = sm.curvature;
    track.corridorAt(s, 0, corridor);
    BL[i] = corridor.maxLateral;
    BR[i] = -corridor.minLateral;
    const cp = def.controlPoints[sm.cpIndex];
    sideL[i] = (cp.sideL as Side) ?? 'trees';
    sideR[i] = (cp.sideR as Side) ?? 'trees';
    const b: HighwayBiome = cp.biome ?? 'forest';
    BIOME[i] = BIOME_ID[b];
  }

  const W = (i: number): number => ((i % N) + N) % N;
  const P = (i: number, lat: number, y = 0): THREE.Vector3 => {
    const j = W(i);
    return new THREE.Vector3(X[j] + LX[j] * lat, Y[j] + y, Z[j] + LZ[j] * lat);
  };

  // Spatial hash of road sections (32m cells) -> O(1) heightAt & switchback terrain clearance
  const CELL = 32;
  const buckets = new Map<string, number[]>();
  for (let i = 0; i < N; i += 2) {
    const key = `${Math.floor(X[i] / CELL)},${Math.floor(Z[i] / CELL)}`;
    let arr = buckets.get(key);
    if (!arr) {
      arr = [];
      buckets.set(key, arr);
    }
    arr.push(i);
  }
  const nearestAny = (x: number, z: number, excludeIdx = -1, excludeArc = 10): { i: number; d: number } | null => {
    const cx = Math.floor(x / CELL);
    const cz = Math.floor(z / CELL);
    let bestD2 = Infinity;
    let bestI = -1;
    for (let ox = -2; ox <= 2; ox++) {
      for (let oz = -2; oz <= 2; oz++) {
        const arr = buckets.get(`${cx + ox},${cz + oz}`);
        if (!arr) continue;
        for (const k of arr) {
          if (excludeIdx >= 0) {
            let ad = Math.abs(k - excludeIdx);
            if (ad > N - ad) ad = N - ad;
            if (ad < excludeArc) continue;
          }
          const dx = X[k] - x;
          const dz = Z[k] - z;
          const d2 = dx * dx + dz * dz;
          if (d2 < bestD2) {
            bestD2 = d2;
            bestI = k;
          }
        }
      }
    }
    return bestI >= 0 ? { i: bestI, d: Math.sqrt(bestD2) } : null;
  };

  // Smooth procedural height field around any road point, dropping valleys & raising cliffs safely away from ANY road leg
  const terrainHeightAt = (x: number, z: number, refI: number, _sign: 1 | -1, outDist: number, tag: Side, biome: number): number => {
    const j = W(refI);
    const baseY = Y[j];
    const ridgeNoise = noise2(x / 85, z / 85) * 0.5 + 0.5;
    const fineNoise = noise2(x / 23, z / 23);
    let targetY = baseY;
    if (outDist <= 7.5) {
      targetY = baseY + (biome === 3 ? 0.22 : 0.04) + fineNoise * 0.12;
    } else if (tag === 'cliff') {
      const f = Math.min(1, (outDist - 6) / 26);
      const peak = (biome === 1 ? 22 : 16) * Math.pow(f, 0.9) * (0.45 + 0.75 * ridgeNoise);
      targetY = baseY + 1.8 * Math.min(1, (outDist - 6) / 10) + peak + fineNoise * 1.4;
    } else if (tag === 'rail' || tag === 'open') {
      const f = Math.min(1, (outDist - 4) / 28);
      const drop = (tag === 'rail' ? 20 : 12) * Math.pow(f, 0.9) * (0.55 + 0.55 * ridgeNoise);
      targetY = baseY - drop + fineNoise * 0.9;
    } else {
      const f = Math.min(1, (outDist - 6) / 28);
      targetY = baseY + f * (-3.0 + 11 * ridgeNoise) + fineNoise * (0.8 + 1.2 * f);
    }
    // Hard safety clearance: no outer terrain vertex within 24m of any other road point may rise above that road!
    if (outDist > 7.5) {
      const other = nearestAny(x, z, j, 10);
      if (other && other.d < 24) {
        const w = 1 - other.d / 24;
        const safeY = Y[other.i] - 4.2;
        if (targetY > safeY) targetY = targetY * (1 - w) + safeY * w;
      }
    }
    return targetY;
  };

  /* ── [景] 环形地形的剖面（路肩 → 内坡 → 山坡 → 外缘），地面高度、植被、物品包都按它算 ── */
  const ringOffsets = [0, 2.2, 8.5, 19, 34];
  const safeOut = (idx: number, sign: 1 | -1, wantOut: number): number => {
    const turnIn = sign * K[idx];
    if (turnIn > 0.008) return Math.min(wantOut, 0.62 / turnIn);
    return wantOut;
  };
  /** 第 i 段、sign 一侧、离中心线 out 米处的地面高度（在两圈之间线性插值，和网格一致）。 */
  const ringGround = (i: number, sign: 1 | -1, out: number): number => {
    const B = sign > 0 ? BL[i] : BR[i];
    const bi = BIOME[i];
    const tag = sign > 0 ? sideL[i] : sideR[i];
    if (out <= HW[i]) return Y[i];
    if (out <= B) return Y[i] + (bi === 3 ? 0.22 : 0.05) * ((out - HW[i]) / Math.max(0.01, B - HW[i]));
    let prevOut = B;
    let prevY = Y[i] + (bi === 3 ? 0.22 : 0.05);
    for (let r = 1; r < ringOffsets.length; r++) {
      const o = safeOut(i, sign, B + ringOffsets[r]);
      const y = terrainHeightAt(X[i] + LX[i] * sign * o, Z[i] + LZ[i] * sign * o, i, sign, o, tag, bi);
      if (out <= o || r === ringOffsets.length - 1) {
        const f = Math.min(1, Math.max(0, (out - prevOut) / Math.max(0.01, o - prevOut)));
        return prevY + (y - prevY) * f;
      }
      prevOut = o;
      prevY = y;
    }
    return prevY;
  };
  const heightAt = (x: number, z: number): number => {
    const near = nearestAny(x, z);
    if (!near) return -8 + noise2(x / 90, z / 90) * 14;
    const i = near.i;
    const lat = (x - X[i]) * LX[i] + (z - Z[i]) * LZ[i];
    return ringGround(i, lat >= 0 ? 1 : -1, Math.abs(lat));
  };

  /* ── Sun & Shared Materials ── */
  const startSm = track.sample(0, scratch());
  const sunDir = new THREE.Vector3(
    startSm.tangent.x * 0.85 + startSm.left.x * 0.52,
    0.26,
    startSm.tangent.z * 0.85 + startSm.left.z * 0.52,
  ).normalize();

  const texDirt = getRoadTextures('dirt');
  const texAlpine = getRoadTextures('alpine');
  const texSnow = getRoadTextures('snow');
  const roadMats = [
    new THREE.MeshStandardMaterial({ map: texDirt.map, normalMap: texDirt.normalMap, normalScale: new THREE.Vector2(0.55, 0.55), roughnessMap: texDirt.roughnessMap, roughness: 0.96, metalness: 0.01 }),
    new THREE.MeshStandardMaterial({ map: texAlpine.map, normalMap: texAlpine.normalMap, normalScale: new THREE.Vector2(0.45, 0.45), roughnessMap: texAlpine.roughnessMap, roughness: 0.82, metalness: 0.02 }),
    new THREE.MeshStandardMaterial({ map: texDirt.map, normalMap: texDirt.normalMap, normalScale: new THREE.Vector2(0.52, 0.52), roughnessMap: texDirt.roughnessMap, roughness: 0.95, metalness: 0.01 }),
    new THREE.MeshStandardMaterial({ map: texSnow.map, normalMap: texSnow.normalMap, normalScale: new THREE.Vector2(0.58, 0.58), roughnessMap: texSnow.roughnessMap, roughness: 0.84, metalness: 0.01 }),
  ];
  const terrainMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0.02 });
  const propVColMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0.02 });
  const tapeMat = new THREE.MeshStandardMaterial({ map: getRallyTapeTex(), side: THREE.DoubleSide, roughness: 0.48 });
  // [景] 树、草、石头用 vis/scene 的共用套件（秋林配色给森林 / 草甸 / 悬崖，雪林配色给雪区）
  const kitAut = buildKit('autumn');
  const kitSnow = buildKit('snow');

  // Alpine Chalet & Lamp shared assets (for Meadow + Snow towns/passes)
  const { map: chMap, emissiveMap: chEm } = getChaletWindowTex();
  const chaletWallGeo = new THREE.BoxGeometry(9.0, 5.0, 6.6);
  const chaletMat = new THREE.MeshStandardMaterial({ map: chMap, emissiveMap: chEm, emissive: new THREE.Color(0xffcc6e), emissiveIntensity: 1.5, roughness: 0.8 });
  const cSnowRoof = lin(0xebf1fa);
  const cWoodRoof = lin(0x5a3e2e);
  const roofSoupSnow = new Soup();
  const roofSoupWood = new Soup();
  for (const [rs, col] of [[roofSoupSnow, cSnowRoof], [roofSoupWood, cWoodRoof]] as const) {
    rs.quad(new THREE.Vector3(-5, 0, 3.9), new THREE.Vector3(5, 0, 3.9), new THREE.Vector3(5, 3, 0), new THREE.Vector3(-5, 3, 0), col);
    rs.quad(new THREE.Vector3(5, 0, -3.9), new THREE.Vector3(-5, 0, -3.9), new THREE.Vector3(-5, 3, 0), new THREE.Vector3(5, 3, 0), col);
    rs.tri(new THREE.Vector3(5, 0, 3.9), new THREE.Vector3(5, 0, -3.9), new THREE.Vector3(5, 3, 0), lin(0x4b382a));
    rs.tri(new THREE.Vector3(-5, 0, -3.9), new THREE.Vector3(-5, 0, 3.9), new THREE.Vector3(-5, 3, 0), lin(0x4b382a));
  }
  const roofGeoSnow = roofSoupSnow.build();
  const roofGeoWood = roofSoupWood.build();
  const lampPostGeo = new THREE.CylinderGeometry(0.06, 0.085, 4.4, 7);
  lampPostGeo.translate(0, 2.2, 0);
  const lampBulbGeo = new THREE.SphereGeometry(0.2, 10, 8);
  const lampPostMat = new THREE.MeshStandardMaterial({ color: 0x222730, roughness: 0.65 });
  const lampBulbMat = new THREE.MeshStandardMaterial({ color: 0xffeaa8, emissive: new THREE.Color(0xffbd4a), emissiveIntensity: 3.0 });

  // Chevron corner sign texture (shared across cliff / alpine hairpins)
  const chevCv = document.createElement('canvas');
  chevCv.width = 128;
  chevCv.height = 64;
  const cg = chevCv.getContext('2d') as CanvasRenderingContext2D;
  cg.fillStyle = '#f2c24b';
  cg.fillRect(0, 0, 128, 64);
  cg.fillStyle = '#1a1420';
  for (let k = 0; k < 3; k++) {
    const x = 14 + k * 40;
    cg.beginPath();
    cg.moveTo(x, 6);
    cg.lineTo(x + 22, 32);
    cg.lineTo(x, 58);
    cg.lineTo(x + 14, 58);
    cg.lineTo(x + 36, 32);
    cg.lineTo(x + 14, 6);
    cg.closePath();
    cg.fill();
  }
  cg.lineWidth = 5;
  cg.strokeStyle = '#1a1420';
  cg.strokeRect(3, 3, 122, 58);
  const chevTex = new THREE.CanvasTexture(chevCv);
  chevTex.colorSpace = THREE.SRGBColorSpace;
  const chevMat = new THREE.MeshBasicMaterial({ map: chevTex, side: THREE.DoubleSide });

  disposables.push(
    ...roadMats,
    terrainMat,
    propVColMat,
    tapeMat,
    kitAut,
    kitSnow,
    chaletWallGeo,
    chaletMat,
    roofGeoSnow,
    roofGeoWood,
    lampPostGeo,
    lampBulbGeo,
    lampPostMat,
    lampBulbMat,
    chevTex,
    chevMat,
  );

  // Palettes per biome [grass, grassDark, earth, rock, rockDark]
  // [景] 和秋林 / 雪林同一套配色：森林橄榄黄绿、悬崖灰白石灰岩、草甸偏绿、雪区白和蓝影
  const PALETTES: [RGB, RGB, RGB, RGB, RGB][] = [
    [lin(0x8f8044), lin(0x7b6f3c), lin(0x8b6a4a), lin(0x8a8278), lin(0x6e675e)], // 0 forest
    [lin(0x7d8040), lin(0x6a6e36), lin(0x9a9184), lin(0xc4beb2), lin(0x9d968a)], // 1 cliff (Dolomites pale limestone!)
    [lin(0x86933e), lin(0x6f8034), lin(0x8b6a4a), lin(0x9a948a), lin(0x787268)], // 2 meadow
    [lin(0xe3e9f2), lin(0xccd8ea), lin(0xd3deec), lin(0x7d8796), lin(0x606b7c)], // 3 snow
  ];
  const cRail = lin(PAL.rail);
  const cRailDark = lin(PAL.railDark);
  const cFence = lin(0x5e4532);
  const cFenceDark = lin(0x463223);
  const cInk = lin(INK);

  // Landmarks mapped to nearest fine index
  const lmBySection = new Map<number, { name: string; elevM?: number }>();
  for (const lm of track.landmarksWithS()) {
    const idx = W(Math.round(lm.s / ds));
    lmBySection.set(idx, { name: lm.name, elevM: lm.elevM });
  }

  /* ── Build contiguous 500m Chunks ── */
  const chunkSecs = Math.max(40, Math.round(CHUNK_LEN / ds));
  interface ChunkRec {
    group: THREE.Group;
    sMid: number;
    cx: number;
    cz: number;
  }
  const chunks: ChunkRec[] = [];
  const featChunks: { group: THREE.Group; feats: StageFeatures; from: number; to: number; snow: boolean }[] = [];
  let totalTriangles = 0;
  const rand = rng(9021);
  const propQ = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);

  /* ── [景] 全图共用的两套实例化散布（格子 200 米，1.4 公里外不画），每段路往里加东西 ── */
  const scAut = new Scatter(kitAut.kinds, 200, VIS_ARC);
  const scSnow = new Scatter(kitSnow.kinds, 200, VIS_ARC);
  const Dn = visDensity();
  const R = rng(7713);
  const TAU = Math.PI * 2;
  const meadowGrass = [new THREE.Color(0x86933e), new THREE.Color(0x96a246), new THREE.Color(0x748634), new THREE.Color(0xa09a48)];
  const limestone = [new THREE.Color(0xc4beb2), new THREE.Color(0xb5ad9f), new THREE.Color(0xd0cabd), new THREE.Color(0xa9a194)];
  const poisson = (mean: number): number => {
    let n = Math.floor(mean);
    if (R() < mean - n) n++;
    return n;
  };
  const populateSection = (i: number, chalets: { i: number; sign: 1 | -1 }[]): void => {
    const bi = BIOME[i];
    const snow = bi === 3;
    const sc = snow ? scSnow : scAut;
    const C = (snow ? kitSnow : kitAut).colors;
    const j = W(i + 1);
    for (const sign of [1, -1] as const) {
      const tag = sign > 0 ? sideL[i] : sideR[i];
      const B = sign > 0 ? BL[i] : BR[i];
      const hw = HW[i];
      if (!PROPS_V2 && chalets.some((ch) => ch.sign === sign && Math.abs(ch.i - i) < 7)) continue;
      const pt = (out: number, f: number): [number, number] => [
        X[i] + (X[j] - X[i]) * f + LX[i] * sign * out,
        Z[i] + (Z[j] - Z[i]) * f + LZ[i] * sign * out,
      ];
      const clear = (x: number, z: number, margin: number): boolean => {
        const o = nearestAny(x, z, -1, 0);
        return !o || o.d > B + margin;
      };
      const maxOut = safeOut(i, sign, B + 34);
      // 草
      const nG = poisson((snow ? 1 : bi === 1 ? 2 : 3.6) * Dn);
      for (let k = 0; k < nG; k++) {
        const out = Math.min(maxOut, hw - 0.3 + Math.pow(R(), 2) * (B + 9 - hw));
        const [x, z] = pt(out, R());
        if (out > B && !clear(x, z, 0.2)) continue;
        const dry = snow || bi === 1 || (bi === 0 && fbm(x / 24, z / 24, 3) > 0.1);
        const tall = out > B - 0.6 && R() < (snow ? 0.6 : 0.4);
        const s0 = 0.85 + R() * 0.6;
        sc.add(tall ? VK.tallGrass : VK.grass, x, ringGround(i, sign, out) - 0.03, z, R() * TAU, s0, s0 * (0.8 + R() * 0.5), s0, pick(dry ? C.dryGrass : bi === 2 ? meadowGrass : C.grass, R(), 0.12, R()));
      }
      if (bi === 0 && R() < 0.6 * Dn) {
        const out = hw + 0.2 + R() * (B + 7 - hw);
        const [x, z] = pt(out, R());
        const s0 = 0.8 + R() * 0.8;
        sc.add(VK.litter, x, ringGround(i, sign, out), z, R() * TAU, s0, 1, s0, pick(C.litter, R(), 0.15, R()));
      }
      if (tag !== 'cliff' && R() < (snow ? 0.12 : 0.3) * Dn) {
        const out = Math.min(maxOut, B + 0.8 + R() * 12);
        const [x, z] = pt(out, R());
        if (clear(x, z, 0.5)) {
          const s0 = 0.7 + R() * 0.9;
          sc.add(VK.bush, x, ringGround(i, sign, out) - 0.1, z, R() * TAU, s0, s0 * (0.8 + R() * 0.4), s0, pick(C.bush, R(), 0.1, R()));
        }
      }
      if (snow && R() < 0.4 * Dn) {
        const out = Math.min(maxOut, B + 0.4 + R() * 6);
        const [x, z] = pt(out, R());
        if (clear(x, z, 0.2)) {
          const s0 = 1.4 + R() * 2.2;
          sc.add(VK.mound, x, ringGround(i, sign, out) - 0.15, z, R() * TAU, s0, 0.5 + R() * 0.9, s0 * (0.7 + R() * 0.6), null);
        }
      }
      // 石头和岩石露头（悬崖段是灰白的石灰岩墙）
      const cliffy = tag === 'cliff';
      if (R() < (cliffy ? 0.55 : 0.2) * Dn) {
        const out = Math.min(maxOut, hw + 0.5 + R() * (B + 9 - hw));
        const [x, z] = pt(out, R());
        if (out < B || clear(x, z, 0)) {
          const big = out > B + 1.5 ? 0.6 + R() * 1.1 : 0.18 + R() * 0.3;
          sc.add(VK.rock, x, ringGround(i, sign, out) - big * 0.12, z, R() * TAU, big, big * (0.7 + R() * 0.5), big * (0.8 + R() * 0.5), pick(bi === 1 ? limestone : C.rock, R(), 0.1, R()));
        }
      }
      if ((cliffy && R() < 0.75) || (tag === 'trees' && vnoise(S[i] / 32, sign * 3.1, 9) > 0.4 && R() < 0.3)) {
        const out = Math.min(maxOut, B + (cliffy ? 1 + R() * 8 : 2 + R() * 8));
        const [x, z] = pt(out, R());
        if (clear(x, z, cliffy ? 0.3 : 1)) {
          const w = cliffy ? 2 + R() * 2.5 : 0.9 + R() * 1.3;
          const h = cliffy ? 3 + R() * 5 : 0.8 + R() * 1.6;
          sc.add(VK.slab, x, ringGround(i, sign, out) - h * 0.25, z, Math.atan2(LX[i], LZ[i]) + (R() - 0.5) * 0.9, w, h, w * (0.7 + R() * 0.5), pick(bi === 1 || cliffy ? limestone : C.rock, R(), 0.12, R()), (R() - 0.5) * 0.25, (R() - 0.5) * 0.25);
        }
      }
      // 树：森林、雪区密，草甸、悬崖稀
      if (i % 2 === 0 && !cliffy) {
        const dens = bi === 0 ? 0.95 : snow ? 0.8 : bi === 2 ? 0.35 : 0.3;
        const tries = Math.max(1, Math.round(3 * Math.max(0.55, Dn)));
        for (let k = 0; k < tries; k++) {
          if (R() > dens) continue;
          const out = Math.min(maxOut - 1, k === 0 ? B + 1.6 + R() * 5 : B + 6 + R() * 26);
          const [x, z] = pt(out, R() * 2);
          if (!clear(x, z, 1.0)) continue;
          const y = ringGround(i, sign, out) - 0.35;
          const r = R();
          const s0 = (0.85 + R() * 0.55) * (0.9 + R() * 0.3);
          const sy = s0 * (0.88 + R() * 0.35);
          const yaw = R() * TAU;
          if (snow) {
            sc.add(r < 0.55 ? VK.pineA : r < 0.88 ? VK.pineB : VK.larch, x, y, z, yaw, s0, sy, s0, pick(r < 0.88 ? C.pine : C.larch, R(), 0.1, R()));
          } else {
            const aut = bi === 2 ? 0.35 : 0.22;
            if (r < 1 - aut) sc.add(R() < 0.55 ? VK.pineA : VK.pineB, x, y, z, yaw, s0, sy, s0, pick(C.pine, R(), 0.1, R()));
            else if (R() < 0.6) sc.add(VK.larch, x, y, z, yaw, s0, sy, s0, pick(C.larch, R(), 0.12, R()));
            else sc.add(VK.broad, x, y, z, yaw, s0, sy, s0, pick(C.broad, R(), 0.12, R()));
          }
        }
      }
    }
  };

  for (let i0 = 0; i0 < N; i0 += chunkSecs) {
    const i1 = Math.min(N, i0 + chunkSecs);
    const cgGroup = new THREE.Group();
    const midIdx = Math.min(N - 1, Math.floor((i0 + i1) / 2));
    const sMid = S[midIdx];
    const cx = X[midIdx];
    const cz = Z[midIdx];

    // 1. Road ribbons grouped cleanly by biome so transitions match physics surface exact to the section!
    const roadPos: number[][] = [[], [], [], []];
    const roadUv: number[][] = [[], [], [], []];
    const vStep = 1 / 12;
    const pushV = (b: number, p: THREE.Vector3, u: number, v: number): void => {
      roadPos[b].push(p.x, p.y, p.z);
      roadUv[b].push(u, v);
    };
    for (let i = i0; i < i1; i++) {
      const j = W(i + 1);
      const b = BIOME[i];
      const v0 = S[i] * vStep;
      const v1 = (i === N - 1 ? track.length : S[j]) * vStep;
      const L0 = P(i, HW[i], 0);
      const M0 = P(i, 0, 0.025);
      const R0 = P(i, -HW[i], 0);
      const L1 = P(j, HW[j], 0);
      const M1 = P(j, 0, 0.025);
      const R1 = P(j, -HW[j], 0);
      pushV(b, L0, 0, v0);
      pushV(b, M0, 0.5, v0);
      pushV(b, M1, 0.5, v1);
      pushV(b, L0, 0, v0);
      pushV(b, M1, 0.5, v1);
      pushV(b, L1, 0, v1);
      pushV(b, M0, 0.5, v0);
      pushV(b, R0, 1, v0);
      pushV(b, R1, 1, v1);
      pushV(b, M0, 0.5, v0);
      pushV(b, R1, 1, v1);
      pushV(b, M1, 0.5, v1);
    }
    for (let b = 0; b < 4; b++) {
      if (!roadPos[b].length) continue;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(roadPos[b], 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(roadUv[b], 2));
      geo.computeVertexNormals();
      const m = new THREE.Mesh(geo, roadMats[b]);
      m.receiveShadow = true;
      m.matrixAutoUpdate = false;
      cgGroup.add(m);
      disposables.push(geo);
      totalTriangles += roadPos[b].length / 9;
    }

    // 2. Sculpted Multi-Ring Corridor Terrain (verge -> inner slope -> hillside/valley -> distant mountain wall)
    const terrSoup = new Soup((i1 - i0) * 28);
    const propSoup = new Soup((i1 - i0) * 6);
    const tapePos: number[] = [];
    const tapeUv: number[] = [];
    const chevPos: number[] = [];
    const chevUv: number[] = [];
    let uTapeL = 0;
    let uTapeR = 0;

    const buildTerrainRingSide = (sign: 1 | -1): void => {
      for (let i = i0; i < i1; i++) {
        const j = W(i + 1);
        const bi = BIOME[i];
        const pal = PALETTES[bi];
        const tag = sign > 0 ? sideL[i] : sideR[i];
        const tagN = sign > 0 ? sideL[j] : sideR[j];
        const B0 = sign > 0 ? BL[i] : BR[i];
        const B1 = sign > 0 ? BL[j] : BR[j];
        const hw0 = HW[i];
        const hw1 = HW[j];

        // Verge strip (road edge -> barrier corridor)
        const vEdge0 = P(i, sign * hw0, 0);
        const vEdge1 = P(j, sign * hw1, 0);
        const vBar0 = P(i, sign * B0, bi === 3 ? 0.22 : 0.05);
        const vBar1 = P(j, sign * B1, bi === 3 ? 0.22 : 0.05);
        const vergeCol = noise2((i * ds) / 14, sign > 0 ? 1.3 : 7.8) > 0.1 ? pal[1] : pal[0];
        if (sign > 0) terrSoup.quad(vBar0, vEdge0, vEdge1, vBar1, vergeCol);
        else terrSoup.quad(vEdge0, vBar0, vBar1, vEdge1, vergeCol);

        // Outer corridor rings (curvature-clamped on inside turns + dropped skirt at outer rim)
        let prev0 = vBar0;
        let prev1 = vBar1;
        for (let r = 1; r < ringOffsets.length; r++) {
          const out0 = safeOut(i, sign, B0 + ringOffsets[r]);
          const out1 = safeOut(j, sign, B1 + ringOffsets[r]);
          const p0x = X[i] + LX[i] * sign * out0;
          const p0z = Z[i] + LZ[i] * sign * out0;
          const p1x = X[j] + LX[j] * sign * out1;
          const p1z = Z[j] + LZ[j] * sign * out1;
          const y0 = terrainHeightAt(p0x, p0z, i, sign, out0, tag, bi);
          const y1 = terrainHeightAt(p1x, p1z, j, sign, out1, tagN, BIOME[j]);
          const next0 = new THREE.Vector3(p0x, y0, p0z);
          const next1 = new THREE.Vector3(p1x, y1, p1z);
          const col =
            tag === 'cliff' && r >= 2
              ? noise2((i * ds) / 9, r + 2.1) > 0
                ? pal[3]
                : pal[4]
              : r === 1 && tag === 'trees'
                ? pal[2]
                : noise2(p0x / 30, p0z / 30) > 0
                  ? pal[0]
                  : pal[1];
          if (sign > 0) terrSoup.quad(next0, prev0, prev1, next1, col);
          else terrSoup.quad(prev0, next0, next1, prev1, col);
          prev0 = next0;
          prev1 = next1;
        }
        const sk0 = prev0.clone();
        const sk1 = prev1.clone();
        sk0.y -= 18;
        sk1.y -= 18;
        if (sign > 0) terrSoup.quad(sk0, prev0, prev1, sk1, pal[1]);
        else terrSoup.quad(prev0, sk0, sk1, prev1, pal[1]);

        // Roadside barriers: alpine steel guardrails on cliff/rail drops, snow fences on snow, rally tape in forest bends
        // [景] 路边物品归物品包：PROPS_V2 打开后不再画
        if (PROPS_V2) {
          // 物品包负责
        } else if (tag === 'rail' || (bi === 1 && Math.abs(K[i]) > 1 / 120 && (K[i] > 0 ? sign < 0 : sign > 0))) {
          const inset = -sign * 0.25;
          const r0 = P(i, sign * B0 + inset, 0.42);
          const r1 = P(j, sign * B1 + inset, 0.42);
          const r2 = P(j, sign * B1 + inset, 0.78);
          const r3 = P(i, sign * B0 + inset, 0.78);
          if (sign > 0) {
            propSoup.quad(r0, r1, r2, r3, cRail);
            propSoup.quad(r1, r0, r3, r2, cRailDark);
          } else {
            propSoup.quad(r0, r3, r2, r1, cRail);
            propSoup.quad(r1, r2, r3, r0, cRailDark);
          }
          if (i % 2 === 0) {
            propSoup.box(P(i, sign * B0 + inset, 0.38), 0.05, 0.38, 0.05, Math.atan2(LX[i], LZ[i]), cInk);
          }
        } else if (bi === 3 && ((tag === 'trees' && i % 52 < 30) || (Math.abs(K[i]) > 1 / 110 && (K[i] > 0 ? sign < 0 : sign > 0)))) {
          const l0 = sign * (hw0 + 1.2);
          const l1 = sign * (hw1 + 1.2);
          for (const ry of [0.4, 0.82]) {
            const p0 = P(i, l0, ry - 0.04);
            const p1 = P(j, l1, ry - 0.04);
            const p2 = P(j, l1, ry + 0.04);
            const p3 = P(i, l0, ry + 0.04);
            propSoup.quad(p0, p1, p2, p3, cFence);
            propSoup.quad(p1, p0, p3, p2, cFenceDark);
          }
          if (i % 2 === 0) propSoup.box(P(i, l0, 0.48), 0.06, 0.48, 0.06, Math.atan2(LX[i], LZ[i]), cFenceDark);
        } else if (bi === 0 && ((tag === 'trees' && i % 70 < 40) || (Math.abs(K[i]) > 1 / 110 && (K[i] > 0 ? sign < 0 : sign > 0)))) {
          const l0 = sign * (hw0 + 0.88);
          const l1 = sign * (hw1 + 0.88);
          const a = P(i, l0, 0.72);
          const b = P(j, l1, 0.72);
          const h = 0.085;
          tapePos.push(a.x, a.y, a.z, b.x, b.y, b.z, b.x, b.y + h, b.z, a.x, a.y, a.z, b.x, b.y + h, b.z, a.x, a.y + h, a.z);
          const len = a.distanceTo(b);
          const u0 = (sign > 0 ? uTapeL : uTapeR) * 0.45;
          const u1 = ((sign > 0 ? uTapeL : uTapeR) + len) * 0.45;
          if (sign > 0) uTapeL += len;
          else uTapeR += len;
          tapeUv.push(u0, 0, u1, 0, u1, 1, u0, 0, u1, 1, u0, 1);
          if (i % 3 === 0) propSoup.box(P(i, l0, 0.42), 0.035, 0.45, 0.035, 0, cFenceDark);
        }

        // Corner chevron boards on outside of tight turns (|K| > 1/65)
        if (!PROPS_V2 && i % 4 === 0 && Math.abs(K[i]) > 1 / 65) {
          const outside = K[i] > 0 ? sign < 0 : sign > 0;
          if (outside) {
            const a = P(W(i - 1), sign * (B0 - 0.35), 0.95);
            const bq = P(j, sign * (B1 - 0.35), 0.95);
            const h = 0.95;
            chevPos.push(a.x, a.y, a.z, bq.x, bq.y, bq.z, bq.x, bq.y + h, bq.z, a.x, a.y, a.z, bq.x, bq.y + h, bq.z, a.x, a.y + h, a.z);
            chevUv.push(0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1);
          }
        }
      }
    };
    buildTerrainRingSide(1);
    buildTerrainRingSide(-1);

    const terrGeo = terrSoup.build();
    const terrMesh = new THREE.Mesh(terrGeo, terrainMat);
    terrMesh.receiveShadow = true;
    terrMesh.matrixAutoUpdate = false;
    cgGroup.add(terrMesh);
    disposables.push(terrGeo);
    totalTriangles += terrSoup.triangles;

    if (propSoup.triangles > 0) {
      const pGeo = propSoup.build();
      const pMesh = new THREE.Mesh(pGeo, propVColMat);
      pMesh.castShadow = true;
      pMesh.matrixAutoUpdate = false;
      cgGroup.add(pMesh);
      disposables.push(pGeo);
      totalTriangles += propSoup.triangles;
    }

    if (tapePos.length) {
      const tGeo = new THREE.BufferGeometry();
      tGeo.setAttribute('position', new THREE.Float32BufferAttribute(tapePos, 3));
      tGeo.setAttribute('uv', new THREE.Float32BufferAttribute(tapeUv, 2));
      tGeo.computeVertexNormals();
      const tm = new THREE.Mesh(tGeo, tapeMat);
      tm.matrixAutoUpdate = false;
      cgGroup.add(tm);
      disposables.push(tGeo);
    }

    if (chevPos.length) {
      const cGeo = new THREE.BufferGeometry();
      cGeo.setAttribute('position', new THREE.Float32BufferAttribute(chevPos, 3));
      cGeo.setAttribute('uv', new THREE.Float32BufferAttribute(chevUv, 2));
      const cm = new THREE.Mesh(cGeo, chevMat);
      cm.matrixAutoUpdate = false;
      cgGroup.add(cm);
      disposables.push(cGeo);
    }

    // 3. Instanced Biome Props per Chunk (Trees, Rocks, Chalets, Streetlamps, Pass Signposts)
    const chaletWalls: THREE.Matrix4[] = [];
    const chaletRoofsSnow: THREE.Matrix4[] = [];
    const chaletRoofsWood: THREE.Matrix4[] = [];
    const lampPosts: THREE.Matrix4[] = [];
    const lampBulbs: THREE.Matrix4[] = [];

    const chunkChalets: { i: number; sign: 1 | -1 }[] = [];
    for (let i = i0; i < i1; i++) {
      const bi = BIOME[i];
      // Chalets in Meadow (every ~55m on open/trees side) & Snow (every ~75m)（[景] 归物品包）
      if (!PROPS_V2 && ((bi === 2 && i % 22 === 6) || (bi === 3 && i % 30 === 10))) {
        const sign = (i % 2 === 0 ? 1 : -1) as 1 | -1;
        const tag = sign > 0 ? sideL[i] : sideR[i];
        if (tag !== 'rail' && tag !== 'cliff') {
          const out = (sign > 0 ? BL[i] : BR[i]) + 7.5;
          const cp = P(i, sign * out, 0);
          const nearOther = nearestAny(cp.x, cp.z, i, 8);
          if (!nearOther || nearOther.d > 14) {
            const cy = terrainHeightAt(cp.x, cp.z, i, sign, out, tag, bi);
            propQ.setFromAxisAngle(up, Math.atan2(LX[i], LZ[i]));
            chaletWalls.push(new THREE.Matrix4().compose(new THREE.Vector3(cp.x, cy + 2.3, cp.z), propQ, new THREE.Vector3(1, 1, 1)));
            (bi === 3 ? chaletRoofsSnow : chaletRoofsWood).push(new THREE.Matrix4().compose(new THREE.Vector3(cp.x, cy + 4.75, cp.z), propQ, new THREE.Vector3(1, 1, 1)));
            chunkChalets.push({ i, sign });
          }
        }
      }

      // Warm amber streetlamps in Snow & Meadow villages（[景] 归物品包）
      if (!PROPS_V2 && ((bi === 3 && i % 14 === 2) || (bi === 2 && i % 22 === 6))) {
        const sign = (i % 2 === 0 ? 1 : -1) as 1 | -1;
        const p = P(i, sign * (HW[i] + 1.55), 0);
        lampPosts.push(new THREE.Matrix4().makeTranslation(p.x, p.y, p.z));
        lampBulbs.push(new THREE.Matrix4().makeTranslation(p.x - sign * 0.25, p.y + 4.3, p.z));
      }

      // Landmark mountain pass overhead/roadside signpost
      const lm = PROPS_V2 ? undefined : lmBySection.get(i);
      if (lm) {
        const signPos = P(i, HW[i] + 2.4, 2.3);
        const yaw = Math.atan2(LX[i], LZ[i]) + Math.PI / 2;
        const sMat = new THREE.MeshBasicMaterial({ map: getPassSignTex(lm.name, lm.elevM), side: THREE.DoubleSide });
        const sGeo = new THREE.PlaneGeometry(4.4, 1.4);
        const sMesh = new THREE.Mesh(sGeo, sMat);
        sMesh.position.copy(signPos);
        sMesh.rotation.y = yaw;
        cgGroup.add(sMesh);
        const postM = new THREE.Mesh(new THREE.BoxGeometry(0.16, 2.6, 0.16), lampPostMat);
        postM.position.set(signPos.x, signPos.y - 1.2, signPos.z);
        cgGroup.add(postM);
        disposables.push(sMat, sGeo, postM.geometry);
      }

      // [景] 树、草、灌木、石头、雪堆：放进全图共用的实例化散布（按格子分级），每块路不再各自建一套
      populateSection(i, chunkChalets);
    }

    const addInst = (g: THREE.BufferGeometry, m: THREE.Material, list: THREE.Matrix4[], shadow = false): void => {
      if (!list.length) return;
      const im = new THREE.InstancedMesh(g, m, list.length);
      im.castShadow = shadow;
      im.receiveShadow = shadow;
      list.forEach((mat4, k) => im.setMatrixAt(k, mat4));
      im.instanceMatrix.needsUpdate = true;
      im.frustumCulled = false;
      cgGroup.add(im);
    };
    addInst(chaletWallGeo, chaletMat, chaletWalls, true);
    addInst(roofGeoSnow, propVColMat, chaletRoofsSnow, true);
    addInst(roofGeoWood, propVColMat, chaletRoofsWood, true);
    addInst(lampPostGeo, lampPostMat, lampPosts, false);
    addInst(lampBulbGeo, lampBulbMat, lampBulbs, false);

    // [视] Boost strips, jump ramps and crest boards that start in this chunk (built only here, shown with it).
    const fFrom = S[i0];
    const fTo = i1 < N ? S[i1] : track.length;
    const feats = buildStageFeatures(track, { snow: BIOME[midIdx] === 3, from: fFrom, to: fTo });
    cgGroup.add(feats.group);
    totalTriangles += feats.triangles;
    featChunks.push({ group: cgGroup, feats, from: fFrom, to: fTo, snow: BIOME[midIdx] === 3 });

    cgGroup.visible = false;
    group.add(cgGroup);
    chunks.push({ group: cgGroup, sMid, cx, cz });
  }

  for (const sc of [scAut, scSnow]) {
    group.add(sc.build());
    totalTriangles += sc.trianglesNear * 0.15;
  }

  /* ── Moving Horizon Group (Sky Dome + Two-Tier Jagged Dolomites Ridges) ── */
  const horizonGroup = new THREE.Group();
  const skyUniforms = {
    top: { value: ATMOS.forest.skyTop.clone() },
    mid: { value: ATMOS.forest.skyMid.clone() },
    horizon: { value: ATMOS.forest.skyHorizon.clone() },
    sunCol: { value: new THREE.Color(0xfff8e4) },
    halo: { value: ATMOS.forest.halo.clone() },
    sunDir: { value: sunDir },
  };
  const skyGeo = new THREE.SphereGeometry(1650, 32, 16);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: skyUniforms,
    vertexShader: /* glsl */ `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform vec3 top; uniform vec3 mid; uniform vec3 horizon; uniform vec3 sunCol; uniform vec3 halo; uniform vec3 sunDir;
      varying vec3 vDir;
      float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float vnoise(vec2 p){
        vec2 i = floor(p); vec2 f = fract(p); f = f*f*(3.0-2.0*f);
        return mix(mix(hash(i), hash(i+vec2(1,0)), f.x), mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), f.x), f.y);
      }
      void main(){
        vec3 d = normalize(vDir);
        float h = max(0.0, d.y);
        vec3 c = mix(horizon, mid, smoothstep(0.0, 0.24, h));
        c = mix(c, top, smoothstep(0.2, 0.65, h));
        vec2 cuv = d.xz / (h + 0.14) * 1.4;
        float cl = vnoise(cuv) * 0.65 + vnoise(cuv * 2.3 + 4.1) * 0.35;
        float cloudMask = smoothstep(0.52, 0.78, cl) * smoothstep(0.02, 0.18, h) * (1.0 - smoothstep(0.55, 0.9, h));
        c = mix(c, vec3(0.96, 0.95, 0.93), cloudMask * 0.62);
        float a = max(0.0, dot(d, sunDir));
        c += halo * pow(a, 14.0) * 0.45;
        c += sunCol * pow(a, 160.0) * 0.75;
        c = mix(c, sunCol, smoothstep(0.9975, 0.9994, a));
        c = mix(c, horizon * 0.88, smoothstep(0.0, -0.06, d.y));
        gl_FragColor = vec4(c, 1.0);
        #include <colorspace_fragment>
      }`,
  });
  const skyMesh = new THREE.Mesh(skyGeo, skyMat);
  skyMesh.renderOrder = -10;
  skyMesh.frustumCulled = false;
  horizonGroup.add(skyMesh);
  disposables.push(skyGeo, skyMat);

  const ridge = (radius: number, base: number, amp: number, colour: number, seed: number): void => {
    const seg = 112;
    const pos: number[] = [];
    for (let k = 0; k < seg; k++) {
      const a0 = (k / seg) * Math.PI * 2;
      const a1 = ((k + 1) / seg) * Math.PI * 2;
      // Dolomites jagged crag silhouette
      const h0 = base + amp * (0.35 + 0.65 * Math.abs(noise2(k * 0.42, seed))) + amp * 0.45 * Math.pow(Math.abs(noise2(k * 1.6, seed + 4)), 1.4);
      const h1 = base + amp * (0.35 + 0.65 * Math.abs(noise2((k + 1) * 0.42, seed))) + amp * 0.45 * Math.pow(Math.abs(noise2((k + 1) * 1.6, seed + 4)), 1.4);
      const x0 = Math.cos(a0) * radius;
      const z0 = Math.sin(a0) * radius;
      const x1 = Math.cos(a1) * radius;
      const z1 = Math.sin(a1) * radius;
      pos.push(x0, -240, z0, x1, -240, z1, x1, h1, z1, x0, -240, z0, x1, h1, z1, x0, h0, z0);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    const mat = new THREE.MeshBasicMaterial({ color: colour, side: THREE.DoubleSide, fog: true });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = -9;
    horizonGroup.add(mesh);
    disposables.push(geo, mat);
  };
  // [景] 三层白云岩远山（有坡面、雪顶，越远越淡越蓝），跟着车走
  for (const L of mountainLayers('dolomites')) {
    const g = mountainRingGeometry(L, sunDir, 0, 0);
    const m = new THREE.Mesh(g, mountainMaterial());
    m.frustumCulled = false;
    m.renderOrder = -9;
    horizonGroup.add(m);
    disposables.push(g);
  }
  group.add(horizonGroup);

  const curFog = ATMOS.forest.fog.clone();
  const curHemiSky = ATMOS.forest.hemiSky.clone();
  const curHemiGnd = ATMOS.forest.hemiGnd.clone();
  let curHemiInt = ATMOS.forest.hemiInt;
  let lastChunkPassS = -99999;
  let featSig = stageFeatureSignature(track);
  let featT = performance.now();

  const update = (
    carPos: THREE.Vector3,
    carS: number,
    scene?: THREE.Scene,
    renderer?: THREE.WebGLRenderer,
    hemi?: THREE.HemisphereLight,
  ): void => {
    horizonGroup.position.set(carPos.x, carPos.y * 0.15, carPos.z);
    // [景] 风吹草动、植被远近分级、远山雾色
    tickSceneTime();
    scAut.update(carPos);
    scSnow.update(carPos);
    if (scene && scene.fog && 'color' in scene.fog) hazeUniform.value.copy((scene.fog as THREE.Fog).color);

    // [视] Scroll the boost chevrons; rebuild the features if the track data changed.
    const now = performance.now();
    tickStageFeatures(Math.min(0.1, (now - featT) / 1000));
    featT = now;
    const sig = stageFeatureSignature(track);
    if (sig !== featSig) {
      featSig = sig;
      for (const fc of featChunks) {
        fc.group.remove(fc.feats.group);
        fc.feats.dispose();
        fc.feats = buildStageFeatures(track, { snow: fc.snow, from: fc.from, to: fc.to });
        fc.group.add(fc.feats.group);
      }
    }

    // Visibility culling updated whenever car moves >= 20m along track
    if (Math.abs(carS - lastChunkPassS) > 20 || lastChunkPassS < -1000) {
      lastChunkPassS = carS;
      for (const ch of chunks) {
        const dsArc = Math.abs(track.deltaS(carS, ch.sMid));
        const dx = ch.cx - carPos.x;
        const dz = ch.cz - carPos.z;
        ch.group.visible = dsArc < VIS_ARC || dx * dx + dz * dz < VIS_DIST2;
      }
    }

    // Smoothly blend sky & fog palette toward current road biome
    const b: HighwayBiome = track.biomeAt(carS) ?? 'forest';
    const tgt = ATMOS[b];
    const k = 0.04;
    skyUniforms.top.value.lerp(tgt.skyTop, k);
    skyUniforms.mid.value.lerp(tgt.skyMid, k);
    skyUniforms.horizon.value.lerp(tgt.skyHorizon, k);
    skyUniforms.halo.value.lerp(tgt.halo, k);
    curFog.lerp(tgt.fog, k);
    curHemiSky.lerp(tgt.hemiSky, k);
    curHemiGnd.lerp(tgt.hemiGnd, k);
    curHemiInt += (tgt.hemiInt - curHemiInt) * k;

    if (scene && scene.fog instanceof THREE.Fog) {
      scene.fog.color.copy(curFog);
    }
    if (renderer) renderer.setClearColor(curFog);
    if (hemi) {
      hemi.color.copy(curHemiSky);
      hemi.groundColor.copy(curHemiGnd);
      hemi.intensity = curHemiInt;
    }
  };

  // Seed initial chunk visibility around start line so garage render shows full world at frame 0
  update(new THREE.Vector3(X[0], Y[0], Z[0]), 0);

  const outline: { x: number; z: number }[] = [];
  for (let i = 0; i < N; i += 6) outline.push({ x: X[i], z: Z[i] });

  return {
    group,
    heightAt,
    outline,
    sunDir,
    triangles: Math.round(totalTriangles / Math.max(1, chunks.length) * 6),
    update,
    dispose(): void {
      for (const d of disposables) d.dispose();
      scAut.dispose();
      scSnow.dispose();
      for (const fc of featChunks) fc.feats.dispose();
    },
  };
};
