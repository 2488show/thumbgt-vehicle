/**
 * Stylized PBR First-Person Rally Cockpit Rig attached to the player car root.
 * Matches the reference rally cockpit: deep-dish 3-spoke suede steering wheel w/ 12h orange-red tape,
 * articulated white/teal/coral sleeved forearms & gloves gripping the wheel rim,
 * 10-LED shift bar + crisp digital gear & dual dials, cyan-trimmed matte dash w/ round vents & big
 * red kill-switch + toggles, foam-padded A-pillar rollcage tubes w/ white/teal bands, wipers & mirrors.
 */
import * as THREE from 'three';
import type { CarSpec } from '../core/cars';
import type { CarState } from '../core/types';

const clamp = (x: number, a: number, b: number): number => Math.min(b, Math.max(a, x));

function placeSpan(mesh: THREE.Object3D, a: THREE.Vector3, b: THREE.Vector3, radiusScale = 1): void {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;
  const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
  mesh.position.set((a.x + b.x) * 0.5, (a.y + b.y) * 0.5, (a.z + b.z) * 0.5);
  if (len > 1e-5) {
    _dir.set(dx / len, dy / len, dz / len);
    mesh.quaternion.setFromUnitVectors(_upY, _dir);
  }
  mesh.scale.set(radiusScale, Math.max(1e-4, len), radiusScale);
}

const _dir = new THREE.Vector3();
const _upY = new THREE.Vector3(0, 1, 0);

/** Crisp matte white fire-suit sleeve texture with outer teal/dark/coral racing stripes. */
function makeSleeveTex(): THREE.CanvasTexture {
  const cv = document.createElement('canvas');
  cv.width = 256;
  cv.height = 128;
  const g = cv.getContext('2d') as CanvasRenderingContext2D;
  g.fillStyle = '#e8ecf1';
  g.fillRect(0, 0, 256, 128);
  // Subtle shading creases along sleeve
  g.fillStyle = 'rgba(20, 26, 36, 0.08)';
  for (let y = 16; y < 128; y += 26) g.fillRect(0, y, 256, 4);
  // Outer seam stripes (center-right around sleeve circumference)
  g.fillStyle = '#18a6a4';
  g.fillRect(108, 0, 24, 128);
  g.fillStyle = '#181c22';
  g.fillRect(132, 0, 8, 128);
  g.fillStyle = '#e84630';
  g.fillRect(140, 0, 18, 128);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Rearview mirror subtle sky-and-dirt reflection gradient. */
function makeMirrorTex(): THREE.CanvasTexture {
  const cv = document.createElement('canvas');
  cv.width = 128;
  cv.height = 64;
  const g = cv.getContext('2d') as CanvasRenderingContext2D;
  const gr = g.createLinearGradient(0, 0, 0, 64);
  gr.addColorStop(0, '#729ec8');
  gr.addColorStop(0.45, '#e8cfa0');
  gr.addColorStop(0.5, '#3b4a2b');
  gr.addColorStop(1, '#785f42');
  g.fillStyle = gr;
  g.fillRect(0, 0, 128, 64);
  g.fillStyle = 'rgba(255,255,255,0.22)';
  g.fillRect(10, 8, 108, 10);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Slatted round air vent texture. */
function makeVentTex(): THREE.CanvasTexture {
  const cv = document.createElement('canvas');
  cv.width = 128;
  cv.height = 128;
  const g = cv.getContext('2d') as CanvasRenderingContext2D;
  g.fillStyle = '#101318';
  g.fillRect(0, 0, 128, 128);
  g.strokeStyle = '#2d333d';
  g.lineWidth = 6;
  g.beginPath();
  g.arc(64, 64, 56, 0, Math.PI * 2);
  g.stroke();
  for (let y = 26; y <= 102; y += 14) {
    g.fillStyle = '#282d37';
    g.fillRect(20, y, 88, 6);
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class CockpitRig {
  readonly group = new THREE.Group();
  readonly eyeLocal = new THREE.Vector3();

  private readonly wheelSpin = new THREE.Group();
  private readonly gripL = new THREE.Object3D();
  private readonly gripR = new THREE.Object3D();

  private readonly upperArmL: THREE.Mesh;
  private readonly foreArmL: THREE.Mesh;
  private readonly gloveL: THREE.Group;
  private readonly upperArmR: THREE.Mesh;
  private readonly foreArmR: THREE.Mesh;
  private readonly gloveR: THREE.Group;

  private readonly ledMats: THREE.MeshStandardMaterial[] = [];
  private readonly clusterCanvas: HTMLCanvasElement;
  private readonly clusterCtx: CanvasRenderingContext2D;
  private readonly clusterTex: THREE.CanvasTexture;
  private clusterKey = '';

  private readonly wheelX: number;
  private readonly wheelY: number;
  private readonly wheelZ: number;
  private readonly shoulderL: THREE.Vector3;
  private readonly shoulderR: THREE.Vector3;

  private readonly disposables: { dispose(): void }[] = [];
  private steerSmooth = 0;

  constructor(spec: CarSpec) {
    const hw = spec.width * 0.5;
    const L = spec.length;
    const H = spec.height;
    const WB = spec.wheelbase;
    const ride = spec.rideHeight;
    const over = L - WB;
    const isCoupe = spec.body === 'coupe' || spec.body === 'fastback';
    const cowlFrac = isCoupe ? 0.32 : spec.body === 'wedge' ? 0.26 : 0.28;
    const roofFrac = isCoupe ? 0.46 : spec.body === 'wedge' ? 0.38 : 0.41;
    const hoodFrac = isCoupe ? 0.59 : 0.60;
    const zFront = WB / 2 + over * (spec.body === 'hatch' ? 0.54 : 0.5);
    const lift = Math.max(0, ride - 0.125);
    const zOf = (t: number): number => zFront - t * L;

    const hoodTop = hoodFrac * H + lift;
    const belt = 0.64 * H + lift;
    const roofTop = H + lift;
    const cowlZ = zOf(cowlFrac);
    const roofFZ = zOf(roofFrac);

    // Compact low dash sits cleanly behind cowlZ and below hoodTop so hood, wipers & 4 pods stay clearly visible
    const dashTopY = hoodTop - 0.015;
    this.wheelX = spec.width * 0.168; // ~ +0.29m (driver left seat)
    this.wheelY = dashTopY - 0.01;
    this.wheelZ = cowlZ - 0.43;

    // Driver 0.5x POV eye inside cabin: cleanly behind wheel, slightly left-of-center looking across road centerline
    this.eyeLocal.set(this.wheelX - 0.02, roofTop - 0.23, this.wheelZ - 0.38);

    // Shoulders tucked neatly below-aft so elongated 0.5x sleeves frame lower screen edges
    this.shoulderL = new THREE.Vector3(this.wheelX + 0.25, this.eyeLocal.y - 0.38, this.eyeLocal.z + 0.03);
    this.shoulderR = new THREE.Vector3(this.wheelX - 0.23, this.eyeLocal.y - 0.38, this.eyeLocal.z + 0.03);

    const dashMat = new THREE.MeshStandardMaterial({ color: 0x15181f, roughness: 0.85, metalness: 0.08 });
    const dashPadMat = new THREE.MeshStandardMaterial({ color: 0x1d212a, roughness: 0.78, metalness: 0.1 });
    const trimTealMat = new THREE.MeshStandardMaterial({ color: 0x18a6a4, roughness: 0.45, metalness: 0.15 });
    const trimCoralMat = new THREE.MeshStandardMaterial({ color: 0xe84630, roughness: 0.38, metalness: 0.12 });
    const foamMat = new THREE.MeshStandardMaterial({ color: 0x101318, roughness: 0.92, metalness: 0.02 });
    const cageMetalMat = new THREE.MeshStandardMaterial({ color: 0xdbe2ea, roughness: 0.35, metalness: 0.45 });
    const suedeMat = new THREE.MeshStandardMaterial({ color: 0x17191e, roughness: 0.94, metalness: 0.04 });
    const spokeMat = new THREE.MeshStandardMaterial({ color: 0x2c313b, roughness: 0.35, metalness: 0.6 });
    const sleeveTex = makeSleeveTex();
    const sleeveMat = new THREE.MeshStandardMaterial({ map: sleeveTex, roughness: 0.78, metalness: 0.04 });
    const gloveMat = new THREE.MeshStandardMaterial({ color: 0x181b22, roughness: 0.85, metalness: 0.08 });
    const gloveAccentMat = new THREE.MeshStandardMaterial({ color: 0xe6ecf2, roughness: 0.65 });
    const ventMat = new THREE.MeshStandardMaterial({ map: makeVentTex(), roughness: 0.65, metalness: 0.2 });
    const mirrorGlassMat = new THREE.MeshStandardMaterial({
      map: makeMirrorTex(),
      roughness: 0.08,
      metalness: 0.65,
      emissive: new THREE.Color(0x28303b),
      emissiveIntensity: 0.35,
    });
    this.disposables.push(
      dashMat,
      dashPadMat,
      trimTealMat,
      trimCoralMat,
      foamMat,
      cageMetalMat,
      suedeMat,
      spokeMat,
      sleeveTex,
      sleeveMat,
      gloveMat,
      gloveAccentMat,
      ventMat,
      mirrorGlassMat,
    );

    const track = <T extends { dispose(): void }>(x: T): T => {
      this.disposables.push(x);
      return x;
    };

    /* ── 1. Sleek Low-Profile Dashboard, Cyan Accent Strip, Center Console, Kill-Switch & Vents ── */
    // Upper cowl deck stays forward of cowlZ - 0.21 so gauges & console never clip inside
    const mainDashGeo = track(new THREE.BoxGeometry(spec.width * 0.92, 0.1, 0.24));
    const mainDash = new THREE.Mesh(mainDashGeo, dashMat);
    mainDash.position.set(0, dashTopY - 0.05, cowlZ - 0.09);
    this.group.add(mainDash);

    // Lower dash face ending cleanly at cowlZ - 0.27 (gauges/switches sit proud at -0.28..-0.31)
    const lowerDashGeo = track(new THREE.BoxGeometry(spec.width * 0.9, 0.18, 0.12));
    const lowerDash = new THREE.Mesh(lowerDashGeo, dashPadMat);
    lowerDash.position.set(0, dashTopY - 0.155, cowlZ - 0.21);
    this.group.add(lowerDash);

    // Thin top brow *above* gauges without blocking screen
    const browGeo = track(new THREE.BoxGeometry(0.26, 0.014, 0.08));
    const brow = new THREE.Mesh(browGeo, dashPadMat);
    brow.position.set(this.wheelX, this.wheelY + 0.112, cowlZ - 0.255);
    this.group.add(brow);

    // Interior dark door panels + interior red side-mirror mount peek
    const doorCardGeo = track(new THREE.BoxGeometry(0.06, 0.28, 0.95));
    for (const side of [1, -1]) {
      const card = new THREE.Mesh(doorCardGeo, dashMat);
      card.position.set(side * (hw * 0.91), belt - 0.12, cowlZ - 0.45);
      this.group.add(card);
    }

    // Crisp horizontal cyan trim line cleanly proud of dash face
    const cyanStripGeo = track(new THREE.BoxGeometry(spec.width * 0.88, 0.007, 0.008));
    const cyanStrip = new THREE.Mesh(cyanStripGeo, trimTealMat);
    cyanStrip.position.set(0, dashTopY - 0.068, cowlZ - 0.274);
    this.group.add(cyanStrip);

    // Round slatted air vents cleanly ahead of lowerDash face
    const ventGeo = track(new THREE.CircleGeometry(0.04, 18));
    ventGeo.rotateY(Math.PI);
    for (const vx of [this.wheelX + 0.3, -0.21, -hw * 0.65]) {
      const vent = new THREE.Mesh(ventGeo, ventMat);
      vent.position.set(vx, dashTopY - 0.12, cowlZ - 0.274);
      this.group.add(vent);
    }

    // Diagonal teal & coral console racing stripes next to center console
    const diagStripeGeo = track(new THREE.BoxGeometry(0.011, 0.13, 0.008));
    const diagTeal = new THREE.Mesh(diagStripeGeo, trimTealMat);
    diagTeal.position.set(-0.135, dashTopY - 0.135, cowlZ - 0.275);
    diagTeal.rotation.z = 0.48;
    const diagCoral = new THREE.Mesh(diagStripeGeo, trimCoralMat);
    diagCoral.position.set(-0.151, dashTopY - 0.135, cowlZ - 0.275);
    diagCoral.rotation.z = 0.48;
    this.group.add(diagTeal, diagCoral);

    // Big red mushroom kill-switch + 3 silver toggle switches on center switch console
    const killBaseGeo = track(new THREE.CylinderGeometry(0.026, 0.028, 0.014, 16));
    killBaseGeo.rotateX(Math.PI / 2);
    const killBtnGeo = track(new THREE.CylinderGeometry(0.021, 0.023, 0.024, 16));
    killBtnGeo.rotateX(Math.PI / 2);
    const killBase = new THREE.Mesh(killBaseGeo, dashMat);
    killBase.position.set(0.02, dashTopY - 0.125, cowlZ - 0.278);
    const killBtn = new THREE.Mesh(killBtnGeo, trimCoralMat);
    killBtn.position.set(0.02, dashTopY - 0.125, cowlZ - 0.29);
    this.group.add(killBase, killBtn);

    const toggleGeo = track(new THREE.CylinderGeometry(0.0035, 0.0035, 0.022, 8));
    const toggleBaseGeo = track(new THREE.CylinderGeometry(0.009, 0.009, 0.01, 10));
    toggleBaseGeo.rotateX(Math.PI / 2);
    for (let t = 0; t < 3; t++) {
      const tx = -0.032 - t * 0.028;
      const tb = new THREE.Mesh(toggleBaseGeo, spokeMat);
      tb.position.set(tx, dashTopY - 0.125, cowlZ - 0.278);
      const ts = new THREE.Mesh(toggleGeo, cageMetalMat);
      ts.position.set(tx, dashTopY - 0.12, cowlZ - 0.288);
      ts.rotation.x = -0.6;
      this.group.add(tb, ts);
    }

    /* ── 2. Clear Unobstructed Instrument Cluster & 10-LED Shift Light Bar ── */
    this.clusterCanvas = document.createElement('canvas');
    this.clusterCanvas.width = 256;
    this.clusterCanvas.height = 128;
    this.clusterCtx = this.clusterCanvas.getContext('2d') as CanvasRenderingContext2D;
    this.clusterTex = track(new THREE.CanvasTexture(this.clusterCanvas));
    this.clusterTex.colorSpace = THREE.SRGBColorSpace;

    const screenGeo = track(new THREE.PlaneGeometry(0.24, 0.105));
    screenGeo.rotateY(Math.PI);
    const screenMat = track(new THREE.MeshBasicMaterial({ map: this.clusterTex }));
    const screenMesh = new THREE.Mesh(screenGeo, screenMat);
    // Cleanly ahead of lowerDash face (cowlZ - 0.27), centered inside upper wheel opening so all 10 LEDs + gear + speed show cleanly
    screenMesh.position.set(this.wheelX, this.wheelY + 0.02, cowlZ - 0.285);
    this.group.add(screenMesh);

    // 10-LED shift light bar sitting cleanly below top wheel arc
    const ledGeo = track(new THREE.BoxGeometry(0.014, 0.011, 0.008));
    for (let i = 0; i < 10; i++) {
      const baseHex = i < 5 ? 0x1df268 : i < 8 ? 0xf8d228 : 0xff2c1c;
      const mat = track(
        new THREE.MeshStandardMaterial({
          color: baseHex,
          emissive: new THREE.Color(baseHex),
          emissiveIntensity: 0.15,
          roughness: 0.2,
        }),
      );
      const led = new THREE.Mesh(ledGeo, mat);
      led.position.set(this.wheelX + (4.5 - i) * 0.019, this.wheelY + 0.074, cowlZ - 0.288);
      this.group.add(led);
      this.ledMats.push(mat);
    }

    /* ── 3. Deep-Dish 3-Spoke Suede Steering Wheel + 12h Red Marker + Buttons ── */
    const wheelMount = new THREE.Group();
    wheelMount.position.set(this.wheelX, this.wheelY, this.wheelZ);
    wheelMount.rotation.x = 0.22;
    this.group.add(wheelMount);

    const colGeo = track(new THREE.CylinderGeometry(0.032, 0.04, 0.18, 12));
    colGeo.rotateX(Math.PI / 2);
    const colMesh = new THREE.Mesh(colGeo, dashMat);
    colMesh.position.set(0, 0, 0.09);
    wheelMount.add(colMesh);
    wheelMount.add(this.wheelSpin);

    const wR = 0.152;
    const rimGeo = track(new THREE.TorusGeometry(wR, 0.019, 14, 32));
    const rimMesh = new THREE.Mesh(rimGeo, suedeMat);
    this.wheelSpin.add(rimMesh);

    const topBandGeo = track(new THREE.TorusGeometry(wR, 0.0205, 10, 12, 0.18));
    const topBand = new THREE.Mesh(topBandGeo, trimCoralMat);
    topBand.rotation.z = Math.PI * 0.5 - 0.09;
    this.wheelSpin.add(topBand);

    // 3 sculpted spokes + dish hub facing driver (-Z side of wheel)
    const spokeHGeo = track(new THREE.BoxGeometry(wR * 1.84, 0.034, 0.011));
    const spokeH = new THREE.Mesh(spokeHGeo, spokeMat);
    spokeH.position.z = 0.015;
    const spokeVGeo = track(new THREE.BoxGeometry(0.038, wR * 0.9, 0.011));
    const spokeV = new THREE.Mesh(spokeVGeo, spokeMat);
    spokeV.position.set(0, -wR * 0.45, 0.015);
    const hubCapGeo = track(new THREE.CylinderGeometry(0.044, 0.048, 0.026, 18));
    hubCapGeo.rotateX(Math.PI / 2);
    const hubCap = new THREE.Mesh(hubCapGeo, dashMat);
    hubCap.position.z = 0.01;
    this.wheelSpin.add(spokeH, spokeV, hubCap);

    // /// logo tri-stripe on center horn cap facing driver (-Z)
    const hornBarGeo = track(new THREE.BoxGeometry(0.0055, 0.02, 0.004));
    for (const [hx, m] of [
      [0.009, trimTealMat],
      [0, cageMetalMat],
      [-0.009, trimCoralMat],
    ] as const) {
      const bar = new THREE.Mesh(hornBarGeo, m);
      bar.position.set(hx, 0, -0.005);
      bar.rotation.z = 0.25;
      this.wheelSpin.add(bar);
    }

    // Small thumb buttons on spokes (coral upper right, cyan lower left)
    const thumbBtnGeo = track(new THREE.CylinderGeometry(0.01, 0.01, 0.01, 10));
    thumbBtnGeo.rotateX(Math.PI / 2);
    const btnR = new THREE.Mesh(thumbBtnGeo, trimCoralMat);
    btnR.position.set(-0.068, 0.012, 0.006);
    const btnL = new THREE.Mesh(thumbBtnGeo, trimTealMat);
    btnL.position.set(0.068, -0.012, 0.006);
    this.wheelSpin.add(btnR, btnL);

    // Natural 9:30 & 2:30 grip targets on wheel rim
    this.gripL.position.set(wR * 0.98, 0.035, -0.006);
    this.gripR.position.set(-wR * 0.98, 0.035, -0.006);
    this.wheelSpin.add(this.gripL, this.gripR);

    /* ── 4. Slim Articulated Sleeved Forearms & Racing Gloves ── */
    const cylUpper = track(new THREE.CylinderGeometry(0.04, 0.036, 1, 12));
    const cylFore = track(new THREE.CylinderGeometry(0.027, 0.037, 1, 12));
    this.upperArmL = new THREE.Mesh(cylUpper, sleeveMat);
    this.foreArmL = new THREE.Mesh(cylFore, sleeveMat);
    this.upperArmR = new THREE.Mesh(cylUpper, sleeveMat);
    this.foreArmR = new THREE.Mesh(cylFore, sleeveMat);

    const makeGlove = (): THREE.Group => {
      const g = new THREE.Group();
      const palm = new THREE.Mesh(track(new THREE.BoxGeometry(0.056, 0.044, 0.072)), gloveMat);
      const cuff = new THREE.Mesh(track(new THREE.CylinderGeometry(0.031, 0.03, 0.04, 10)), gloveMat);
      cuff.rotation.x = Math.PI / 2;
      cuff.position.z = -0.042;
      const stripe = new THREE.Mesh(track(new THREE.BoxGeometry(0.052, 0.012, 0.042)), gloveAccentMat);
      stripe.position.y = 0.02;
      const strap = new THREE.Mesh(track(new THREE.BoxGeometry(0.06, 0.011, 0.015)), trimCoralMat);
      strap.position.set(0, 0.021, -0.036);
      g.add(palm, cuff, stripe, strap);
      return g;
    };
    this.gloveL = makeGlove();
    this.gloveR = makeGlove();
    this.group.add(this.upperArmL, this.foreArmL, this.gloveL, this.upperArmR, this.foreArmR, this.gloveR);

    /* ── 5. Rollcage A-Pillar Tubes, Padded Foam, Header, Wipers & Rearview Mirror ── */
    const tubeGeo = track(new THREE.CylinderGeometry(0.022, 0.022, 1, 10));
    const padGeo = track(new THREE.CylinderGeometry(0.032, 0.032, 1, 10));
    const bandGeo = track(new THREE.CylinderGeometry(0.025, 0.025, 0.034, 10));

    const lA0 = new THREE.Vector3(hw * 0.87, dashTopY - 0.02, cowlZ - 0.08);
    const lA1 = new THREE.Vector3(hw * 0.74, roofTop - 0.04, roofFZ - 0.02);
    const lA = new THREE.Mesh(padGeo, foamMat);
    placeSpan(lA, lA0, lA1);
    this.group.add(lA);

    const rA0 = new THREE.Vector3(-hw * 0.87, dashTopY - 0.02, cowlZ - 0.08);
    const rA1 = new THREE.Vector3(-hw * 0.74, roofTop - 0.04, roofFZ - 0.02);
    const rOuter = new THREE.Mesh(padGeo, foamMat);
    placeSpan(rOuter, rA0, rA1);
    this.group.add(rOuter);

    // Right A-pillar diagonal rollcage bar framed clearly in driver windshield right corner
    const rDiag0 = new THREE.Vector3(-hw * 0.44, dashTopY - 0.01, cowlZ - 0.14);
    const rDiag1 = new THREE.Vector3(-hw * 0.68, dashTopY + 0.26, cowlZ - 0.32);
    const rDiag = new THREE.Mesh(tubeGeo, foamMat);
    placeSpan(rDiag, rDiag0, rDiag1);
    this.group.add(rDiag);
    for (const [frac, mat] of [
      [0.32, cageMetalMat],
      [0.44, trimTealMat],
      [0.56, cageMetalMat],
    ] as const) {
      const b = new THREE.Mesh(bandGeo, mat);
      b.position.lerpVectors(rDiag0, rDiag1, frac);
      b.quaternion.copy(rDiag.quaternion);
      this.group.add(b);
    }

    const headerGeo = track(new THREE.BoxGeometry(hw * 1.56, 0.09, 0.16));
    const header = new THREE.Mesh(headerGeo, foamMat);
    header.position.set(0, roofTop - 0.02, roofFZ - 0.04);
    this.group.add(header);

    // Top-right-center oval rearview mirror positioned clearly inside upper driver FOV (landscape + portrait)
    const stalkGeo = track(new THREE.CylinderGeometry(0.007, 0.007, 0.12, 8));
    const stalk = new THREE.Mesh(stalkGeo, dashMat);
    stalk.position.set(-0.08, roofTop - 0.12, roofFZ - 0.02);
    const mirrorCaseGeo = track(new THREE.BoxGeometry(0.21, 0.06, 0.022));
    const mirrorCase = new THREE.Mesh(mirrorCaseGeo, dashMat);
    mirrorCase.position.set(-0.08, roofTop - 0.175, roofFZ - 0.035);
    const mirrorGlassGeo = track(new THREE.PlaneGeometry(0.19, 0.046));
    mirrorGlassGeo.rotateY(Math.PI);
    const mirrorGlass = new THREE.Mesh(mirrorGlassGeo, mirrorGlassMat);
    mirrorGlass.position.set(-0.08, roofTop - 0.175, roofFZ - 0.047);
    this.group.add(stalk, mirrorCase, mirrorGlass);

    // Twin black windshield wipers along cowl edge
    const wiperGeo = track(new THREE.BoxGeometry(0.46, 0.012, 0.018));
    const hoodCowlY = hoodTop + 0.025;
    const w1 = new THREE.Mesh(wiperGeo, dashMat);
    w1.position.set(0.22, hoodCowlY, cowlZ + 0.05);
    w1.rotation.z = -0.05;
    w1.rotation.y = 0.04;
    const w2 = new THREE.Mesh(wiperGeo, dashMat);
    w2.position.set(-0.24, hoodCowlY + 0.008, cowlZ + 0.06);
    w2.rotation.z = 0.05;
    w2.rotation.y = -0.04;
    this.group.add(w1, w2);

    this.drawCluster(4, 118, 0.72);
  }

  private drawCluster(gear: number, kmh: number, rpmRatio: number): void {
    const key = `${gear}|${kmh}|${Math.round(rpmRatio * 40)}`;
    if (key === this.clusterKey) return;
    this.clusterKey = key;

    const g = this.clusterCtx;
    g.fillStyle = '#0c0f14';
    g.fillRect(0, 0, 256, 128);
    g.strokeStyle = '#252b36';
    g.lineWidth = 4;
    g.strokeRect(4, 4, 248, 120);

    const drawMiniDial = (cx: number, cy: number, r: number, val: number, accent: string, label: string): void => {
      g.fillStyle = '#12161e';
      g.beginPath();
      g.arc(cx, cy, r, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = '#384152';
      g.lineWidth = 3;
      g.stroke();

      const a0 = Math.PI * 0.75;
      const a1 = Math.PI * 2.25;
      for (let i = 0; i <= 8; i++) {
        const a = a0 + (a1 - a0) * (i / 8);
        g.strokeStyle = i >= 6 ? '#e84630' : '#8aa0b8';
        g.lineWidth = 2;
        g.beginPath();
        g.moveTo(cx + Math.cos(a) * (r - 8), cy + Math.sin(a) * (r - 8));
        g.lineTo(cx + Math.cos(a) * (r - 3), cy + Math.sin(a) * (r - 3));
        g.stroke();
      }
      const an = a0 + (a1 - a0) * clamp(val, 0, 1);
      g.strokeStyle = accent;
      g.lineWidth = 3;
      g.beginPath();
      g.moveTo(cx, cy);
      g.lineTo(cx + Math.cos(an) * (r - 7), cy + Math.sin(an) * (r - 7));
      g.stroke();

      g.fillStyle = '#8b99ab';
      g.font = '700 10px sans-serif';
      g.textAlign = 'center';
      g.fillText(label, cx, cy + r * 0.65);
    };

    drawMiniDial(50, 74, 34, clamp(kmh / 180, 0, 1), '#18a6a4', 'SPD');
    drawMiniDial(206, 74, 34, clamp(rpmRatio, 0, 1), '#e84630', 'RPM');

    g.fillStyle = '#ffffff';
    g.font = 'italic 900 72px "DIN Condensed", "Arial Narrow", Impact, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const gTxt = gear > 0 ? String(gear) : gear === 0 ? 'N' : 'R';
    g.fillText(gTxt, 128, 66);

    g.fillStyle = '#7ad7d4';
    g.font = '700 16px monospace';
    g.fillText(String(kmh).padStart(3, '0'), 128, 110);

    this.clusterTex.needsUpdate = true;
  }

  setVisible(on: boolean): void {
    this.group.visible = on;
  }

  update(car: CarState, dt: number): void {
    if (!this.group.visible) return;
    const eng = car.engine;
    const rpmRatio = clamp(eng.rpm / Math.max(1000, eng.maxRpm), 0, 1.05);
    const kmh = Math.round(car.speedAbs * 3.6);
    this.drawCluster(eng.gear, kmh, rpmRatio);

    const litCount = Math.round(clamp((rpmRatio - 0.5) / 0.46, 0, 1) * 10);
    for (let i = 0; i < 10; i++) {
      this.ledMats[i].emissiveIntensity = i < litCount ? 2.4 : 0.12;
    }

    // Visual wheel rotation clamped cleanly so hands frame clusters and turn dramatically without clipping camera
    const targetWheelRot = clamp(-(car.wheels[0]?.steerAngle ?? 0) * 2.6, -0.95, 0.95);
    this.steerSmooth += (targetWheelRot - this.steerSmooth) * Math.min(1, (dt || 0.016) * 16);
    this.wheelSpin.rotation.z = this.steerSmooth;

    this.group.updateMatrixWorld(true);
    const invRig = _invRig.copy(this.group.matrixWorld).invert();

    const solveArm = (
      gripObj: THREE.Object3D,
      shoulder: THREE.Vector3,
      upper: THREE.Mesh,
      fore: THREE.Mesh,
      glove: THREE.Group,
      sideSign: number,
    ): void => {
      _grip.setFromMatrixPosition(gripObj.matrixWorld).applyMatrix4(invRig);
      _elbow.lerpVectors(shoulder, _grip, 0.42);
      _elbow.x += sideSign * 0.075;
      _elbow.y -= 0.13;

      placeSpan(upper, shoulder, _elbow, 1);
      placeSpan(fore, _elbow, _grip, 1);
      glove.position.copy(_grip);
      _look.copy(_grip).sub(_elbow).normalize();
      _qTmp.setFromUnitVectors(_fwdZ, _look);
      glove.quaternion.copy(_qTmp);
    };

    solveArm(this.gripL, this.shoulderL, this.upperArmL, this.foreArmL, this.gloveL, 1);
    solveArm(this.gripR, this.shoulderR, this.upperArmR, this.foreArmR, this.gloveR, -1);
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose();
  }
}

const _invRig = new THREE.Matrix4();
const _grip = new THREE.Vector3();
const _elbow = new THREE.Vector3();
const _look = new THREE.Vector3();
const _qTmp = new THREE.Quaternion();
const _fwdZ = new THREE.Vector3(0, 0, 1);
