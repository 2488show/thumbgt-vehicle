/**
 * Cars drawn from their CarSpec: a lofted low-poly body (hood, cabin, deck) on the car's real wheelbase, track and
 * overhangs, flat colours, an ink hull around it. Six body styles; every shape here is our own.
 */
import * as THREE from 'three';
import { LOOK } from './settings';
import type { BodyStyle, CarSpec } from '../core/cars';
import type { CarState } from '../core/types';
import { INK, Soup, lin, outlineGeometry, outlineMat, toonMat } from './toon';

interface Style {
  /** Share of the overhang (length − wheelbase) that is ahead of the front axle. */
  front: number;
  /** Heights as fractions of overall height. */
  noseH: number;
  hoodH: number;
  beltH: number;
  deckH: number;
  tailH: number;
  /** Stations along the length, 0 = nose, 1 = tail. */
  cowl: number;
  roofF: number;
  roofR: number;
  deck: number;
  /** Roof half-width / body half-width. */
  roofW: number;
  noseTaper: number;
  tailTaper: number;
  cPillar: boolean;
  popups: boolean;
  wing: 'none' | 'lip' | 'big';
  scoop: boolean;
  intake: boolean;
  twoTone: boolean;
  rim: number;
}

const STYLES: Record<BodyStyle, Style> = {
  // Upright two-box hatch: short nose, long roof, near-vertical tail.
  hatch: { front: 0.56, noseH: 0.46, hoodH: 0.6, beltH: 0.62, deckH: 0.72, tailH: 0.66, cowl: 0.27, roofF: 0.4, roofR: 0.8, deck: 0.94, roofW: 0.8, noseTaper: 0.9, tailTaper: 0.94, cPillar: false, popups: false, wing: 'lip', scoop: false, intake: false, twoTone: false, rim: 0xf4efe4 },
  // Boxy three-box coupe of the mid-80s: flat hood, upright glass, short deck.
  notch: { front: 0.5, noseH: 0.5, hoodH: 0.61, beltH: 0.63, deckH: 0.64, tailH: 0.62, cowl: 0.3, roofF: 0.42, roofR: 0.7, deck: 0.84, roofW: 0.82, noseTaper: 0.92, tailTaper: 0.93, cPillar: true, popups: true, wing: 'none', scoop: false, intake: false, twoTone: true, rim: 0x2b2e33 },
  // Long-nose two-door: low cowl, fast rear glass onto a short deck.
  coupe: { front: 0.5, noseH: 0.45, hoodH: 0.6, beltH: 0.63, deckH: 0.68, tailH: 0.64, cowl: 0.33, roofF: 0.46, roofR: 0.66, deck: 0.86, roofW: 0.78, noseTaper: 0.86, tailTaper: 0.9, cPillar: false, popups: false, wing: 'lip', scoop: false, intake: false, twoTone: false, rim: 0xe9e4d8 },
  // Rounded fastback: nose low enough to need pop-up lamps, one sweep from roof to tail.
  fastback: { front: 0.52, noseH: 0.38, hoodH: 0.58, beltH: 0.62, deckH: 0.74, tailH: 0.66, cowl: 0.34, roofF: 0.47, roofR: 0.62, deck: 0.93, roofW: 0.74, noseTaper: 0.78, tailTaper: 0.86, cPillar: false, popups: true, wing: 'big', scoop: false, intake: false, twoTone: false, rim: 0x2b2e33 },
  // Four-door three-box with a rally wing and a bonnet scoop.
  sedan: { front: 0.5, noseH: 0.5, hoodH: 0.61, beltH: 0.62, deckH: 0.66, tailH: 0.64, cowl: 0.29, roofF: 0.4, roofR: 0.7, deck: 0.82, roofW: 0.82, noseTaper: 0.92, tailTaper: 0.94, cPillar: true, popups: false, wing: 'big', scoop: true, intake: false, twoTone: false, rim: 0xd9b44a },
  // Mid-engined wedge: cabin forward, long engine deck, intakes ahead of the rear wheels.
  wedge: { front: 0.47, noseH: 0.36, hoodH: 0.56, beltH: 0.62, deckH: 0.7, tailH: 0.68, cowl: 0.26, roofF: 0.38, roofR: 0.55, deck: 0.74, roofW: 0.74, noseTaper: 0.8, tailTaper: 0.92, cPillar: true, popups: true, wing: 'lip', scoop: false, intake: true, twoTone: false, rim: 0xe9e4d8 },
};

const GLASS = 0x2a2f52;
const GLASS_LIGHT = 0x6f7fb5;
const TYRE = 0x2a2531;
const DARK = 0x231d2a;

export interface CarView {
  root: THREE.Group;
  /** Local position of the exhaust tip, and of the middle of the rear bumper. */
  exhaust: THREE.Vector3;
  tail: THREE.Vector3;
  halfLength: number;
  update(car: CarState, dt: number, lead?: number): void;
  setLights(on: boolean): void;
  dispose(): void;
}

type RGB = [number, number, number];
const V = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z);

const wheelGeometry = (radius: number, width: number, rim: number): THREE.BufferGeometry => {
  const s = new Soup();
  const seg = 14;
  const cTyre = lin(TYRE);
  const cRim = lin(rim);
  const cGap = lin(DARK);
  const rr = radius * 0.66;
  const hw = width / 2;
  for (let k = 0; k < seg; k++) {
    const a0 = (k / seg) * Math.PI * 2;
    const a1 = ((k + 1) / seg) * Math.PI * 2;
    const y0 = Math.cos(a0);
    const z0 = Math.sin(a0);
    const y1 = Math.cos(a1);
    const z1 = Math.sin(a1);
    // Tread.
    s.quad(V(-hw, y0 * radius, z0 * radius), V(-hw, y1 * radius, z1 * radius), V(hw, y1 * radius, z1 * radius), V(hw, y0 * radius, z0 * radius), cTyre);
    for (const side of [1, -1]) {
      const x = side * hw;
      const xi = side * hw * 0.72;
      const a = V(x, y0 * radius, z0 * radius);
      const b = V(x, y1 * radius, z1 * radius);
      const c = V(xi, y1 * rr, z1 * rr);
      const d = V(xi, y0 * rr, z0 * rr);
      const centre = V(xi, 0, 0);
      // Spokes: every other pair of segments is open.
      const spoke = k % 3 !== 2 ? cRim : cGap;
      if (side > 0) {
        s.quad(a, b, c, d, cTyre);
        s.tri(d, c, centre, spoke);
      } else {
        s.quad(a, d, c, b, cTyre);
        s.tri(d, centre, c, spoke);
      }
    }
  }
  return s.build();
};

export const buildCarMesh = (spec: CarSpec, primary: number, secondary: number, accent: number): CarView => {
  const st = STYLES[spec.body];
  const L = spec.length;
  const H = spec.height;
  const hwBody = spec.width / 2;
  const WB = spec.wheelbase;
  const R = spec.wheelRadius;
  const ride = spec.rideHeight;
  const over = L - WB;
  const zFront = WB / 2 + over * st.front;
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
    { t: 0, top: st.noseH * H * 0.9, belt: st.noseH * H * 0.86, w: hwBody * st.noseTaper, wTop: hwBody * st.noseTaper * 0.9 },
    { t: 0.045, top: st.noseH * H, belt: st.noseH * H * 0.97, w: hwBody * (st.noseTaper * 0.5 + 0.5), wTop: hwBody * (st.noseTaper * 0.5 + 0.5) * 0.9 },
    { t: st.cowl, top: st.hoodH * H, belt, w: hwBody, wTop: hwBody * 0.9 },
    { t: st.roofF, top: H, belt, w: hwBody, wTop: hwBody * st.roofW },
    { t: st.roofR, top: H * 0.985, belt, w: hwBody, wTop: hwBody * st.roofW },
    { t: st.deck, top: st.deckH * H, belt: Math.min(belt, st.deckH * H - 0.02), w: hwBody * (st.tailTaper * 0.4 + 0.6), wTop: hwBody * 0.86 },
    { t: 0.975, top: st.tailH * H, belt: Math.min(belt, st.tailH * H - 0.03), w: hwBody * st.tailTaper, wTop: hwBody * st.tailTaper * 0.9 },
    { t: 1, top: st.tailH * H * 0.9, belt: st.tailH * H * 0.82, w: hwBody * st.tailTaper * 0.97, wTop: hwBody * st.tailTaper * 0.88 },
  ];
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
  // Wheel arches raise the bottom edge of the body side.
  const arch = (z: number): number => {
    let up = 0;
    for (const az of [WB / 2, -WB / 2]) {
      const d = Math.abs(z - az) / R;
      if (d < 1.22) up = Math.max(up, (2 * R + 0.05 - ride) * Math.min(1, (1.22 - d) / 0.5));
    }
    return ride + up;
  };
  const ts = new Set<number>(keys.map((k) => k.t));
  for (const az of [WB / 2, -WB / 2]) for (const m of [-1.22, -0.72, 0, 0.72, 1.22]) ts.add(Math.min(0.999, Math.max(0.001, tOfZ(az + m * R))));
  const stations = [...ts].sort((a, b) => a - b).map((t) => ({ ...evalKey(t), z: zOf(t), bot: arch(zOf(t)) }));

  /* ── loft ── */
  const soup = new Soup();
  // (Glass is just another colour of the same mesh.)
  const glassSoup = soup;
  const cBody = lin(primary);
  const cLower = lin(st.twoTone ? secondary : primary);
  const cDark = lin(DARK);
  const cGlass = lin(GLASS);
  const cGlassLight = lin(GLASS_LIGHT);
  const cAccent = lin(accent);
  const section = (sx: (typeof stations)[number], side: 1 | -1): THREE.Vector3[] => {
    const mid = Math.max(sx.bot + 0.02, ride + (sx.belt - ride) * 0.42);
    return [V(side * sx.w * 0.97, sx.bot, sx.z), V(side * sx.w, mid, sx.z), V(side * sx.w, sx.belt, sx.z), V(side * sx.wTop, sx.top, sx.z), V(0, sx.top + 0.018, sx.z)];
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
      const q = (p0: THREE.Vector3, p1: THREE.Vector3, p2: THREE.Vector3, p3: THREE.Vector3, col: RGB, target: Soup = soup): void => {
        // a is ahead of b; on the left side (x > 0) lower-front, lower-rear, upper-rear, upper-front faces outwards.
        if (side > 0) target.quad(p0, p1, p2, p3, col);
        else target.quad(p0, p3, p2, p1, col);
      };
      q(A[0], B[0], B[1], A[1], cLower);
      q(A[1], B[1], B[2], A[2], cBody);
      if (sideGlass) {
        // A band of body colour at the roof rail, glass below it.
        q(A[2], B[2], B[3], A[3], cGlass, glassSoup);
      } else q(A[2], B[2], B[3], A[3], cBody);
      q(A[3], B[3], B[4], A[4], topGlass ? cGlass : cBody, topGlass ? glassSoup : soup);
    }
    // Floor.
    soup.quad(V(a.w * 0.97, ride, a.z), V(-a.w * 0.97, ride, a.z), V(-b.w * 0.97, ride, b.z), V(b.w * 0.97, ride, b.z), cDark);
  }
  // Nose and tail caps (bumper faces), lower third dark.
  const cap = (sx: (typeof stations)[number], front: boolean): void => {
    const Lp = section(sx, 1);
    const Rp = section(sx, -1);
    const add = (p0: THREE.Vector3, p1: THREE.Vector3, p2: THREE.Vector3, p3: THREE.Vector3, col: RGB): void => {
      if (front) soup.quad(p0, p1, p2, p3, col);
      else soup.quad(p0, p3, p2, p1, col);
    };
    add(Rp[0], Lp[0], Lp[1], Rp[1], cDark);
    add(Rp[1], Lp[1], Lp[2], Rp[2], cBody);
    add(Rp[2], Lp[2], Lp[3], Rp[3], cBody);
    add(Rp[3], Lp[3], Lp[4], Lp[4], cBody);
  };
  cap(stations[0], true);
  cap(stations[stations.length - 1], false);

  /* ── details ── */
  const nose = stations[0];
  const tailS = stations[stations.length - 1];
  const zNose = nose.z + 0.012;
  const zTail = tailS.z - 0.012;
  const lights = new Soup();
  const brake = new Soup();
  const cLamp = lin(0xfff2b8);
  const cTail = lin(0xd92a2a);
  const cAmber = lin(0xf2a23a);
  // Grille / intake.
  soup.quad(V(-nose.w * 0.5, ride + 0.07, zNose), V(nose.w * 0.5, ride + 0.07, zNose), V(nose.w * 0.5, ride + 0.2, zNose), V(-nose.w * 0.5, ride + 0.2, zNose), cDark);
  if (st.popups) {
    // Pop-up lamps, raised: it is dusk.
    const hood = evalKey(0.09);
    for (const side of [1, -1]) {
      const c = V(side * hood.w * 0.62, hood.top + 0.075, zOf(0.09));
      soup.box(c, 0.15, 0.075, 0.1, 0, cBody);
      lights.quad(V(c.x - 0.12, c.y - 0.05, c.z + 0.102), V(c.x + 0.12, c.y - 0.05, c.z + 0.102), V(c.x + 0.12, c.y + 0.05, c.z + 0.102), V(c.x - 0.12, c.y + 0.05, c.z + 0.102), cLamp);
    }
  } else {
    for (const side of [1, -1]) {
      const x0 = side * nose.w * 0.48;
      const x1 = side * nose.w * 0.93;
      const lo = Math.min(x0, x1);
      const hi = Math.max(x0, x1);
      const y0 = nose.top - 0.2;
      const y1 = nose.top - 0.07;
      lights.quad(V(lo, y0, zNose), V(hi, y0, zNose), V(hi, y1, zNose), V(lo, y1, zNose), cLamp);
    }
  }
  // Indicators low on the bumper, and a full-width tail lamp band.
  for (const side of [1, -1]) {
    const x0 = Math.min(side * nose.w * 0.62, side * nose.w * 0.9);
    const x1 = Math.max(side * nose.w * 0.62, side * nose.w * 0.9);
    lights.quad(V(x0, ride + 0.22, zNose), V(x1, ride + 0.22, zNose), V(x1, ride + 0.29, zNose), V(x0, ride + 0.29, zNose), cAmber);
    const t0 = Math.min(side * tailS.w * 0.3, side * tailS.w * 0.92);
    const t1 = Math.max(side * tailS.w * 0.3, side * tailS.w * 0.92);
    const ty0 = tailS.belt - 0.12;
    const ty1 = tailS.belt + 0.0;
    brake.quad(V(t1, ty0, zTail), V(t0, ty0, zTail), V(t0, ty1, zTail), V(t1, ty1, zTail), cTail);
  }
  soup.quad(V(tailS.w * 0.3, tailS.belt - 0.12, zTail), V(-tailS.w * 0.3, tailS.belt - 0.12, zTail), V(-tailS.w * 0.3, tailS.belt, zTail), V(tailS.w * 0.3, tailS.belt, zTail), cDark);
  // Mirrors.
  {
    const c = evalKey(st.cowl + 0.035);
    for (const side of [1, -1]) soup.box(V(side * (c.w + 0.07), c.belt + 0.06, zOf(st.cowl + 0.035)), 0.07, 0.045, 0.05, 0, cBody);
  }
  // Windscreen glint: one pale slash, the cheapest way to say "glass".
  {
    const a = evalKey(st.cowl + (st.roofF - st.cowl) * 0.2);
    const b = evalKey(st.cowl + (st.roofF - st.cowl) * 0.8);
    const up = 0.012;
    glassSoup.quad(V(a.wTop * 0.75, a.top + up, zOf(a.t)), V(b.wTop * 0.45, b.top + up, zOf(b.t)), V(b.wTop * 0.15, b.top + up, zOf(b.t)), V(a.wTop * 0.45, a.top + up, zOf(a.t)), cGlassLight);
  }
  if (st.scoop) {
    const h = evalKey(st.cowl * 0.62);
    soup.box(V(0, h.top + 0.045, zOf(st.cowl * 0.62)), 0.2, 0.045, 0.22, 0, cBody);
    soup.quad(V(-0.17, h.top + 0.015, zOf(st.cowl * 0.62) + 0.222), V(0.17, h.top + 0.015, zOf(st.cowl * 0.62) + 0.222), V(0.17, h.top + 0.075, zOf(st.cowl * 0.62) + 0.222), V(-0.17, h.top + 0.075, zOf(st.cowl * 0.62) + 0.222), cDark);
  }
  if (st.intake) {
    const t = st.deck - 0.05;
    const k = evalKey(t);
    for (const side of [1, -1]) {
      const x = side * (k.w + 0.008);
      const z0 = zOf(t) + 0.2;
      const z1 = zOf(t) - 0.12;
      const y0 = ride + (k.belt - ride) * 0.5;
      const y1 = k.belt - 0.04;
      if (side > 0) soup.quad(V(x, y0, z0), V(x, y0, z1), V(x, y1, z1), V(x, y1, z0 - 0.1), cDark);
      else soup.quad(V(x, y0, z0), V(x, y1, z0 - 0.1), V(x, y1, z1), V(x, y0, z1), cDark);
    }
  }
  if (st.wing !== 'none') {
    const k = evalKey(0.965);
    const zc = zOf(0.965);
    if (st.wing === 'big') {
      const y = k.top + 0.2;
      soup.box(V(0, y, zc), k.w * 0.98, 0.022, 0.13, 0, cBody);
      for (const side of [1, -1]) {
        soup.box(V(side * k.w * 0.62, k.top + 0.1, zc), 0.025, 0.1, 0.09, 0, cDark);
        soup.box(V(side * k.w * 0.98, y + 0.02, zc), 0.015, 0.06, 0.15, 0, cAccent);
      }
    } else soup.box(V(0, k.top + 0.03, zc - 0.02), k.w * 0.92, 0.03, 0.07, 0, cBody);
  }
  // Accent stripe along the sill (the second car of each model swaps body colours instead).
  if (!st.twoTone) {
    for (const side of [1, -1]) {
      const z0 = WB / 2 - R * 1.3;
      const z1 = -WB / 2 + R * 1.3;
      const x = side * (hwBody + 0.006);
      const y0 = ride + 0.1;
      const y1 = ride + 0.17;
      if (side > 0) soup.quad(V(x, y0, z0), V(x, y0, z1), V(x, y1, z1), V(x, y1, z0), cAccent);
      else soup.quad(V(x, y0, z0), V(x, y1, z0), V(x, y1, z1), V(x, y0, z1), cAccent);
    }
  }
  // Exhaust.
  const exhaust = V(-tailS.w * 0.55, ride + 0.07, tailS.z - 0.05);
  soup.box(exhaust.clone().add(V(0, 0, 0.06)), 0.05, 0.04, 0.09, 0, cDark);

  /* ── assemble ── */
  const root = new THREE.Group();
  const bodyGeo = soup.build();
  const lightGeo = lights.build();
  const brakeGeo = brake.build();
  const bodyMat = toonMat({ vertexColors: true });
  const lightMat = new THREE.MeshBasicMaterial({ vertexColors: true });
  const brakeMat = new THREE.MeshBasicMaterial({ color: 0x9a3030 });
  const body = new THREE.Group();
  body.add(new THREE.Mesh(bodyGeo, bodyMat), new THREE.Mesh(lightGeo, lightMat), new THREE.Mesh(brakeGeo, brakeMat));
  // One ink hull around body and glass together.
  const hullSrc = new Soup();
  {
    const copy = (g: THREE.BufferGeometry): void => {
      const p = g.getAttribute('position');
      for (let i = 0; i < p.count; i += 3) hullSrc.tri(V(p.getX(i), p.getY(i), p.getZ(i)), V(p.getX(i + 1), p.getY(i + 1), p.getZ(i + 1)), V(p.getX(i + 2), p.getY(i + 2), p.getZ(i + 2)), [0, 0, 0]);
    };
    copy(bodyGeo);
  }
  const hullFlat = hullSrc.build();
  const hullGeo = outlineGeometry(hullFlat);
  hullFlat.dispose();
  const hull = new THREE.Mesh(hullGeo, outlineMat(0.0042));
  body.add(hull);
  root.add(body);

  const wheelGeoF = wheelGeometry(R, spec.frontTyreWidth, st.rim);
  const wheelGeoR = spec.rearTyreWidth === spec.frontTyreWidth ? wheelGeoF : wheelGeometry(R, spec.rearTyreWidth, st.rim);
  const wheelMat = toonMat({ vertexColors: true });
  const wheelHullF = outlineGeometry(wheelGeoF);
  const wheelHullR = wheelGeoR === wheelGeoF ? wheelHullF : outlineGeometry(wheelGeoR);
  const wheels: THREE.Group[] = [];
  const spins: THREE.Group[] = [];
  for (let i = 0; i < 4; i++) {
    const holder = new THREE.Group();
    const spin = new THREE.Group();
    spin.add(new THREE.Mesh(i < 2 ? wheelGeoF : wheelGeoR, wheelMat), new THREE.Mesh(i < 2 ? wheelHullF : wheelHullR, outlineMat(0.0034)));
    holder.add(spin);
    const half = i < 2 ? spec.frontTrackHalf : spec.rearTrackHalf;
    holder.position.set((i % 2 === 0 ? 1 : -1) * half, R, i < 2 ? WB / 2 : -WB / 2);
    root.add(holder);
    wheels.push(holder);
    spins.push(spin);
  }

  // What holds the wheels on: a lower arm from the chassis to each hub, and a coil spring over a damper up into the
  // arch. They stretch and squash with the wheel travel the physics computes, and can be seen through the arches.
  const armGeo = new THREE.BoxGeometry(1, 0.035, 0.07);
  armGeo.translate(0.5, 0, 0);
  const springSoup = new Soup();
  {
    const turns = 5;
    const seg = 8;
    const rad = 0.055;
    const cSpring = lin(accent);
    for (let k = 0; k < turns; k++) {
      const y0 = (k + 0.15) / turns;
      const y1 = (k + 0.6) / turns;
      for (let j = 0; j < seg; j++) {
        const a0 = (j / seg) * Math.PI * 2;
        const a1 = ((j + 1) / seg) * Math.PI * 2;
        const p0 = V(Math.cos(a0) * rad, y0, Math.sin(a0) * rad);
        const p1 = V(Math.cos(a1) * rad, y0, Math.sin(a1) * rad);
        const p2 = V(Math.cos(a1) * rad, y1, Math.sin(a1) * rad);
        const p3 = V(Math.cos(a0) * rad, y1, Math.sin(a0) * rad);
        springSoup.quad(p0, p3, p2, p1, cSpring);
      }
    }
    springSoup.box(V(0, 0.5, 0), 0.02, 0.5, 0.02, 0, lin(DARK));
  }
  const springGeo = springSoup.build();
  const linkMat = toonMat({ color: DARK });
  const springMat = toonMat({ vertexColors: true });
  const arms: THREE.Mesh[] = [];
  const springs: THREE.Mesh[] = [];
  for (let i = 0; i < 4; i++) {
    const arm = new THREE.Mesh(armGeo, linkMat);
    const spring = new THREE.Mesh(springGeo, springMat);
    root.add(arm);
    body.add(spring);
    arms.push(arm);
    springs.push(spring);
  }

  const inv = new THREE.Quaternion();
  const tmp = new THREE.Vector3();
  const lean = { roll: 0, pitch: 0, heave: 0 };
  const spinQ = new THREE.Quaternion();
  let lit = true;
  return {
    root,
    exhaust,
    tail: V(0, tailS.belt, tailS.z),
    halfLength: L / 2,
    update(car: CarState, dt: number, lead = 0): void {
      // `lead` is the time since the last physics step: the picture is drawn that far ahead along the car's own
      // motion, so a frame that happened to get one step and a frame that got three still move the car evenly.
      root.position.copy(car.position).addScaledVector(car.velocity, lead);
      root.quaternion.copy(car.quaternion);
      const wv = car.angularVelocity;
      const wl = wv.length() * lead;
      if (wl > 1e-6) root.quaternion.premultiply(spinQ.setFromAxisAngle(tmp.copy(wv).normalize(), wl));
      inv.copy(car.quaternion).invert();
      // The body already rolls and pitches on its springs by the real amount. From a camera this high that is
      // hard to see, so the shell (not the wheels, not the physics) leans further by the same pattern.
      const w4 = car.wheels;
      const extra = LOOK.bodyMotion - 1;
      const rollT = -((w4[0].suspensionTravel + w4[2].suspensionTravel - w4[1].suspensionTravel - w4[3].suspensionTravel) * 0.5) / (spec.frontTrackHalf + spec.rearTrackHalf);
      const pitchT = ((w4[0].suspensionTravel + w4[1].suspensionTravel - w4[2].suspensionTravel - w4[3].suspensionTravel) * 0.5) / WB;
      const heaveT = -(w4[0].suspensionTravel + w4[1].suspensionTravel + w4[2].suspensionTravel + w4[3].suspensionTravel) * 0.25;
      const k = Math.min(1, (dt || 0.016) * 14);
      lean.roll += (Math.max(-0.11, Math.min(0.11, rollT * extra)) - lean.roll) * k;
      lean.pitch += (Math.max(-0.07, Math.min(0.07, pitchT * extra)) - lean.pitch) * k;
      lean.heave += (Math.max(-0.05, Math.min(0.05, heaveT * extra * 0.6)) - lean.heave) * k;
      body.rotation.set(lean.pitch, 0, lean.roll);
      body.position.y = lean.heave;
      for (let i = 0; i < 4; i++) {
        const w = car.wheels[i];
        // Wheels stay where the physics has them; the body moves on its springs around them.
        tmp.copy(w.worldPos).sub(car.position).applyQuaternion(inv);
        if (Number.isFinite(tmp.x) && tmp.lengthSq() > 0.01) wheels[i].position.copy(tmp);
        wheels[i].rotation.y = w.steerAngle;
        spins[i].rotation.x = w.spinAngle;
        // Lower arm: from a mount under the floor to the hub.
        const hub = wheels[i].position;
        const side = i % 2 === 0 ? 1 : -1;
        const mx = side * 0.2;
        const my = R * 0.72;
        const dx = hub.x - side * 0.12 - mx;
        const dy = hub.y - R * 0.3 - my;
        const arm = arms[i];
        arm.position.set(mx, my, hub.z);
        arm.scale.x = Math.hypot(dx, dy);
        arm.rotation.z = Math.atan2(dy, dx);
        // Spring: from the hub up to a fixed point in the arch (which leans with the shell).
        const top = R * 2.05;
        const sp = springs[i];
        const sx = hub.x - side * 0.2;
        sp.position.set(sx, hub.y - body.position.y, hub.z);
        sp.scale.y = Math.max(0.12, top - hub.y);
      }
      const braking = car.engine.brake > 0.05 || car.engine.autoBrake || car.engine.handbrake;
      brakeMat.color.setHex(braking ? 0xff4a3a : lit ? 0xa83030 : 0x6a2626);
    },
    setLights(on: boolean): void {
      lit = on;
      lightMat.color.setScalar(on ? 1 : 0.45);
    },
    dispose(): void {
      for (const g of [bodyGeo, lightGeo, brakeGeo, hullGeo, wheelGeoF, wheelGeoR, wheelHullF, wheelHullR, armGeo, springGeo]) g.dispose();
      for (const m of [bodyMat, lightMat, brakeMat, wheelMat, linkMat, springMat]) m.dispose();
    },
  };
};

/** Soft dark blob under a car: the cheapest shadow there is, and all a drawing needs. */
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
