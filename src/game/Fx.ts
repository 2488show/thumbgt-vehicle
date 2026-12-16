/**
 * Effects in comic-book language. Nothing here is a soft particle: tyre smoke is ink-outlined puffs that pop and
 * shrink, speed is drawn as flickering lines at the edge of the page, a hit is a star and a word.
 * Everything is driven by what the physics reports (wheel slip, surface, slipstream, impacts).
 */
import * as THREE from 'three';
import type { TrackSpline } from '../core/track/TrackSpline';
import type { CarState, World } from '../core/types';
import { INK } from './toon';

const CELLS = 4;
const CELL_PX = 128;
export const SPRITE = { smokeA: 0, smokeB: 1, dust: 2, star: 3, flame: 4, bang: 5, swish: 6, clang: 7, pop: 8, hiss: 9, spark: 10 } as const;

const drawAtlas = (): HTMLCanvasElement => {
  const cv = document.createElement('canvas');
  cv.width = CELLS * CELL_PX;
  cv.height = CELLS * CELL_PX;
  const g = cv.getContext('2d') as CanvasRenderingContext2D;
  const ink = '#1a1420';
  const cell = (i: number, fn: (cx: number, cy: number) => void): void => {
    const x = (i % CELLS) * CELL_PX;
    const y = Math.floor(i / CELLS) * CELL_PX;
    g.save();
    g.translate(x, y);
    g.beginPath();
    g.rect(0, 0, CELL_PX, CELL_PX);
    g.clip();
    fn(CELL_PX / 2, CELL_PX / 2);
    g.restore();
  };
  const puff = (fill: string, shade: string, seed: number): ((cx: number, cy: number) => void) => (cx, cy) => {
    // A cloud is a ring of overlapping circles, outlined once.
    const lobes = 7;
    const pts: [number, number, number][] = [];
    for (let k = 0; k < lobes; k++) {
      const a = (k / lobes) * Math.PI * 2 + seed;
      const r = 20 + ((k * 7 + seed * 13) % 5) * 2.2;
      pts.push([cx + Math.cos(a) * 26, cy + Math.sin(a) * 24, r]);
    }
    g.fillStyle = ink;
    for (const [x, y, r] of pts) {
      g.beginPath();
      g.arc(x, y, r + 5, 0, Math.PI * 2);
      g.fill();
    }
    g.beginPath();
    g.arc(cx, cy, 34, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = fill;
    for (const [x, y, r] of pts) {
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      g.fill();
    }
    g.beginPath();
    g.arc(cx, cy, 30, 0, Math.PI * 2);
    g.fill();
    // Shadow crescents on the lower lobes.
    g.fillStyle = shade;
    for (const [x, y, r] of pts) {
      if (y < cy + 4) continue;
      g.beginPath();
      g.arc(x, y + 3, r * 0.82, 0.15 * Math.PI, 0.85 * Math.PI);
      g.fill();
    }
    g.strokeStyle = ink;
    g.lineWidth = 3;
    g.beginPath();
    g.arc(cx - 8, cy - 6, 13, Math.PI * 1.05, Math.PI * 1.7);
    g.stroke();
  };
  cell(SPRITE.smokeA, puff('#fff6e6', '#e4cfc6', 0.3));
  cell(SPRITE.smokeB, puff('#fff6e6', '#e4cfc6', 1.9));
  cell(SPRITE.dust, puff('#d9b98a', '#a98a62', 0.9));
  cell(SPRITE.star, (cx, cy) => {
    const spike = (rOut: number, rIn: number, n: number, fill: string): void => {
      g.beginPath();
      for (let k = 0; k < n * 2; k++) {
        const a = (k / (n * 2)) * Math.PI * 2 - Math.PI / 2;
        const r = k % 2 === 0 ? rOut * (k % 4 === 0 ? 1 : 0.8) : rIn;
        g.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
      }
      g.closePath();
      g.fillStyle = fill;
      g.fill();
    };
    spike(60, 30, 10, ink);
    spike(52, 30, 10, '#ffc65a');
    spike(34, 16, 10, '#fff6e6');
  });
  cell(SPRITE.flame, (cx, cy) => {
    const tear = (s: number, fill: string): void => {
      g.beginPath();
      g.moveTo(cx - 40 * s, cy);
      g.quadraticCurveTo(cx - 10 * s, cy - 30 * s, cx + 52 * s, cy);
      g.quadraticCurveTo(cx - 10 * s, cy + 30 * s, cx - 40 * s, cy);
      g.fillStyle = fill;
      g.fill();
    };
    tear(1.12, ink);
    tear(1, '#ff5a36');
    tear(0.66, '#ffc65a');
    tear(0.36, '#fff6e6');
  });
  const word = (text: string, fill: string, size: number, rot: number): ((cx: number, cy: number) => void) => (cx, cy) => {
    g.translate(cx, cy);
    g.rotate(rot);
    g.font = `900 ${size}px "PingFang SC","HarmonyOS Sans SC","Noto Sans SC","Microsoft YaHei","Heiti SC",sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    g.strokeStyle = ink;
    g.lineWidth = 14;
    g.strokeText(text, 3, 4);
    g.strokeText(text, 0, 0);
    g.fillStyle = fill;
    g.fillText(text, 0, 0);
  };
  cell(SPRITE.bang, word('砰!', '#ff5a36', 62, -0.16));
  cell(SPRITE.swish, word('唰!', '#fff6e6', 62, -0.2));
  cell(SPRITE.clang, word('哐!', '#ffc65a', 62, 0.12));
  cell(SPRITE.pop, word('啪!', '#ffc65a', 58, -0.1));
  cell(SPRITE.hiss, word('嘶—', '#bfe9e4', 50, -0.12));
  cell(SPRITE.spark, (cx, cy) => {
    g.strokeStyle = ink;
    g.lineCap = 'round';
    g.lineWidth = 16;
    g.beginPath();
    g.moveTo(cx - 44, cy);
    g.lineTo(cx + 44, cy);
    g.stroke();
    g.strokeStyle = '#fff6e6';
    g.lineWidth = 8;
    g.stroke();
  });
  return cv;
};

interface Particle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  size0: number;
  size1: number;
  rot: number;
  spin: number;
  cell: number;
  r: number;
  g: number;
  b: number;
  /** Fraction of life at which it is biggest; it pops out fast and shrinks away. */
  peak: number;
}

const MAX_P = 360;
const MAX_SKID = 2600;

export class Fx {
  readonly group = new THREE.Group();
  /** 0..1 camera shake requested by impacts; the camera reads and decays it. */
  shake = 0;

  private readonly parts: Particle[] = [];
  private readonly pGeo: THREE.InstancedBufferGeometry;
  private readonly pMat: THREE.ShaderMaterial;
  private readonly iPos: THREE.InstancedBufferAttribute;
  private readonly iData: THREE.InstancedBufferAttribute;
  private readonly iTint: THREE.InstancedBufferAttribute;
  private readonly atlas: THREE.CanvasTexture;

  private readonly skidGeo: THREE.BufferGeometry;
  private readonly skidPos: Float32Array;
  private readonly skidMat: THREE.MeshBasicMaterial;
  private skidHead = 0;
  private skidCount = 0;
  private readonly lastSkid = new Map<number, { x: number; y: number; z: number; lx: number; lz: number; on: boolean }>();

  private readonly lines: THREE.Mesh;
  private readonly linesMat: THREE.ShaderMaterial;
  private readonly towGeo: THREE.BufferGeometry;
  private readonly towMat: THREE.MeshBasicMaterial;
  private readonly tows: THREE.Mesh[] = [];
  private readonly emitAcc = new Float32Array(64 * 4);
  private readonly driftOn = new Uint8Array(64);
  private clock = 0;
  private quality = 1;

  constructor() {
    this.atlas = new THREE.CanvasTexture(drawAtlas());
    this.atlas.colorSpace = THREE.SRGBColorSpace;
    this.atlas.anisotropy = 2;
    const quad = new THREE.PlaneGeometry(1, 1);
    this.pGeo = new THREE.InstancedBufferGeometry();
    this.pGeo.setAttribute('position', quad.getAttribute('position'));
    this.pGeo.setAttribute('uv', quad.getAttribute('uv'));
    this.pGeo.setIndex(quad.getIndex());
    this.iPos = new THREE.InstancedBufferAttribute(new Float32Array(MAX_P * 3), 3);
    this.iData = new THREE.InstancedBufferAttribute(new Float32Array(MAX_P * 3), 3);
    this.iTint = new THREE.InstancedBufferAttribute(new Float32Array(MAX_P * 3), 3);
    for (const a of [this.iPos, this.iData, this.iTint]) a.setUsage(THREE.DynamicDrawUsage);
    this.pGeo.setAttribute('iPos', this.iPos);
    this.pGeo.setAttribute('iData', this.iData);
    this.pGeo.setAttribute('iTint', this.iTint);
    this.pGeo.instanceCount = 0;
    this.pMat = new THREE.ShaderMaterial({
      uniforms: { map: { value: this.atlas } },
      vertexShader: /* glsl */ `
        attribute vec3 iPos; attribute vec3 iData; attribute vec3 iTint;
        varying vec2 vUv; varying vec3 vTint;
        void main(){
          float cs = cos(iData.y); float sn = sin(iData.y);
          vec2 p = vec2(position.x * cs - position.y * sn, position.x * sn + position.y * cs) * iData.x;
          vec4 mv = viewMatrix * vec4(iPos, 1.0);
          mv.xy += p;
          gl_Position = projectionMatrix * mv;
          float cx = mod(iData.z, ${CELLS}.0); float cy = floor(iData.z / ${CELLS}.0);
          vUv = (vec2(cx, ${CELLS - 1}.0 - cy) + uv) / ${CELLS}.0;
          vTint = iTint;
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D map; varying vec2 vUv; varying vec3 vTint;
        void main(){
          vec4 t = texture2D(map, vUv);
          if (t.a < 0.5) discard;
          gl_FragColor = vec4(t.rgb * vTint, 1.0);
          #include <colorspace_fragment>
        }`,
    });
    const pMesh = new THREE.Mesh(this.pGeo, this.pMat);
    pMesh.frustumCulled = false;
    pMesh.renderOrder = 5;
    this.group.add(pMesh);
    quad.dispose();

    this.skidPos = new Float32Array(MAX_SKID * 18);
    this.skidGeo = new THREE.BufferGeometry();
    this.skidGeo.setAttribute('position', new THREE.BufferAttribute(this.skidPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.skidGeo.setDrawRange(0, 0);
    this.skidMat = new THREE.MeshBasicMaterial({ color: INK, transparent: true, opacity: 0.6, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    const skid = new THREE.Mesh(this.skidGeo, this.skidMat);
    skid.frustumCulled = false;
    skid.renderOrder = 1;
    this.group.add(skid);

    // Speed lines: wedges at the edge of the frame that jump twelve times a second, like drawn animation.
    this.linesMat = new THREE.ShaderMaterial({
      transparent: true,
      depthTest: false,
      depthWrite: false,
      uniforms: { amount: { value: 0 }, tick: { value: 0 }, aspect: { value: 1 }, tint: { value: new THREE.Color(0xffffff) }, centre: { value: new THREE.Vector2(0.5, 0.42) } },
      vertexShader: /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform float amount; uniform float tick; uniform float aspect; uniform vec3 tint; uniform vec2 centre; varying vec2 vUv;
        float hash(float n){ return fract(sin(n * 91.3458) * 47453.5453); }
        void main(){
          vec2 p = vUv - centre; p.x *= aspect;
          float r = length(p);
          float a = atan(p.y, p.x);
          float n = 150.0;
          float id = floor((a + 3.14159) / 6.28318 * n);
          float h = hash(id + tick * 17.0);
          float h2 = hash(id * 1.7 + tick * 5.0 + 3.0);
          float f = fract((a + 3.14159) / 6.28318 * n);
          float on = step(1.0 - amount * 0.42, h);
          float start = mix(0.62, 0.3, amount) + h2 * 0.22;
          float wedge = on * smoothstep(start, start + 0.02, r) * (1.0 - abs(f - 0.5) * 2.0 * mix(1.6, 0.9, clamp((r - start) * 2.5, 0.0, 1.0)));
          float alpha = clamp(wedge * 3.0, 0.0, 1.0) * step(0.02, amount);
          vec3 col = h2 > 0.34 ? tint : vec3(0.10, 0.08, 0.125);
          gl_FragColor = vec4(col, alpha * 0.9);
          #include <colorspace_fragment>
        }`,
    });
    this.lines = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.linesMat);
    this.lines.frustumCulled = false;
    this.lines.renderOrder = 1000;
    this.group.add(this.lines);

    // Air lines trailing a car at speed: where the tow is.
    const tp: number[] = [];
    const streak = (x: number, y: number, len: number, w: number): void => {
      tp.push(x - w, y, 0, x + w, y, 0, x + w * 0.2, y, -len, x - w, y, 0, x + w * 0.2, y, -len, x - w * 0.2, y, -len);
    };
    streak(-0.62, 0.55, 1, 0.045);
    streak(0.62, 0.55, 0.86, 0.045);
    streak(-0.3, 1.02, 0.7, 0.035);
    streak(0.34, 0.98, 0.94, 0.035);
    streak(0, 0.3, 0.6, 0.04);
    this.towGeo = new THREE.BufferGeometry();
    this.towGeo.setAttribute('position', new THREE.Float32BufferAttribute(tp, 3));
    this.towMat = new THREE.MeshBasicMaterial({ color: 0xfff6e6, transparent: true, opacity: 0.75, side: THREE.DoubleSide, depthWrite: false });
  }

  setQuality(q: number): void {
    this.quality = q;
  }

  /** New race: forget everything drawn so far. */
  reset(carCount: number): void {
    this.parts.length = 0;
    this.pGeo.instanceCount = 0;
    this.skidHead = 0;
    this.skidCount = 0;
    this.skidGeo.setDrawRange(0, 0);
    this.lastSkid.clear();
    this.emitAcc.fill(0);
    this.driftOn.fill(0);
    for (const t of this.tows) this.group.remove(t);
    this.tows.length = 0;
    for (let i = 0; i < carCount; i++) {
      const m = new THREE.Mesh(this.towGeo, this.towMat);
      m.visible = false;
      m.frustumCulled = false;
      m.renderOrder = 4;
      this.group.add(m);
      this.tows.push(m);
    }
  }

  spawn(cell: number, x: number, y: number, z: number, vx: number, vy: number, vz: number, size0: number, size1: number, life: number, tint = 0xffffff, peak = 0.25, spin = 0): void {
    if (this.parts.length >= MAX_P) this.parts.shift();
    const c = _col.setHex(tint);
    this.parts.push({ x, y, z, vx, vy, vz, age: 0, life, size0, size1, rot: (Math.random() - 0.5) * 0.6, spin, cell, r: c.r, g: c.g, b: c.b, peak });
  }

  /** A hit: a star where it happened and the sound of it written above. */
  impact(point: THREE.Vector3, strength: number, wall: boolean): void {
    const s = Math.min(1, strength);
    this.spawn(SPRITE.star, point.x, point.y + 0.5, point.z, 0, 0.4, 0, 0.8, 1.6 + 1.6 * s, 0.32, 0xffffff, 0.3);
    this.spawn(wall ? SPRITE.clang : SPRITE.bang, point.x, point.y + 1.5 + s, point.z, 0, 1.6, 0, 0.9, 1.7 + 1.3 * s, 0.75, 0xffffff, 0.2);
    for (let k = 0; k < 4; k++) this.spawn(SPRITE.spark, point.x, point.y + 0.4, point.z, (Math.random() - 0.5) * 9, 2 + Math.random() * 4, (Math.random() - 0.5) * 9, 0.5, 0.2, 0.3, 0xffffff, 0.05, 0);
    this.shake = Math.max(this.shake, 0.35 + 0.65 * s);
  }

  /** A word floating up from a place on the car. */
  word(cell: number, p: THREE.Vector3, size = 1.5, life = 0.7, vx = 0, vz = 0): void {
    // (Sized for a camera a few metres behind the car: a word is about as big as a wheel, and it rises clear.)
    this.spawn(cell, p.x, p.y + 1.7, p.z, vx, 1.6, vz, size * 0.22, size * 0.45, life, 0xffffff, 0.2);
  }

  flame(p: THREE.Vector3, vx: number, vz: number): void {
    this.spawn(SPRITE.flame, p.x, p.y, p.z, vx, 0.2, vz, 0.35, 0.95, 0.14, 0xffffff, 0.5);
  }

  update(world: World, track: TrackSpline, camera: THREE.PerspectiveCamera, player: CarState, dt: number, speedFeel: number): void {
    this.clock += dt;
    const cars = world.cars;
    const live = world.race.phase !== 'formation' && world.race.phase !== 'lights' && world.race.phase !== 'idle';

    /* ── what the tyres are doing ── */
    for (const car of cars) {
      const near = car.isPlayer || car.position.distanceToSquared(camera.position) < 70 * 70;
      let rearSlide = 0;
      for (let i = 0; i < 4; i++) {
        const w = car.wheels[i];
        const key = car.id * 4 + i;
        const tarmac = w.surface === 'asphalt' || w.surface === 'kerb' || w.surface === 'pit';
        const slipping = w.contact && car.speedAbs > 4 && (w.slip > 1.12 || w.locked || (i >= 2 && car.engine.handbrake));
        if (i >= 2 && slipping) rearSlide++;
        // Rubber on the road.
        const prev = this.lastSkid.get(key);
        if (slipping && tarmac && near && live) {
          const lx = car.velocity.z;
          const lz = -car.velocity.x;
          const ln = Math.hypot(lx, lz) || 1;
          const cur = { x: w.worldPos.x, y: w.worldPos.y - 0.31, z: w.worldPos.z, lx: (lx / ln) * 0.1, lz: (lz / ln) * 0.1, on: true };
          if (prev && prev.on) {
            const d2 = (cur.x - prev.x) ** 2 + (cur.z - prev.z) ** 2;
            if (d2 > 0.16 && d2 < 100) {
              this.skid(prev, cur, track);
              this.lastSkid.set(key, cur);
            } else if (d2 >= 100) this.lastSkid.set(key, cur);
          } else this.lastSkid.set(key, cur);
        } else if (prev) prev.on = false;
        // Smoke off the tarmac, dust off the verge.
        if (!near || !w.contact || !live) continue;
        let rate = 0;
        let cell: number = SPRITE.smokeA;
        if (tarmac && slipping) rate = Math.min(17, 6 + (w.slip - 1) * 22) * (i >= 2 ? 1 : 0.45);
        else if (!tarmac && car.speedAbs > 6) {
          rate = Math.min(14, car.speedAbs * 0.4);
          cell = SPRITE.dust;
        }
        if (rate <= 0) continue;
        this.emitAcc[key] += rate * dt * this.quality * (car.isPlayer ? 1 : 0.55);
        while (this.emitAcc[key] >= 1) {
          this.emitAcc[key] -= 1;
          const big = cell === SPRITE.dust ? 0.6 : 0.5;
          this.spawn(cell === SPRITE.dust ? SPRITE.dust : Math.random() < 0.5 ? SPRITE.smokeA : SPRITE.smokeB, w.worldPos.x + (Math.random() - 0.5) * 0.3, w.worldPos.y - 0.1, w.worldPos.z + (Math.random() - 0.5) * 0.3, car.velocity.x * 0.1 + (Math.random() - 0.5) * 1.2, 0.4 + Math.random() * 0.6, car.velocity.z * 0.1 + (Math.random() - 0.5) * 1.2, 0.22, big + Math.random() * 0.45, 0.45 + Math.random() * 0.3, 0xffffff, 0.3, (Math.random() - 0.5) * 2);
        }
      }
      // The moment a slide starts gets a word.
      const sliding = rearSlide === 2 && car.speedAbs > 9;
      if (sliding && !this.driftOn[car.id] && near && live) this.word(SPRITE.swish, car.position, car.isPlayer ? 1.7 : 1.3, 0.6, car.velocity.x, car.velocity.z);
      this.driftOn[car.id] = sliding ? 1 : 0;
    }

    /* ── air lines behind fast cars that the player could tuck in behind ── */
    for (let i = 0; i < this.tows.length; i++) {
      const m = this.tows[i];
      const car = cars[i];
      if (!car || car.isPlayer || car.speedAbs < 22 || !live) {
        m.visible = false;
        continue;
      }
      const d = car.position.distanceTo(player.position);
      const behind = player.track.progress < car.track.progress;
      m.visible = behind && d < 75;
      if (!m.visible) continue;
      m.position.copy(car.position);
      m.quaternion.copy(car.quaternion);
      m.translateZ(-2.0);
      // Jumps length on twos.
      const jig = 0.8 + 0.4 * (((Math.floor(this.clock * 12) * 7 + i * 3) % 5) / 4);
      m.scale.set(1, 1, Math.min(34, car.speedAbs * 0.55) * jig);
    }

    /* ── puffs ── */
    let n = 0;
    const P = this.iPos.array as Float32Array;
    const D = this.iData.array as Float32Array;
    const T = this.iTint.array as Float32Array;
    for (let k = this.parts.length - 1; k >= 0; k--) {
      const p = this.parts[k];
      p.age += dt;
      if (p.age >= p.life) {
        this.parts.splice(k, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      const damp = Math.exp(-2.2 * dt);
      p.vx *= damp;
      p.vz *= damp;
      p.rot += p.spin * dt;
    }
    for (const p of this.parts) {
      const f = p.age / p.life;
      // Pop out fast, then shrink to nothing: no fading, this is ink.
      const s = f < p.peak ? p.size0 + (p.size1 - p.size0) * (f / p.peak) : p.size1 * (1 - ((f - p.peak) / (1 - p.peak)) ** 2 * 0.85);
      P[n * 3] = p.x;
      P[n * 3 + 1] = p.y;
      P[n * 3 + 2] = p.z;
      D[n * 3] = s;
      D[n * 3 + 1] = p.rot;
      D[n * 3 + 2] = p.cell;
      T[n * 3] = p.r;
      T[n * 3 + 1] = p.g;
      T[n * 3 + 2] = p.b;
      n++;
    }
    this.pGeo.instanceCount = n;
    this.iPos.needsUpdate = true;
    this.iData.needsUpdate = true;
    this.iTint.needsUpdate = true;

    /* ── speed lines ── */
    const u = this.linesMat.uniforms;
    u.amount.value += (speedFeel - u.amount.value) * Math.min(1, dt * 5);
    u.tick.value = Math.floor(this.clock * 12);
    u.aspect.value = camera.aspect;
    (u.tint.value as THREE.Color).setHex(player.aero.slipstream > 0.05 ? 0xbfe9e4 : 0xfff6e6);
    this.lines.visible = u.amount.value > 0.02;
    if (this.shake > 0) this.shake = Math.max(0, this.shake - dt * 2.4);
  }

  private skid(a: { x: number; y: number; z: number; lx: number; lz: number }, b: { x: number; y: number; z: number; lx: number; lz: number }, _track: TrackSpline): void {
    const o = this.skidHead * 18;
    const P = this.skidPos;
    const put = (k: number, x: number, y: number, z: number): void => {
      P[o + k * 3] = x;
      P[o + k * 3 + 1] = y + 0.03;
      P[o + k * 3 + 2] = z;
    };
    put(0, a.x - a.lx, a.y, a.z - a.lz);
    put(1, a.x + a.lx, a.y, a.z + a.lz);
    put(2, b.x + b.lx, b.y, b.z + b.lz);
    put(3, a.x - a.lx, a.y, a.z - a.lz);
    put(4, b.x + b.lx, b.y, b.z + b.lz);
    put(5, b.x - b.lx, b.y, b.z - b.lz);
    this.skidHead = (this.skidHead + 1) % MAX_SKID;
    this.skidCount = Math.min(MAX_SKID, this.skidCount + 1);
    const attr = this.skidGeo.getAttribute('position') as THREE.BufferAttribute;
    attr.needsUpdate = true;
    this.skidGeo.setDrawRange(0, this.skidCount * 6);
  }

  dispose(): void {
    this.pGeo.dispose();
    this.pMat.dispose();
    this.atlas.dispose();
    this.skidGeo.dispose();
    this.skidMat.dispose();
    this.lines.geometry.dispose();
    this.linesMat.dispose();
    this.towGeo.dispose();
    this.towMat.dispose();
  }
}

const _col = new THREE.Color();
