/**
 * Stylized PBR WRC Rally Car builder from CarSpec.
 * Features #37 white/teal/charcoal/coral rally livery, continuous hood/roof/tail stripes,
 * sloped A/B/C pillars & smoked glass showing 2 helmeted crew + rollcage,
 * quad glowing hood light pods, slatted front grille + coral slashes + cyan lip,
 * tall WRC twin-pillar wing with LED brake bar, twin-bar LED taillights, ///37\\\ plate,
 * right cannon exhaust, red mudflaps, multi-spoke wheels, and long-travel suspension with jump droop.
 */
import * as THREE from 'three';
import { LOOK } from './settings';
import type { BodyStyle, CarSpec } from '../core/cars';
import type { CarState } from '../core/types';
import { INK, Soup, lin } from './toon';
import {
  getGrilleTex,
  getPlateTex,
  getPodLensTex,
  getRallyWheelFaceTex,
  getRoofDecalTex,
  getSideDecalTex,
  getTaillightTex,
} from './RallyMaterials';

interface Style {
  front: number;
  noseH: number;
  hoodH: number;
  beltH: number;
  deckH: number;
  tailH: number;
  cowl: number;
  roofF: number;
  roofR: number;
  deck: number;
  roofW: number;
  noseTaper: number;
  tailTaper: number;
  cPillar: boolean;
  wing: 'none' | 'lip' | 'big';
  scoop: boolean;
  twoTone: boolean;
  rim: number;
}

const ARCH_GAP = 0.135;
const REAR_CUT = 0.18;
const SPACER_F = 0.055;
const SPACER_R = 0.085;
const FLARE = 0.05;
const LEAN_MAX = { roll: 0.055, pitch: 0.038, heave: 0.032 };
const CAMBER_STATIC = 0.028;
const CAMBER_PER_M = 0.48;
const DAMPER = 0xffc23a;

const STYLES: Record<BodyStyle, Style> = {
  // Hero 2-box WRC hatchback matching reference video proportions
  hatch: {
    front: 0.54,
    noseH: 0.44,
    hoodH: 0.59,
    beltH: 0.65,
    deckH: 0.71,
    tailH: 0.72,
    cowl: 0.27,
    roofF: 0.41,
    roofR: 0.77,
    deck: 0.94,
    roofW: 0.8,
    noseTaper: 0.91,
    tailTaper: 0.95,
    cPillar: true,
    wing: 'big',
    scoop: true,
    twoTone: false,
    rim: 0xf2f4f6,
  },
  notch: {
    front: 0.5,
    noseH: 0.48,
    hoodH: 0.6,
    beltH: 0.64,
    deckH: 0.68,
    tailH: 0.66,
    cowl: 0.3,
    roofF: 0.42,
    roofR: 0.7,
    deck: 0.84,
    roofW: 0.8,
    noseTaper: 0.92,
    tailTaper: 0.93,
    cPillar: true,
    wing: 'big',
    scoop: true,
    twoTone: true,
    rim: 0x2b2e33,
  },
  coupe: {
    front: 0.5,
    noseH: 0.44,
    hoodH: 0.59,
    beltH: 0.64,
    deckH: 0.7,
    tailH: 0.68,
    cowl: 0.32,
    roofF: 0.46,
    roofR: 0.67,
    deck: 0.86,
    roofW: 0.77,
    noseTaper: 0.88,
    tailTaper: 0.91,
    cPillar: false,
    wing: 'big',
    scoop: true,
    twoTone: false,
    rim: 0xf2f4f6,
  },
  fastback: {
    front: 0.52,
    noseH: 0.4,
    hoodH: 0.58,
    beltH: 0.63,
    deckH: 0.74,
    tailH: 0.68,
    cowl: 0.33,
    roofF: 0.47,
    roofR: 0.63,
    deck: 0.92,
    roofW: 0.75,
    noseTaper: 0.84,
    tailTaper: 0.89,
    cPillar: false,
    wing: 'big',
    scoop: true,
    twoTone: false,
    rim: 0x2b2e33,
  },
  sedan: {
    front: 0.5,
    noseH: 0.48,
    hoodH: 0.6,
    beltH: 0.64,
    deckH: 0.68,
    tailH: 0.67,
    cowl: 0.29,
    roofF: 0.4,
    roofR: 0.7,
    deck: 0.83,
    roofW: 0.8,
    noseTaper: 0.92,
    tailTaper: 0.94,
    cPillar: true,
    wing: 'big',
    scoop: true,
    twoTone: false,
    rim: 0xf2f4f6,
  },
  wedge: {
    front: 0.47,
    noseH: 0.39,
    hoodH: 0.57,
    beltH: 0.63,
    deckH: 0.72,
    tailH: 0.7,
    cowl: 0.26,
    roofF: 0.38,
    roofR: 0.57,
    deck: 0.76,
    roofW: 0.75,
    noseTaper: 0.84,
    tailTaper: 0.92,
    cPillar: true,
    wing: 'big',
    scoop: true,
    twoTone: false,
    rim: 0xf2f4f6,
  },
};

const CAR_NUMBERS: Record<string, string> = {
  jifeng: '37',
  shanque: '11',
  zhiyuan: '04',
  fengniao: '22',
  xuexian: '07',
  chisun: '88',
};

const TYRE_COLOR = 0x22252b;
const DARK_COLOR = 0x171a20;

export interface CarView {
  root: THREE.Group;
  exhaust: THREE.Vector3;
  tail: THREE.Vector3;
  halfLength: number;
  update(car: CarState, dt: number, lead?: number): void;
  setLights(on: boolean): void;
  setInteriorView?(inside: boolean): void;
  dispose(): void;
}

type RGB = [number, number, number];
const V = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z);

function toCssHex(col: number): string {
  return `#${col.toString(16).padStart(6, '0')}`;
}

/** Add an oriented rectangular strut between endpoints `a` and `b` directly into a Soup. */
function addBeam(soup: Soup, a: THREE.Vector3, b: THREE.Vector3, hw: number, hh: number, col: RGB): void {
  const dir = V(b.x - a.x, b.y - a.y, b.z - a.z);
  const len = dir.length();
  if (len < 1e-5) return;
  dir.multiplyScalar(1 / len);
  const up = Math.abs(dir.y) > 0.92 ? V(0, 0, 1) : V(0, 1, 0);
  const right = new THREE.Vector3().crossVectors(up, dir).normalize().multiplyScalar(hw);
  const ortho = new THREE.Vector3().crossVectors(dir, right).normalize().multiplyScalar(hh);

  const c = (p: THREE.Vector3, sx: number, sy: number): THREE.Vector3 =>
    V(p.x + right.x * sx + ortho.x * sy, p.y + right.y * sx + ortho.y * sy, p.z + right.z * sx + ortho.z * sy);

  const a0 = c(a, -1, -1);
  const a1 = c(a, 1, -1);
  const a2 = c(a, 1, 1);
  const a3 = c(a, -1, 1);
  const b0 = c(b, -1, -1);
  const b1 = c(b, 1, -1);
  const b2 = c(b, 1, 1);
  const b3 = c(b, -1, 1);

  soup.quad(a0, a1, b1, b0, col);
  soup.quad(a1, a2, b2, b1, col);
  soup.quad(a2, a3, b3, b2, col);
  soup.quad(a3, a0, b0, b3, col);
  soup.quad(a3, a2, a1, a0, col);
  soup.quad(b0, b1, b2, b3, col);
}

/**
 * Create a UV-mapped quad BufferGeometry from 4 corner points (p00=BL, p10=BR, p11=TR, p01=TL).
 */
function makeQuadGeo(
  p00: THREE.Vector3,
  p10: THREE.Vector3,
  p11: THREE.Vector3,
  p01: THREE.Vector3,
  flipU = false,
): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array([
    p00.x, p00.y, p00.z,
    p10.x, p10.y, p10.z,
    p11.x, p11.y, p11.z,
    p00.x, p00.y, p00.z,
    p11.x, p11.y, p11.z,
    p01.x, p01.y, p01.z,
  ]);
  const u0 = flipU ? 1 : 0;
  const u1 = flipU ? 0 : 1;
  const uv = new Float32Array([
    u0, 0,
    u1, 0,
    u1, 1,
    u0, 0,
    u1, 1,
    u0, 1,
  ]);
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.computeVertexNormals();
  return geo;
}

function makeQuarterStickerTex(num: string): THREE.CanvasTexture {
  const cv = document.createElement('canvas');
  cv.width = 128;
  cv.height = 128;
  const g = cv.getContext('2d') as CanvasRenderingContext2D;
  g.clearRect(0, 0, 128, 128);
  g.fillStyle = '#f8ba24';
  g.font = 'italic 900 78px "DIN Condensed", "Arial Narrow", Impact, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineWidth = 6;
  g.strokeStyle = 'rgba(18,22,28,0.9)';
  g.strokeText(num, 64, 66);
  g.fillText(num, 64, 66);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function buildRallyWheelPair(radius: number, width: number, rimColor: number): {
  tireGeo: THREE.BufferGeometry;
  rimGeoLeft: THREE.BufferGeometry;
  rimGeoRight: THREE.BufferGeometry;
  tireMat: THREE.MeshStandardMaterial;
  rimMat: THREE.MeshStandardMaterial;
  dispose: () => void;
} {
  const s = new Soup();
  const seg = 22;
  const cTyre = lin(TYRE_COLOR);
  const cBead = lin(0x13151a);
  const rr = radius * 0.67;
  const hw = width / 2;

  for (let k = 0; k < seg; k++) {
    const a0 = (k / seg) * Math.PI * 2;
    const a1 = ((k + 1) / seg) * Math.PI * 2;
    const y0 = Math.cos(a0);
    const z0 = Math.sin(a0);
    const y1 = Math.cos(a1);
    const z1 = Math.sin(a1);
    s.quad(
      V(-hw * 0.94, y0 * radius, z0 * radius),
      V(-hw * 0.94, y1 * radius, z1 * radius),
      V(hw * 0.94, y1 * radius, z1 * radius),
      V(hw * 0.94, y0 * radius, z0 * radius),
      cTyre,
    );
    for (const side of [1, -1]) {
      const xo = side * hw * 0.94;
      const xw = side * hw;
      const xi = side * hw * 0.72;
      const a = V(xo, y0 * radius, z0 * radius);
      const b = V(xo, y1 * radius, z1 * radius);
      const s0 = V(xw, y0 * radius * 0.91, z0 * radius * 0.91);
      const s1 = V(xw, y1 * radius * 0.91, z1 * radius * 0.91);
      const c = V(xi, y1 * rr, z1 * rr);
      const d = V(xi, y0 * rr, z0 * rr);
      if (side > 0) {
        s.quad(a, b, s1, s0, cTyre);
        s.quad(s0, s1, c, d, cBead);
      } else {
        s.quad(a, s0, s1, b, cTyre);
        s.quad(s0, d, c, s1, cBead);
      }
    }
  }
  const tireGeo = s.build();

  const buildRimDisc = (side: 1 | -1): THREE.BufferGeometry => {
    const g = new THREE.CircleGeometry(rr * 1.02, 24);
    if (side > 0) g.rotateY(Math.PI / 2);
    else g.rotateY(-Math.PI / 2);
    g.translate(side * hw * 0.74, 0, 0);
    return g;
  };
  const rimGeoLeft = buildRimDisc(1);
  const rimGeoRight = buildRimDisc(-1);

  const tireMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.86,
    metalness: 0.04,
  });
  const rimTex = getRallyWheelFaceTex(toCssHex(rimColor));
  const rimMat = new THREE.MeshStandardMaterial({
    map: rimTex,
    roughness: 0.36,
    metalness: 0.28,
  });

  return {
    tireGeo,
    rimGeoLeft,
    rimGeoRight,
    tireMat,
    rimMat,
    dispose: () => {
      tireGeo.dispose();
      rimGeoLeft.dispose();
      rimGeoRight.dispose();
      tireMat.dispose();
      rimMat.dispose();
    },
  };
}

export const buildCarMesh = (spec: CarSpec, primary: number, secondary: number, accent: number): CarView => {
  const st = STYLES[spec.body];
  const isHero = spec.id === 'jifeng';
  const carNum = CAR_NUMBERS[spec.id] ?? '37';

  const baseBodyCol = isHero ? 0xf2f4f6 : primary;
  const tealCol = isHero ? 0x18a6a4 : accent;
  const coralCol = isHero ? 0xe84630 : secondary;
  const rimCol = isHero ? 0xf2f4f6 : st.rim;
  const tealHex = toCssHex(tealCol);
  const redHex = toCssHex(coralCol);
  const darkHex = toCssHex(DARK_COLOR);

  const L = spec.length;
  const H = spec.height;
  const hwBody = spec.width / 2;
  const WB = spec.wheelbase;
  const R = spec.wheelRadius;
  const ride = spec.rideHeight;
  const over = L - WB;
  const zFront = WB / 2 + over * st.front;
  const lift = Math.max(0, ride - 0.125);
  const archR = R + ARCH_GAP;
  const archTop = R + archR;
  const zOf = (t: number): number => zFront - t * L;
  const tOfZ = (z: number): number => (zFront - z) / L;

  /* ── side profile keys ── */
  interface Key {
    t: number;
    top: number;
    belt: number;
    w: number;
    wTop: number;
  }
  const belt = st.beltH * H;
  const keys: Key[] = [
    { t: 0, top: st.noseH * H * 0.9, belt: st.noseH * H * 0.82, w: hwBody * st.noseTaper, wTop: hwBody * st.noseTaper * 0.92 },
    { t: 0.05, top: st.noseH * H, belt: st.noseH * H * 0.95, w: hwBody * (st.noseTaper * 0.45 + 0.55), wTop: hwBody * (st.noseTaper * 0.45 + 0.55) * 0.92 },
    { t: st.cowl, top: st.hoodH * H, belt, w: hwBody, wTop: hwBody * 0.92 },
    { t: st.roofF, top: H, belt, w: hwBody, wTop: hwBody * st.roofW },
    { t: st.roofR, top: H * 0.985, belt, w: hwBody, wTop: hwBody * st.roofW },
    { t: st.deck, top: st.deckH * H, belt: Math.min(belt, st.deckH * H - 0.02), w: hwBody * (st.tailTaper * 0.35 + 0.65), wTop: hwBody * 0.87 },
    { t: 0.975, top: st.tailH * H, belt: Math.min(belt, st.tailH * H - 0.02), w: hwBody * st.tailTaper, wTop: hwBody * st.tailTaper * 0.91 },
    { t: 1, top: st.tailH * H * 0.92, belt: st.tailH * H * 0.88, w: hwBody * st.tailTaper * 0.97, wTop: hwBody * st.tailTaper * 0.89 },
  ];
  for (const k of keys) {
    k.top += lift;
    k.belt += lift;
  }

  const SEG = ['nose', 'hood', 'screen', 'roof', 'rear', 'deck', 'tail'] as const;
  const evalKey = (t: number): Key & { seg: (typeof SEG)[number] } => {
    let k = 0;
    while (k < keys.length - 2 && t > keys[k + 1].t) k++;
    const a = keys[k];
    const b = keys[k + 1];
    const f = Math.min(1, Math.max(0, (t - a.t) / Math.max(1e-6, b.t - a.t)));
    const m = (x: number, y: number): number => x + (y - x) * f;
    return { t, top: m(a.top, b.top), belt: m(a.belt, b.belt), w: m(a.w, b.w), wTop: m(a.wTop, b.wTop), seg: SEG[k] };
  };

  const zRearCut = -WB / 2 - archR * 0.72;
  const tailBot = Math.min(ride + REAR_CUT, archTop - 0.14);
  const cornerCut = Math.min(archTop - 0.14, 2 * R + 0.01);
  const arch = (z: number): number => {
    let bot = ride;
    for (const az of [WB / 2, -WB / 2]) {
      const dz = Math.abs(z - az);
      if (dz < archR) bot = Math.max(bot, R + Math.sqrt(archR * archR - dz * dz));
    }
    if (z < zRearCut) bot = Math.max(bot, cornerCut);
    return bot;
  };

  const ts = new Set<number>(keys.map((k) => k.t));
  for (const az of [WB / 2, -WB / 2]) {
    for (let m = -1; m <= 1.001; m += 0.2) {
      ts.add(Math.min(0.999, Math.max(0.001, tOfZ(az + m * archR * 0.999))));
    }
  }
  ts.add(Math.min(0.999, tOfZ(zRearCut - 0.02)));
  const stations = [...ts]
    .sort((a, b) => a - b)
    .map((t) => ({ ...evalKey(t), z: zOf(t), bot: arch(zOf(t)) }));

  const bodySoup = new Soup();
  const cabinRoofSoup = new Soup();
  const glassSoup = new Soup();
  const trimSoup = new Soup();
  const drlSoup = new Soup();
  const amberSoup = new Soup();
  const brakeSoup = new Soup();
  const chromeSoup = new Soup();

  const cBody = lin(baseBodyCol);
  const cLower = lin(st.twoTone ? secondary : baseBodyCol);
  const cDark = lin(DARK_COLOR);
  const cTeal = lin(tealCol);
  const cCoral = lin(coralCol);
  const cGlass = lin(0x101c2a);
  const cLamp = lin(0xfff5db);
  const cAmber = lin(0xf59d2a);
  const cBrake = lin(0xff2c1c);
  const cChrome = lin(0xdce3eb);

  const wingTop = (z: number): number => {
    let h = 0;
    for (const az of [WB / 2, -WB / 2]) {
      const dz = Math.abs(z - az) / (archR * 1.55);
      if (dz < 1) h = Math.max(h, archTop + 0.025 - 0.24 * dz * dz);
    }
    return h;
  };

  const section = (sx: (typeof stations)[number], side: 1 | -1): THREE.Vector3[] => {
    const wing = wingTop(sx.z);
    const centreTop = Math.max(sx.top, sx.top + (wing - sx.top) * 0.5);
    if (wing > sx.top) sx = { ...sx, top: wing, belt: Math.max(sx.belt, wing - 0.06) };
    else if (wing > sx.belt + 0.06) sx = { ...sx, belt: wing - 0.05 };
    const mid = Math.max(sx.bot + 0.02, ride + (sx.belt - ride) * 0.42);
    if (sx.bot > sx.belt - 0.04) {
      return [
        V(side * sx.w * 0.97, sx.belt - 0.04, sx.z),
        V(side * sx.w, sx.belt - 0.03, sx.z),
        V(side * sx.w, sx.belt, sx.z),
        V(side * sx.wTop, sx.top, sx.z),
        V(0, centreTop + 0.016, sx.z),
      ];
    }
    return [
      V(side * sx.w * 0.97, sx.bot, sx.z),
      V(side * sx.w, mid, sx.z),
      V(side * sx.w, sx.belt, sx.z),
      V(side * sx.wTop, sx.top, sx.z),
      V(0, centreTop + 0.016, sx.z),
    ];
  };

  for (let i = 0; i < stations.length - 1; i++) {
    const a = stations[i];
    const b = stations[i + 1];
    const tm = (a.t + b.t) / 2;
    const seg = evalKey(tm).seg;
    const cabin = seg === 'screen' || seg === 'roof' || seg === 'rear';
    const sideGlass = cabin && !(seg === 'rear' && st.cPillar);
    const topGlass = seg === 'screen' || seg === 'rear';

    for (const side of [1, -1] as const) {
      const A = section(a, side);
      const B = section(b, side);
      const q = (p0: THREE.Vector3, p1: THREE.Vector3, p2: THREE.Vector3, p3: THREE.Vector3, col: RGB, target: Soup): void => {
        if (side > 0) target.quad(p0, p1, p2, p3, col);
        else target.quad(p0, p3, p2, p1, col);
      };
      q(A[0], B[0], B[1], A[1], cLower, bodySoup);
      q(A[1], B[1], B[2], A[2], cBody, bodySoup);
      if (sideGlass) {
        q(A[2], B[2], B[3], A[3], cGlass, glassSoup);
      } else {
        q(A[2], B[2], B[3], A[3], cBody, cabin ? cabinRoofSoup : bodySoup);
      }
      if (topGlass) {
        q(A[3], B[3], B[4], A[4], cGlass, glassSoup);
      } else {
        q(A[3], B[3], B[4], A[4], cBody, cabin ? cabinRoofSoup : bodySoup);
      }
    }

    // Solid interior floor & dark cabin tub sill
    const fa = a.z < zRearCut ? cornerCut : ride;
    const fb = b.z < zRearCut ? cornerCut : ride;
    trimSoup.quad(
      V(a.w * 0.97, fa, a.z),
      V(-a.w * 0.97, fa, a.z),
      V(-b.w * 0.97, fb, b.z),
      V(b.w * 0.97, fb, b.z),
      cDark,
    );
  }

  // Solid rear parcel shelf & firewall placed inside cabinHiddenGroup so CockpitRig owns interior cleanly in POV mode
  const firewallGeo = new THREE.BoxGeometry(hwBody * 1.76, 0.32, 0.16);
  const shelfGeo = new THREE.BoxGeometry(hwBody * 1.76, 0.1, 0.48);
  const firewallMat = new THREE.MeshStandardMaterial({ color: DARK_COLOR, roughness: 0.85 });
  const firewallMesh = new THREE.Mesh(firewallGeo, firewallMat);
  firewallMesh.position.set(0, evalKey(st.cowl).belt - 0.14, zOf(st.cowl) - 0.04);
  const shelfMesh = new THREE.Mesh(shelfGeo, firewallMat);
  shelfMesh.position.set(0, evalKey(st.roofR).belt - 0.06, zOf(st.deck) + 0.12);

  // Nose and tail caps
  const cap = (sx: (typeof stations)[number], front: boolean): void => {
    const Lp = section(sx, 1);
    const Rp = section(sx, -1);
    const add = (p0: THREE.Vector3, p1: THREE.Vector3, p2: THREE.Vector3, p3: THREE.Vector3, col: RGB, t: Soup): void => {
      if (front) t.quad(p0, p1, p2, p3, col);
      else t.quad(p0, p3, p2, p1, col);
    };
    add(Rp[0], Lp[0], Lp[1], Rp[1], cDark, trimSoup);
    add(Rp[1], Lp[1], Lp[2], Rp[2], cBody, bodySoup);
    add(Rp[2], Lp[2], Lp[3], Rp[3], cBody, bodySoup);
    add(Rp[3], Lp[3], Lp[4], Lp[4], cBody, bodySoup);
  };
  cap(stations[0], true);
  cap(stations[stations.length - 1], false);

  // Sloped oriented A-pillars, B-pillars, roof side-rails, and hatch D-pillar frames
  {
    const cowl = evalKey(st.cowl);
    const rf = evalKey(st.roofF);
    const rr = evalKey(st.roofR);
    const deck = evalKey(st.deck);
    const midRoof = evalKey((st.roofF + st.roofR) * 0.52);
    for (const side of [1, -1]) {
      const a0 = V(side * cowl.w * 0.95, cowl.belt, zOf(st.cowl));
      const a1 = V(side * rf.wTop * 0.99, rf.top, zOf(st.roofF));
      const b0 = V(side * midRoof.w * 0.98, midRoof.belt, zOf(midRoof.t));
      const b1 = V(side * midRoof.wTop * 0.99, midRoof.top, zOf(midRoof.t));
      const r1 = V(side * rr.wTop * 0.99, rr.top, zOf(st.roofR));
      const d0 = V(side * deck.wTop * 0.98, deck.top, zOf(st.deck));
      // A-pillar (white outer trim + dark seal)
      addBeam(cabinRoofSoup, a0, a1, 0.026, 0.024, cBody);
      // Roof side-rail along top of side glass
      addBeam(cabinRoofSoup, a1, r1, 0.026, 0.024, cBody);
      // B-pillar
      addBeam(cabinRoofSoup, b0, b1, 0.024, 0.022, cDark);
      // Hatch rear glass side frame (r1 -> d0)
      addBeam(cabinRoofSoup, r1, d0, 0.028, 0.026, cBody);
      // Cowl top dark wiper scuttle bar
      addBeam(cabinRoofSoup, V(-cowl.w * 0.92, cowl.top + 0.008, zOf(st.cowl)), V(cowl.w * 0.92, cowl.top + 0.008, zOf(st.cowl)), 0.022, 0.015, cDark);
    }
  }

  /* ── Front Fascia ── */
  const nose = stations[0];
  const tailS = stations[stations.length - 1];
  const zNose = nose.z + 0.016;
  const zTail = tailS.z - 0.016;

  const grilleY0 = ride + 0.055;
  const grilleY1 = nose.belt - 0.01;
  const grilleW = nose.w * 0.47;

  trimSoup.quad(
    V(-grilleW * 1.08, grilleY0, zNose),
    V(grilleW * 1.08, grilleY0, zNose),
    V(grilleW * 0.93, grilleY1, zNose),
    V(-grilleW * 0.93, grilleY1, zNose),
    cDark,
  );
  // Coral diagonal slash accents flanking grille (/ \)
  for (const side of [1, -1]) {
    const x0 = side * (grilleW * 1.07);
    const x1 = side * (grilleW * 0.93);
    const t = side * 0.032;
    const p0 = V(x0, grilleY0 + 0.01, zNose + 0.007);
    const p1 = V(x0 + t, grilleY0 + 0.01, zNose + 0.007);
    const p2 = V(x1 + t, grilleY1 + 0.005, zNose + 0.007);
    const p3 = V(x1, grilleY1 + 0.005, zNose + 0.007);
    if (side > 0) bodySoup.quad(p0, p1, p2, p3, cCoral);
    else bodySoup.quad(p0, p3, p2, p1, cCoral);

    const vx0 = side * grilleW * 1.16;
    const vx1 = side * nose.w * 0.92;
    const lo = Math.min(vx0, vx1);
    const hi = Math.max(vx0, vx1);
    trimSoup.quad(
      V(lo, grilleY0 + 0.015, zNose + 0.003),
      V(hi, grilleY0 + 0.015, zNose + 0.003),
      V(hi, grilleY1 - 0.008, zNose + 0.003),
      V(lo, grilleY1 - 0.008, zNose + 0.003),
      cDark,
    );
    for (let sIdx = 0; sIdx < 3; sIdx++) {
      const sy = grilleY0 + 0.042 + sIdx * 0.044;
      trimSoup.box(V((lo + hi) * 0.5, sy, zNose + 0.012), (hi - lo) * 0.45, 0.009, 0.01, 0, lin(0x2d333d));
    }
  }

  // Cyan lower front splitter lip + dark under-tray + front red tow ring
  bodySoup.box(V(0, ride + 0.024, zNose - 0.004), nose.w * 0.97, 0.017, 0.046, 0, cTeal);
  trimSoup.box(V(0, ride + 0.006, zNose - 0.014), nose.w * 0.99, 0.012, 0.06, 0, cDark);

  const frontTowGroup = new THREE.Group();
  const towMat = new THREE.MeshStandardMaterial({ color: coralCol, roughness: 0.4, metalness: 0.25 });
  const frontTowGeo = new THREE.TorusGeometry(0.036, 0.011, 8, 16);
  const frontTowMesh = new THREE.Mesh(frontTowGeo, towMat);
  frontTowMesh.position.set(-grilleW * 0.72, grilleY0 + 0.042, zNose + 0.02);
  frontTowGroup.add(frontTowMesh);

  // Sharp rally headlights (white C-hook DRL + outer amber corner turn indicator)
  for (const side of [1, -1]) {
    const xInner = side * nose.w * 0.44;
    const xOuter = side * nose.w * 0.89;
    const lo = Math.min(xInner, xOuter);
    const hi = Math.max(xInner, xOuter);
    const y0 = nose.belt + 0.006;
    const y1 = nose.top - 0.014;
    trimSoup.quad(
      V(lo, y0 - 0.01, zNose + 0.002),
      V(hi, y0 - 0.01, zNose + 0.002),
      V(hi, y1 + 0.01, zNose + 0.002),
      V(lo, y1 + 0.01, zNose + 0.002),
      cDark,
    );
    // Horizontal DRL blade + inner vertical tick forming '<' shape
    drlSoup.quad(
      V(lo + (side < 0 ? 0.06 : 0.01), y0 + 0.014, zNose + 0.009),
      V(hi - (side > 0 ? 0.06 : 0.01), y0 + 0.014, zNose + 0.009),
      V(hi - (side > 0 ? 0.06 : 0.01), y0 + 0.042, zNose + 0.009),
      V(lo + (side < 0 ? 0.06 : 0.01), y0 + 0.042, zNose + 0.009),
      cLamp,
    );
    const tickX = side * nose.w * 0.53;
    drlSoup.quad(
      V(tickX - 0.02, y0 + 0.014, zNose + 0.009),
      V(tickX + 0.02, y0 + 0.014, zNose + 0.009),
      V(tickX + 0.03 * side, y1 - 0.005, zNose + 0.009),
      V(tickX - 0.01 * side, y1 - 0.005, zNose + 0.009),
      cLamp,
    );
    // Outer amber triangle
    const ax0 = side > 0 ? hi - 0.06 : lo;
    const ax1 = side > 0 ? hi + 0.02 : lo + 0.08;
    amberSoup.quad(
      V(ax0, y0 + 0.018, zNose + 0.01),
      V(ax1, y0 + 0.018, zNose + 0.01),
      V(ax1, y1, zNose + 0.01),
      V(ax0, y1, zNose + 0.01),
      cAmber,
    );
  }

  // Hood longitudinal rally stripes flush above curved hood crown (normal pointing +Y upward!)
  {
    const s0 = evalKey(0.055);
    const s1 = evalKey(st.cowl * 0.96);
    const z0 = zOf(0.055);
    const z1 = zOf(st.cowl * 0.96);
    const topY = (sx: Key & { seg: string }, z: number): number => {
      const wing = wingTop(z);
      return Math.max(sx.top, sx.top + (wing - sx.top) * 0.52) + 0.024;
    };
    const y0 = topY(s0, z0);
    const y1 = topY(s1, z1);
    for (const side of [1, -1]) {
      const strip = (off: number, w: number, col: RGB): void => {
        const p0 = V(side * off, y0, z0);
        const p1 = V(side * (off + w), y0, z0);
        const p2 = V(side * (off * 1.12 + w), y1, z1);
        const p3 = V(side * (off * 1.12), y1, z1);
        if (side > 0) bodySoup.quad(p0, p1, p2, p3, col);
        else bodySoup.quad(p3, p2, p1, p0, col);
      };
      strip(0.16, 0.08, cTeal);
      strip(0.125, 0.028, cDark);
      strip(0.25, 0.024, cCoral);
    }
  }

  // Quad Circular Hood Rally Light Pods (larger & nestled on front hood lip like frame_00)
  const podGroup = new THREE.Group();
  const podBezelMat = new THREE.MeshStandardMaterial({ color: DARK_COLOR, roughness: 0.42, metalness: 0.35 });
  const podLensMat = new THREE.MeshStandardMaterial({
    map: getPodLensTex(),
    emissiveMap: getPodLensTex(),
    emissive: new THREE.Color(0xfff0c8),
    emissiveIntensity: 1.55,
    roughness: 0.14,
    metalness: 0.1,
  });
  const podBarZ = zOf(0.042);
  const podHoodY = evalKey(0.045).top + 0.042;
  const podR = 0.106;
  const podXS = [-0.33, -0.11, 0.11, 0.33];
  const podBodyGeo = new THREE.CylinderGeometry(podR, podR * 0.85, 0.14, 20);
  podBodyGeo.rotateX(Math.PI / 2);
  const podLensGeo = new THREE.CircleGeometry(podR * 0.87, 20);
  for (const px of podXS) {
    const pod = new THREE.Mesh(podBodyGeo, podBezelMat);
    pod.position.set(px, podHoodY + podR * 0.42, podBarZ);
    pod.castShadow = true;
    const lens = new THREE.Mesh(podLensGeo, podLensMat);
    lens.position.set(px, podHoodY + podR * 0.42, podBarZ + 0.072);
    podGroup.add(pod, lens);
  }
  trimSoup.box(V(0, podHoodY + 0.018, podBarZ - 0.03), 0.42, 0.035, 0.08, 0, cDark);

  // Side red rally mirrors on black stalks
  {
    const c = evalKey(st.cowl + 0.035);
    const mz = zOf(st.cowl + 0.035);
    for (const side of [1, -1]) {
      trimSoup.box(V(side * (c.w + 0.032), c.belt + 0.032, mz), 0.036, 0.014, 0.024, 0, cDark);
      bodySoup.box(V(side * (c.w + 0.088), c.belt + 0.062, mz - 0.01), 0.068, 0.04, 0.05, 0, cCoral);
    }
  }

  // Roof scoop & WRC Twin-Pillar Rear Wing + Rear Wiper (hidden inside cabin view)
  if (st.scoop) {
    const scT = st.roofF + (st.roofR - st.roofF) * 0.3;
    const scZ = zOf(scT);
    const scY = evalKey(scT).top + 0.022;
    cabinRoofSoup.box(V(0, scY + 0.038, scZ), 0.16, 0.038, 0.18, 0, cBody);
    trimSoup.quad(
      V(-0.13, scY + 0.01, scZ + 0.182),
      V(0.13, scY + 0.01, scZ + 0.182),
      V(0.13, scY + 0.068, scZ + 0.182),
      V(-0.13, scY + 0.068, scZ + 0.182),
      cDark,
    );
  }

  // Tall WRC twin-pillar rear wing
  const wingZ = zOf(0.92);
  const rrK = evalKey(st.roofR);
  const deckK = evalKey(st.deck);
  if (st.wing === 'big') {
    const wy = rrK.top + 0.065;
    const hwWing = tailS.w * 0.98;
    cabinRoofSoup.box(V(0, wy, wingZ), hwWing, 0.022, 0.125, 0, cDark);
    for (const side of [1, -1]) {
      const mountPos = V(side * rrK.wTop * 0.62, deckK.top + 0.05, zOf(st.deck - 0.04));
      const topPos = V(side * hwWing * 0.55, wy - 0.01, wingZ + 0.02);
      addBeam(cabinRoofSoup, mountPos, topPos, 0.022, 0.048, cDark);
      // Angled endplates with subtle coral corner accent
      cabinRoofSoup.box(V(side * (hwWing + 0.012), wy + 0.018, wingZ - 0.01), 0.016, 0.075, 0.145, 0, cDark);
      cabinRoofSoup.box(V(side * (hwWing + 0.015), wy + 0.062, wingZ + 0.05), 0.018, 0.025, 0.042, 0, cCoral);
    }
    // Glowing red center brake LED strip on wing trailing edge
    brakeSoup.box(V(0, wy + 0.004, wingZ - 0.128), hwWing * 0.34, 0.012, 0.01, 0, cBrake);
  } else if (st.wing === 'lip') {
    cabinRoofSoup.box(V(0, deckK.top + 0.03, wingZ), tailS.w * 0.92, 0.028, 0.065, 0, cDark);
  }

  // Rear wiper resting cleanly along bottom of rear glass
  {
    const rz = zOf(st.deck - 0.015);
    const ry = deckK.top + 0.028;
    cabinRoofSoup.box(V(0.08, ry, rz - 0.016), 0.22, 0.011, 0.011, 0, cDark);
  }

  /* ── Rear Fascia: Taillights, Garnish, Twin Vertical Stripes, ///37\\\ Plate, Diffuser, Exhaust ── */
  const ty1 = tailS.belt - 0.015;
  const ty0 = ty1 - 0.11;
  const plateY1 = ty0 - 0.022;
  const plateY0 = Math.max(tailBot + 0.14, plateY1 - 0.145);

  // Dark central tailgate garnish + chrome chevron badge
  trimSoup.quad(
    V(tailS.w * 0.34, ty0, zTail),
    V(-tailS.w * 0.34, ty0, zTail),
    V(-tailS.w * 0.34, ty1, zTail),
    V(tailS.w * 0.34, ty1, zTail),
    cDark,
  );
  chromeSoup.box(V(0, (ty0 + ty1) * 0.5, zTail - 0.008), 0.055, 0.016, 0.006, 0, cChrome);

  // Hatch upper vertical stripes (above taillights, beside rear window corner) + lower stripes flanking ///37\\\ plate
  for (const side of [1, -1]) {
    // Upper trunk edge stripe
    const vs = (off: number, w: number, yLo: number, yHi: number, col: RGB): void => {
      const p0 = V(side * off, yLo, zTail - 0.004);
      const p1 = V(side * (off + w), yLo, zTail - 0.004);
      const p2 = V(side * (off + w), yHi, zTail - 0.004);
      const p3 = V(side * off, yHi, zTail - 0.004);
      if (side > 0) bodySoup.quad(p1, p0, p3, p2, col);
      else bodySoup.quad(p0, p1, p2, p3, col);
    };
    vs(0.31, 0.11, tailBot + 0.12, ty0 - 0.005, cTeal);
    vs(0.26, 0.04, tailBot + 0.12, ty0 - 0.005, cDark);
    vs(0.435, 0.028, tailBot + 0.12, ty0 - 0.005, cCoral);

    // Upper hatch vertical continuation above garnish
    vs(0.31, 0.11, ty1 + 0.005, tailS.top - 0.02, cTeal);
    vs(0.26, 0.04, ty1 + 0.005, tailS.top - 0.02, cDark);
    vs(0.435, 0.028, ty1 + 0.005, tailS.top - 0.02, cCoral);

    // Outer corner vertical brake vents
    trimSoup.quad(
      V(side * tailS.w * 0.72, plateY0, zTail - 0.005),
      V(side * tailS.w * 0.85, plateY0, zTail - 0.005),
      V(side * tailS.w * 0.85, plateY1, zTail - 0.005),
      V(side * tailS.w * 0.72, plateY1, zTail - 0.005),
      cDark,
    );
  }

  // Center rear bumper & cyan lower diffuser + left red tow ring + large right cannon exhaust
  const zb0 = zRearCut + 0.02;
  const zb1 = tailS.z + 0.02;
  const hx = Math.min(0.58, tailS.w * 0.74);
  bodySoup.box(V(0, (tailBot + cornerCut) / 2, (zb0 + zb1) / 2), hx, Math.max(0.04, (cornerCut - tailBot) / 2), (zb0 - zb1) / 2, 0, cBody);
  trimSoup.box(V(0, tailBot + 0.048, zb1 - 0.012), hx * 1.03, 0.052, 0.042, 0, cDark);
  bodySoup.box(V(0, tailBot + 0.008, zb1 - 0.02), hx * 1.05, 0.014, 0.048, 0, cTeal);

  // Rear left red tow ring (+x side)
  const rearTowMesh = new THREE.Mesh(frontTowGeo, towMat);
  rearTowMesh.position.set(hx * 0.68, tailBot + 0.052, zb1 - 0.052);
  frontTowGroup.add(rearTowMesh);

  // Large right-side cannon exhaust (-x side)
  const exhaust = V(-hx * 0.5, tailBot + 0.024, tailS.z - 0.058);
  const exhaustOuterGeo = new THREE.CylinderGeometry(0.058, 0.054, 0.14, 16);
  exhaustOuterGeo.rotateX(Math.PI / 2);
  const exhaustOuterMat = new THREE.MeshStandardMaterial({ color: 0xcfd7e0, roughness: 0.25, metalness: 0.85 });
  const exhaustOuterMesh = new THREE.Mesh(exhaustOuterGeo, exhaustOuterMat);
  exhaustOuterMesh.position.set(exhaust.x, exhaust.y, exhaust.z + 0.045);
  const exhaustInnerGeo = new THREE.CylinderGeometry(0.044, 0.044, 0.145, 14);
  exhaustInnerGeo.rotateX(Math.PI / 2);
  const exhaustInnerMat = new THREE.MeshStandardMaterial({ color: 0x0b0c0f, roughness: 0.9 });
  const exhaustInnerMesh = new THREE.Mesh(exhaustInnerGeo, exhaustInnerMat);
  exhaustInnerMesh.position.copy(exhaustOuterMesh.position);
  frontTowGroup.add(exhaustOuterMesh, exhaustInnerMesh);

  /* ── Flared Rally Arches, Wheel Wells & Red Rally Mudflaps ── */
  const halfF = spec.frontTrackHalf + SPACER_F;
  const halfR = spec.rearTrackHalf + SPACER_R;
  for (const [az, half, tw] of [
    [WB / 2, halfF, spec.frontTyreWidth],
    [-WB / 2, halfR, spec.rearTyreWidth],
  ] as const) {
    const out = az > 0 ? Math.max(hwBody + 0.01, half + tw / 2 + 0.014) + FLARE * 0.16 : Math.max(hwBody + 0.018, half + tw / 2 - 0.032);
    for (const side of [1, -1] as const) {
      const wellX = Math.max(0.2, half - tw / 2 - 0.11);
      const seg = 11;
      const inner = hwBody * 0.97;
      const ring = (a: number, r: number, x: number): THREE.Vector3 => V(side * x, R + Math.sin(a) * r, az + Math.cos(a) * r);
      for (let k = 0; k < seg; k++) {
        const a0 = 0.08 + (k / seg) * (Math.PI - 0.16);
        const a1 = 0.08 + ((k + 1) / seg) * (Math.PI - 0.16);
        const r0 = archR;
        const r1 = archR + 0.045;
        const q = (p0: THREE.Vector3, p1: THREE.Vector3, p2: THREE.Vector3, p3: THREE.Vector3, col: RGB, t: Soup): void => {
          if (side > 0) t.quad(p0, p1, p2, p3, col);
          else t.quad(p0, p3, p2, p1, col);
        };
        q(ring(a0, r0, out), ring(a1, r0, out), ring(a1, r1, out - 0.02), ring(a0, r1, out - 0.02), cBody, bodySoup);
        q(ring(a0, r1, out - 0.02), ring(a1, r1, out - 0.02), ring(a1, r1, inner), ring(a0, r1, inner), cBody, bodySoup);
        q(ring(a1, r0, out), ring(a0, r0, out), ring(a0, r0, wellX), ring(a1, r0, wellX), cDark, trimSoup);
      }
      for (let k = 0; k < 12; k++) {
        const a0 = (k / 12) * Math.PI;
        const a1 = ((k + 1) / 12) * Math.PI;
        const p0 = ring(a0, archR, wellX);
        const p1 = ring(a1, archR, wellX);
        const b0 = V(p0.x, ride, p0.z);
        const b1 = V(p1.x, ride, p1.z);
        trimSoup.quad(b0, b1, p1, p0, cDark);
        trimSoup.quad(b1, b0, p0, p1, cDark);
      }
      const front = az > 0;
      const fz = az - archR - 0.025;
      const fy0 = front ? 0.065 : tailBot - 0.055;
      const fy1 = front ? Math.min(archTop - 0.1, R + 0.24) : cornerCut + 0.015;
      const fx0 = side * (half - tw / 2 - 0.025);
      const fx1 = side * (half + tw * (front ? 0.56 : 0.42));
      bodySoup.quad(V(fx1, fy0, fz), V(fx0, fy0, fz), V(fx0, fy1, fz), V(fx1, fy1, fz), cCoral);
      bodySoup.quad(V(fx0, fy0, fz), V(fx1, fy0, fz), V(fx1, fy1, fz), V(fx0, fy1, fz), cCoral);
    }
  }

  // Front underbody skidplate & strakes
  trimSoup.box(V(0, ride - 0.014, zFront - 0.56), hwBody * 0.74, 0.016, 0.52, 0, lin(0x2a2f38));
  for (const rx of [-0.32, -0.16, 0, 0.16, 0.32]) {
    trimSoup.box(V(rx, ride - 0.026, zFront - 0.52), 0.014, 0.01, 0.44, 0, cDark);
  }

  /* ── Crew Helmets & Interior Rollcage ── */
  const crewGroup = new THREE.Group();
  const helmetGeo = new THREE.SphereGeometry(0.115, 14, 12);
  const visorGeo = new THREE.CylinderGeometry(0.118, 0.118, 0.05, 14, 1, false, -0.85, 1.7);
  const seatGeo = new THREE.BoxGeometry(0.28, 0.38, 0.12);
  const helmetMat = new THREE.MeshStandardMaterial({ color: 0xf4f6f8, roughness: 0.25, metalness: 0.1 });
  const visorMat = new THREE.MeshStandardMaterial({ color: 0x161c26, roughness: 0.18, metalness: 0.5 });
  const helmetStripeMat = new THREE.MeshStandardMaterial({ color: coralCol, roughness: 0.35 });
  const seatMat = new THREE.MeshStandardMaterial({ color: 0x181b21, roughness: 0.85 });
  const cabinY = evalKey(st.roofF).belt + 0.06;
  const crewZ = zOf((st.roofF + st.roofR) * 0.42);
  for (const cx of [hwBody * 0.33, -hwBody * 0.33]) {
    const seat = new THREE.Mesh(seatGeo, seatMat);
    seat.position.set(cx, cabinY - 0.06, crewZ - 0.08);
    const helmet = new THREE.Mesh(helmetGeo, helmetMat);
    helmet.position.set(cx, cabinY + 0.13, crewZ + 0.02);
    const visor = new THREE.Mesh(visorGeo, visorMat);
    visor.position.set(cx, cabinY + 0.125, crewZ + 0.025);
    const stripe = new THREE.Mesh(
      new THREE.CylinderGeometry(0.117, 0.117, 0.02, 14, 1, false, -0.95, 1.9),
      helmetStripeMat,
    );
    stripe.position.set(cx, cabinY + 0.168, crewZ + 0.022);
    crewGroup.add(seat, helmet, visor, stripe);
  }
  const cageMat = new THREE.MeshStandardMaterial({ color: 0x20252d, roughness: 0.45, metalness: 0.4 });
  const cageGeo = new THREE.CylinderGeometry(0.022, 0.022, hwBody * 1.4, 8);
  cageGeo.rotateZ(Math.PI / 2);
  const cageTop = new THREE.Mesh(cageGeo, cageMat);
  cageTop.position.set(0, evalKey(st.roofF).top - 0.06, crewZ - 0.12);
  crewGroup.add(cageTop, firewallMesh, shelfMesh);

  /* ── UV-Mapped Decal Panels ── */
  const decalGeos: THREE.BufferGeometry[] = [];
  const decalMats: THREE.Material[] = [];

  const addDecalPanel = (
    p00: THREE.Vector3,
    p10: THREE.Vector3,
    p11: THREE.Vector3,
    p01: THREE.Vector3,
    mat: THREE.Material,
    parent: THREE.Object3D,
    flipU = false,
  ): THREE.Mesh => {
    const g = makeQuadGeo(p00, p10, p11, p01, flipU);
    const m = new THREE.Mesh(g, mat);
    m.castShadow = false;
    m.receiveShadow = true;
    parent.add(m);
    decalGeos.push(g);
    return m;
  };

  const root = new THREE.Group();
  const body = new THREE.Group();
  const cabinHiddenGroup = new THREE.Group();

  // 1. Roof #37 decal quad (normal pointing +Y upward, '37' upright from rear chase view!)
  {
    const rf = evalKey(st.roofF);
    const rr = evalKey(st.roofR);
    const zF = zOf(st.roofF + 0.02);
    const zR = zOf(st.roofR - 0.02);
    const wRoof = Math.min(rf.wTop, rr.wTop) * 0.92;
    const roofTex = getRoofDecalTex(carNum, tealHex, redHex, darkHex);
    const roofMat = new THREE.MeshStandardMaterial({
      map: roofTex,
      roughness: 0.3,
      metalness: 0.12,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    decalMats.push(roofMat);
    addDecalPanel(
      V(wRoof, rr.top + 0.026, zR),
      V(-wRoof, rr.top + 0.026, zR),
      V(-wRoof, rf.top + 0.026, zF),
      V(wRoof, rf.top + 0.026, zF),
      roofMat,
      cabinHiddenGroup,
      false,
    );
  }

  // 2. Left & Right Door/Quarter Rally #37 Livery Panels (both flanks forward-leaning stripes & un-mirrored '37')
  {
    const sideTexL = getSideDecalTex(carNum, tealHex, redHex, darkHex, false);
    const sideTexR = getSideDecalTex(carNum, tealHex, redHex, darkHex, true);
    const sideMatL = new THREE.MeshStandardMaterial({
      map: sideTexL,
      roughness: 0.3,
      metalness: 0.14,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    const sideMatR = new THREE.MeshStandardMaterial({
      map: sideTexR,
      roughness: 0.3,
      metalness: 0.14,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    decalMats.push(sideMatL, sideMatR);
    const zDoorF = WB / 2 - R * 0.85;
    const zDoorR = -WB / 2 + R * 0.55;
    const yBot = ride + 0.035;
    const yTop = belt + lift - 0.015;
    for (const side of [1, -1]) {
      const x = side * (hwBody + 0.008);
      if (side > 0) {
        addDecalPanel(
          V(x, yBot, zDoorF),
          V(x, yBot, zDoorR),
          V(x, yTop, zDoorR),
          V(x, yTop, zDoorF),
          sideMatL,
          body,
          false,
        );
      } else {
        addDecalPanel(
          V(x, yBot, zDoorR),
          V(x, yBot, zDoorF),
          V(x, yTop, zDoorF),
          V(x, yTop, zDoorR),
          sideMatR,
          body,
          false,
        );
      }
    }
  }

  // 3. Yellow '37' rear side quarter-window stickers (FrontSide only so opposite side doesn't show backward)
  {
    const qTex = makeQuarterStickerTex(carNum);
    const qMat = new THREE.MeshBasicMaterial({ map: qTex, transparent: true, side: THREE.FrontSide, depthWrite: false });
    decalMats.push(qMat);
    const qF = evalKey(st.roofR - 0.12);
    const qR = evalKey(st.roofR - 0.01);
    const zQF = zOf(qF.t);
    const zQR = zOf(qR.t);
    for (const side of [1, -1]) {
      const x0 = side * (qF.w * 0.92);
      const x1 = side * (qR.wTop * 0.99);
      const yLo = qR.belt + 0.04;
      const yHi = qF.top - 0.05;
      if (side > 0) {
        addDecalPanel(
          V(x0, yLo, zQF),
          V(x1, yLo, zQR),
          V(x1, yHi, zQR),
          V(x0, yHi, zQF),
          qMat,
          cabinHiddenGroup,
          false,
        );
      } else {
        addDecalPanel(
          V(x1, yLo, zQR),
          V(x0, yLo, zQF),
          V(x0, yHi, zQF),
          V(x1, yHi, zQR),
          qMat,
          cabinHiddenGroup,
          false,
        );
      }
    }
  }

  // 4. Front Slatted Grille textured face
  {
    const grilleMat = new THREE.MeshStandardMaterial({
      map: getGrilleTex(),
      roughness: 0.72,
      metalness: 0.15,
    });
    decalMats.push(grilleMat);
    addDecalPanel(
      V(-grilleW * 0.98, grilleY0 + 0.01, zNose + 0.008),
      V(grilleW * 0.98, grilleY0 + 0.01, zNose + 0.008),
      V(grilleW * 0.88, grilleY1 - 0.006, zNose + 0.008),
      V(-grilleW * 0.88, grilleY1 - 0.006, zNose + 0.008),
      grilleMat,
      body,
    );
  }

  // 5. Rear License Plate (/// 37 \\\)
  {
    const plateMat = new THREE.MeshStandardMaterial({
      map: getPlateTex(carNum, tealHex, redHex),
      roughness: 0.4,
      metalness: 0.15,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    decalMats.push(plateMat);
    addDecalPanel(
      V(0.22, plateY0, zTail - 0.009),
      V(-0.22, plateY0, zTail - 0.009),
      V(-0.22, plateY1, zTail - 0.009),
      V(0.22, plateY1, zTail - 0.009),
      plateMat,
      body,
      false,
    );
  }

  // 6. Twin-bar LED Taillights
  const tailTex = getTaillightTex();
  const taillightMat = new THREE.MeshStandardMaterial({
    map: tailTex,
    emissiveMap: tailTex,
    emissive: new THREE.Color(0xff2c1a),
    emissiveIntensity: 1.5,
    roughness: 0.16,
  });
  decalMats.push(taillightMat);
  {
    for (const side of [1, -1]) {
      const innerX = side * tailS.w * 0.35;
      const outerX = side * tailS.w * 0.92;
      if (side > 0) {
        addDecalPanel(
          V(outerX, ty0, zTail - 0.009),
          V(innerX, ty0, zTail - 0.009),
          V(innerX, ty1, zTail - 0.009),
          V(outerX, ty1, zTail - 0.009),
          taillightMat,
          body,
          false,
        );
      } else {
        addDecalPanel(
          V(innerX, ty0, zTail - 0.009),
          V(outerX, ty0, zTail - 0.009),
          V(outerX, ty1, zTail - 0.009),
          V(innerX, ty1, zTail - 0.009),
          taillightMat,
          body,
          true,
        );
      }
    }
  }

  /* ── Build Core BufferGeometries & PBR Materials ── */
  const bodyGeo = bodySoup.build();
  const cabinRoofGeo = cabinRoofSoup.build();
  const glassGeo = glassSoup.build();
  const trimGeo = trimSoup.build();
  const drlGeo = drlSoup.build();
  const amberGeo = amberSoup.build();
  const brakeGeo = brakeSoup.build();
  const chromeGeo = chromeSoup.build();

  const bodyMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.3,
    metalness: 0.14,
    envMapIntensity: 0.95,
  });
  const cabinRoofMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.32,
    metalness: 0.14,
    envMapIntensity: 0.95,
  });
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x101c2a,
    roughness: 0.08,
    metalness: 0.32,
    transparent: true,
    opacity: 0.56,
    envMapIntensity: 1.5,
    side: THREE.DoubleSide,
  });
  const trimMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.72,
    metalness: 0.12,
  });
  const drlMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    emissive: new THREE.Color(0xfff5db),
    emissiveIntensity: 1.6,
    roughness: 0.15,
  });
  const amberMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    emissive: new THREE.Color(0xf59d2a),
    emissiveIntensity: 0.95,
    roughness: 0.25,
  });
  const brakeMat = new THREE.MeshStandardMaterial({
    color: 0xff2c1c,
    emissive: new THREE.Color(0xff2c1c),
    emissiveIntensity: 1.4,
    roughness: 0.2,
  });
  const chromeMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.22,
    metalness: 0.85,
  });

  const bodyMesh = new THREE.Mesh(bodyGeo, bodyMat);
  bodyMesh.castShadow = true;
  bodyMesh.receiveShadow = true;

  const trimMesh = new THREE.Mesh(trimGeo, trimMat);
  trimMesh.castShadow = true;
  trimMesh.receiveShadow = true;

  const drlMesh = new THREE.Mesh(drlGeo, drlMat);
  const amberMesh = new THREE.Mesh(amberGeo, amberMat);
  const chromeMesh = new THREE.Mesh(chromeGeo, chromeMat);

  const cabinRoofMesh = new THREE.Mesh(cabinRoofGeo, cabinRoofMat);
  cabinRoofMesh.castShadow = true;
  cabinRoofMesh.receiveShadow = true;

  const glassMesh = new THREE.Mesh(glassGeo, glassMat);
  const brakeMesh = new THREE.Mesh(brakeGeo, brakeMat);

  cabinHiddenGroup.add(cabinRoofMesh, glassMesh, brakeMesh, crewGroup);
  body.add(bodyMesh, trimMesh, drlMesh, amberMesh, chromeMesh, podGroup, frontTowGroup, cabinHiddenGroup);
  root.add(body);

  /* ── Wheels ── */
  const wheelPairF = buildRallyWheelPair(R, spec.frontTyreWidth, rimCol);
  const wheelPairR =
    spec.rearTyreWidth === spec.frontTyreWidth
      ? wheelPairF
      : buildRallyWheelPair(R, spec.rearTyreWidth, rimCol);

  const wheels: THREE.Group[] = [];
  const spins: THREE.Group[] = [];
  for (let i = 0; i < 4; i++) {
    const holder = new THREE.Group();
    const spin = new THREE.Group();
    const pair = i < 2 ? wheelPairF : wheelPairR;
    const leftSide = i % 2 === 0;
    const tireMesh = new THREE.Mesh(pair.tireGeo, pair.tireMat);
    tireMesh.castShadow = true;
    tireMesh.receiveShadow = true;
    const rimMesh = new THREE.Mesh(leftSide ? pair.rimGeoLeft : pair.rimGeoRight, pair.rimMat);
    rimMesh.castShadow = true;
    spin.add(tireMesh, rimMesh);
    holder.add(spin);
    const half = i < 2 ? spec.frontTrackHalf + SPACER_F : spec.rearTrackHalf + SPACER_R;
    holder.position.set((leftSide ? 1 : -1) * half, R, i < 2 ? WB / 2 : -WB / 2);
    root.add(holder);
    wheels.push(holder);
    spins.push(spin);
  }

  /* ── Exposed Chassis-Mounted Long-Travel Rally Suspension ── */
  const unitBox = (w: number, d: number): THREE.BufferGeometry => {
    const g = new THREE.BoxGeometry(w, 1, d);
    g.translate(0, 0.5, 0);
    return g;
  };
  const armGeo = unitBox(0.048, 0.072);
  const shaftGeo = unitBox(0.024, 0.024);
  const springSoup = new Soup();
  {
    const turns = 6;
    const seg = 8;
    const rad = 0.064;
    const cSpring = lin(DAMPER);
    for (let k = 0; k < turns; k++) {
      const y0 = (k + 0.1) / turns;
      const y1 = (k + 0.45) / turns;
      for (let j = 0; j < seg; j++) {
        const a0 = (j / seg) * Math.PI * 2;
        const a1 = ((j + 1) / seg) * Math.PI * 2;
        const c0 = y0 + (j / seg) * 0.45 / turns;
        const c1 = y0 + ((j + 1) / seg) * 0.45 / turns;
        const p0 = V(Math.cos(a0) * rad, c0, Math.sin(a0) * rad);
        const p1 = V(Math.cos(a1) * rad, c1, Math.sin(a1) * rad);
        const p2 = V(Math.cos(a1) * rad, c1 + (y1 - y0) * 0.55, Math.sin(a1) * rad);
        const p3 = V(Math.cos(a0) * rad, c0 + (y1 - y0) * 0.55, Math.sin(a0) * rad);
        springSoup.quad(p0, p3, p2, p1, cSpring);
        springSoup.quad(p0, p1, p2, p3, cSpring);
      }
    }
  }
  const springGeo = springSoup.build();
  const damperGeo = new THREE.CylinderGeometry(0.042, 0.042, 1, 10);
  damperGeo.translate(0, 0.5, 0);

  const linkMat = new THREE.MeshStandardMaterial({ color: DARK_COLOR, roughness: 0.65, metalness: 0.35 });
  const springMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.32, metalness: 0.2 });
  const damperMat = new THREE.MeshStandardMaterial({ color: coralCol, roughness: 0.35, metalness: 0.35 });
  const shaftMat = new THREE.MeshStandardMaterial({ color: 0xe2e6ec, roughness: 0.18, metalness: 0.88 });

  const lowerArms: THREE.Mesh[] = [];
  const upperArms: THREE.Mesh[] = [];
  const springs: THREE.Mesh[] = [];
  const dampers: THREE.Mesh[] = [];
  const shafts: THREE.Mesh[] = [];
  for (let i = 0; i < 4; i++) {
    const lo = new THREE.Mesh(armGeo, linkMat);
    const up = new THREE.Mesh(armGeo, linkMat);
    const spring = new THREE.Mesh(springGeo, springMat);
    const damper = new THREE.Mesh(damperGeo, damperMat);
    const shaft = new THREE.Mesh(shaftGeo, shaftMat);
    lo.castShadow = true;
    up.castShadow = true;
    root.add(lo, up, spring, damper, shaft);
    lowerArms.push(lo);
    upperArms.push(up);
    springs.push(spring);
    dampers.push(damper);
    shafts.push(shaft);
  }

  const mounts = [0, 1, 2, 3].map((i) => {
    const side = i % 2 === 0 ? 1 : -1;
    const front = i < 2;
    const az = front ? WB / 2 : -WB / 2;
    const half = front ? spec.frontTrackHalf + SPACER_F : spec.rearTrackHalf + SPACER_R;
    const tw = front ? spec.frontTyreWidth : spec.rearTyreWidth;
    const topY = Math.min(archTop - 0.04, R * 2 + 0.12);
    return {
      side,
      az,
      half,
      tw,
      lower: V(side * 0.24, R * 0.62, az),
      upper: V(side * 0.3, R * 1.55, az),
      top: V(side * Math.max(0.3, half - tw / 2 - 0.16), topY, az + (front ? -0.06 : -0.16)),
    };
  });

  const _d = new THREE.Vector3();
  const _a = new THREE.Vector3();
  const _b = new THREE.Vector3();
  const _y = new THREE.Vector3(0, 1, 0);

  const span = (m: THREE.Object3D, a: THREE.Vector3, b: THREE.Vector3, len?: number): void => {
    _d.subVectors(b, a);
    const l = _d.length();
    m.position.copy(a);
    if (l > 1e-6) m.quaternion.setFromUnitVectors(_y, _d.multiplyScalar(1 / l));
    m.scale.set(1, len ?? l, 1);
  };

  const layoutLinks = (i: number): void => {
    const m = mounts[i];
    const hub = wheels[i].position;
    const inboard = m.tw / 2 + 0.05;
    _a.set(hub.x - m.side * inboard, hub.y - R * 0.32, hub.z);
    span(lowerArms[i], m.lower, _a);
    _a.set(hub.x - m.side * inboard, hub.y + R * 0.36, hub.z);
    span(upperArms[i], m.upper, _a);
    _b.set(hub.x - m.side * (inboard + 0.03), hub.y - R * 0.05, hub.z + (m.az < 0 ? -0.1 : 0));
    span(springs[i], _b, m.top);
    span(shafts[i], _b, m.top);
    span(dampers[i], _b, m.top, Math.min(0.24, _b.distanceTo(m.top) * 0.62));
  };

  const inv = new THREE.Quaternion();
  const tmp = new THREE.Vector3();
  const lean = { roll: 0, pitch: 0, heave: 0 };
  const spinQ = new THREE.Quaternion();
  let lit = true;

  for (let i = 0; i < 4; i++) {
    const m = mounts[i];
    wheels[i].position.set(m.side * m.half, R, m.az);
    wheels[i].rotation.set(0, 0, m.side * CAMBER_STATIC);
    layoutLinks(i);
  }

  return {
    root,
    exhaust,
    tail: V(0, tailS.belt, tailS.z),
    halfLength: L / 2,
    update(car: CarState, dt: number, lead = 0): void {
      root.position.copy(car.position).addScaledVector(car.velocity, lead);
      root.quaternion.copy(car.quaternion);
      const wv = car.angularVelocity;
      const wl = wv.length() * lead;
      if (wl > 1e-6) root.quaternion.premultiply(spinQ.setFromAxisAngle(tmp.copy(wv).normalize(), wl));
      inv.copy(car.quaternion).invert();

      const w4 = car.wheels;
      const extra = LOOK.bodyMotion - 1;
      const rollT =
        -((w4[0].suspensionTravel + w4[2].suspensionTravel - w4[1].suspensionTravel - w4[3].suspensionTravel) * 0.5) /
        (spec.frontTrackHalf + spec.rearTrackHalf);
      const pitchT =
        ((w4[0].suspensionTravel + w4[1].suspensionTravel - w4[2].suspensionTravel - w4[3].suspensionTravel) * 0.5) / WB;
      const heaveT =
        -(w4[0].suspensionTravel + w4[1].suspensionTravel + w4[2].suspensionTravel + w4[3].suspensionTravel) * 0.25;
      const k = Math.min(1, (dt || 0.016) * 14);
      lean.roll += (Math.max(-LEAN_MAX.roll, Math.min(LEAN_MAX.roll, rollT * extra)) - lean.roll) * k;
      lean.pitch += (Math.max(-LEAN_MAX.pitch, Math.min(LEAN_MAX.pitch, pitchT * extra)) - lean.pitch) * k;
      lean.heave += (Math.max(-LEAN_MAX.heave, Math.min(LEAN_MAX.heave, heaveT * extra * 0.6)) - lean.heave) * k;
      body.rotation.set(lean.pitch, 0, lean.roll);
      body.position.y = lean.heave;

      for (let i = 0; i < 4; i++) {
        const w = car.wheels[i];
        const m = mounts[i];
        const hub = wheels[i].position;
        tmp.copy(w.worldPos).sub(car.position).applyQuaternion(inv);
        if (Number.isFinite(tmp.x) && tmp.lengthSq() > 0.01) hub.copy(tmp);
        hub.x += m.side * (i < 2 ? SPACER_F : SPACER_R);
        const shellDy = lean.heave + Math.sin(lean.roll) * hub.x - Math.sin(lean.pitch) * hub.z;
        const maxY = archTop + shellDy - 0.035 - R;
        if (hub.y > maxY) hub.y = maxY;
        const bump = Math.max(-0.22, Math.min(0.12, hub.y - R));
        wheels[i].rotation.set(0, w.steerAngle, m.side * (CAMBER_STATIC + CAMBER_PER_M * bump), 'YXZ');
        spins[i].rotation.x = w.spinAngle;
        layoutLinks(i);
      }
      const braking = car.engine.brake > 0.05 || car.engine.autoBrake || car.engine.handbrake;
      taillightMat.emissiveIntensity = braking ? 2.6 : lit ? 1.35 : 0.35;
      brakeMat.emissiveIntensity = braking ? 2.8 : lit ? 0.9 : 0.25;
    },
    setLights(on: boolean): void {
      lit = on;
      podLensMat.emissiveIntensity = on ? 1.55 : 0.2;
      drlMat.emissiveIntensity = on ? 1.6 : 0.35;
      amberMat.emissiveIntensity = on ? 0.95 : 0.2;
      taillightMat.emissiveIntensity = on ? 1.35 : 0.35;
      brakeMat.emissiveIntensity = on ? 0.9 : 0.25;
    },
    setInteriorView(inside: boolean): void {
      cabinHiddenGroup.visible = !inside;
    },
    dispose(): void {
      for (const g of [
        bodyGeo,
        cabinRoofGeo,
        glassGeo,
        trimGeo,
        drlGeo,
        amberGeo,
        brakeGeo,
        chromeGeo,
        podBodyGeo,
        podLensGeo,
        frontTowGeo,
        exhaustOuterGeo,
        exhaustInnerGeo,
        helmetGeo,
        visorGeo,
        seatGeo,
        cageGeo,
        firewallGeo,
        shelfGeo,
        armGeo,
        shaftGeo,
        springGeo,
        damperGeo,
        ...decalGeos,
      ]) {
        g.dispose();
      }
      for (const m of [
        bodyMat,
        cabinRoofMat,
        glassMat,
        trimMat,
        drlMat,
        amberMat,
        brakeMat,
        chromeMat,
        podBezelMat,
        podLensMat,
        towMat,
        exhaustOuterMat,
        exhaustInnerMat,
        helmetMat,
        visorMat,
        helmetStripeMat,
        seatMat,
        cageMat,
        firewallMat,
        linkMat,
        springMat,
        damperMat,
        shaftMat,
        ...decalMats,
      ]) {
        m.dispose();
      }
      wheelPairF.dispose();
      if (wheelPairR !== wheelPairF) wheelPairR.dispose();
    },
  };
};

let shadowTex: THREE.CanvasTexture | null = null;
export const shadowTexture = (): THREE.CanvasTexture => {
  if (shadowTex) return shadowTex;
  const cv = document.createElement('canvas');
  cv.width = 64;
  cv.height = 128;
  const g = cv.getContext('2d') as CanvasRenderingContext2D;
  g.fillStyle = 'rgba(20,14,30,0.62)';
  const r = 16;
  g.beginPath();
  g.moveTo(8 + r, 8);
  g.arcTo(56, 8, 56, 120, r);
  g.arcTo(56, 120, 8, 120, r);
  g.arcTo(8, 120, 8, 8, r);
  g.arcTo(8, 8, 56, 8, r);
  g.closePath();
  g.fill();
  shadowTex = new THREE.CanvasTexture(cv);
  return shadowTex;
};

export const INK_COLOUR = INK;
