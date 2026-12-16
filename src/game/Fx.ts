/**
 * Effects in comic-book language. Nothing here is a soft particle: tyre smoke is ink-outlined puffs that pop and
 * shrink, speed is drawn as flickering lines at the edge of the page, a hit is a star and a word.
 * Everything is driven by what the physics reports (wheel slip, surface, slipstream, impacts).
 */
import * as THREE from 'three';
import type { TrackSample, TrackSpline } from '../core/track/TrackSpline';
import type { CarState, World } from '../core/types';
import { INK } from './toon';
import { specOf } from '../core/cars';
import { CAM } from './Camera';

const CELLS = 4;
const CELL_PX = 128;
export const SPRITE = { smokeA: 0, smokeB: 1, dust: 2, star: 3, flame: 4, bang: 5, swish: 6, clang: 7, pop: 8, hiss: 9, spark: 10, stone: 11, snow: 12, snowChunk: 13, thud: 14, rush: 15 } as const;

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
  cell(SPRITE.stone, (cx, cy) => {
    // A chip of gravel: an inked, lumpy pebble.
    const pts = [
      [-30, -8],
      [-12, -28],
      [16, -24],
      [32, -2],
      [20, 24],
      [-8, 28],
      [-28, 14],
    ];
    const path = (sc: number): void => {
      g.beginPath();
      pts.forEach(([x, y], k) => (k ? g.lineTo(cx + x * sc, cy + y * sc) : g.moveTo(cx + x * sc, cy + y * sc)));
      g.closePath();
    };
    path(1.3);
    g.fillStyle = ink;
    g.fill();
    path(1.0);
    g.fillStyle = '#9c8466';
    g.fill();
    g.fillStyle = '#c9b18c';
    g.beginPath();
    g.arc(cx - 6, cy - 8, 9, 0, Math.PI * 2);
    g.fill();
  });
  // Snow spray: a cold white cloud with ice-blue shading, and a chunk of packed snow.
  cell(SPRITE.snow, puff('#f6fbff', '#c9def2', 1.3));
  cell(SPRITE.snowChunk, (cx, cy) => {
    const pts = [
      [-26, -10],
      [-8, -26],
      [18, -20],
      [28, 2],
      [14, 22],
      [-10, 24],
      [-26, 10],
    ];
    const path = (sc: number): void => {
      g.beginPath();
      pts.forEach(([x, y], k) => (k ? g.lineTo(cx + x * sc, cy + y * sc) : g.moveTo(cx + x * sc, cy + y * sc)));
      g.closePath();
    };
    path(1.3);
    g.fillStyle = ink;
    g.fill();
    path(1.0);
    g.fillStyle = '#e4f0fb';
    g.fill();
    g.fillStyle = '#b8d2ea';
    g.beginPath();
    g.arc(cx + 6, cy + 8, 10, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#ffffff';
    g.beginPath();
    g.arc(cx - 7, cy - 8, 8, 0, Math.PI * 2);
    g.fill();
  });
  // [视] Words for a landing and for the push of a boost strip.
  cell(SPRITE.thud, word('咚!', '#ffc65a', 64, 0.12));
  cell(SPRITE.rush, word('冲!', '#7ff3ff', 66, -0.14));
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
  /** Downward pull (m/s²): thrown gravel falls, smoke does not. */
  grav: number;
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
  private readonly skidN: Float32Array;
  private readonly skidMat: THREE.ShaderMaterial;
  private skidHead = 0;
  private skidCount = 0;
  /** Segments laid since the race began: the age of a mark is skidTotal minus its own number. */
  private skidTotal = 0;
  private readonly wheelR = new Map<string, number>();
  // Streaks rushing past at the roadside (near-field motion).
  private readonly streaks: { s: number; lat: number; h: number }[] = [];
  private readonly streakPos: Float32Array;
  private readonly streakGeo: THREE.BufferGeometry;
  private readonly streakMat: THREE.MeshBasicMaterial;
  private readonly streakMesh: THREE.Mesh;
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
  // [视] Jumps: time each car has been off the ground and its last vertical speed in the air.
  private readonly airT = new Float32Array(64);
  private readonly airVy = new Float32Array(64);
  // [视] Boost strip push: 0..1 glow of the effects (decays), when the last one went off, what the engine showed.
  private boostK = 0;
  private boostAt = -99;
  private boostSustain = 0;
  private prevStore = 0;
  private prevPush = 0;
  private boostFlameAcc = 0;
  private player: CarState | null = null;
  /** Where the player's exhaust is, in the car's own frame (learnt from the flames Game asks for). */
  private readonly exhaustLocal = new THREE.Vector3(0, 0.32, -2.1);
  private readonly trailMat: THREE.MeshBasicMaterial;
  private trail: THREE.Mesh | null = null;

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
        varying vec2 vUv; varying vec3 vTint; varying float vFade;
        void main(){
          vec4 mv = viewMatrix * vec4(iPos, 1.0);
          float depth = max(0.05, -mv.z);
          float size = iData.x;
          vFade = 1.0;
          if (iData.z < 2.5 || abs(iData.z - 12.0) < 0.5) {
            // Smoke and dust (B4): never bigger than a set share of the screen, and gone before they reach the lens.
            // Low in the frame (where the angle arc and the rev counter sit) they clear out sooner.
            size = min(size, depth * 0.2);
            vec4 c0 = projectionMatrix * mv;
            float ndcY = c0.y / max(c0.w, 0.05);
            float low = smoothstep(-0.2, -0.55, ndcY);
            vFade = smoothstep(2.6, 5.0, depth) * (1.0 - low * (1.0 - smoothstep(5.5, 10.0, depth)));
          }
          float cs = cos(iData.y); float sn = sin(iData.y);
          vec2 p = vec2(position.x * cs - position.y * sn, position.x * sn + position.y * cs) * size;
          mv.xy += p;
          gl_Position = projectionMatrix * mv;
          float cx = mod(iData.z, ${CELLS}.0); float cy = floor(iData.z / ${CELLS}.0);
          vUv = (vec2(cx, ${CELLS - 1}.0 - cy) + uv) / ${CELLS}.0;
          vTint = iTint;
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D map; varying vec2 vUv; varying vec3 vTint; varying float vFade;
        float bayer(vec2 f){
          vec2 q = mod(floor(f), 4.0);
          float i = q.x + q.y * 4.0;
          // 4x4 ordered-dither thresholds.
          float m[16];
          m[0]=0.0; m[1]=8.0; m[2]=2.0; m[3]=10.0; m[4]=12.0; m[5]=4.0; m[6]=14.0; m[7]=6.0;
          m[8]=3.0; m[9]=11.0; m[10]=1.0; m[11]=9.0; m[12]=15.0; m[13]=7.0; m[14]=13.0; m[15]=5.0;
          for (int k = 0; k < 16; k++) if (float(k) == i) return (m[k] + 0.5) / 16.0;
          return 0.5;
        }
        void main(){
          // Fading ink is done by thinning it (no sorting of see-through puffs needed).
          if (vFade < 0.999 && vFade < bayer(gl_FragCoord.xy)) discard;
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
    this.skidN = new Float32Array(MAX_SKID * 6);
    this.skidGeo = new THREE.BufferGeometry();
    this.skidGeo.setAttribute('position', new THREE.BufferAttribute(this.skidPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.skidGeo.setAttribute('aN', new THREE.BufferAttribute(this.skidN, 1).setUsage(THREE.DynamicDrawUsage));
    this.skidGeo.setDrawRange(0, 0);
    // Old marks fade out as new ones are laid (by age in segments), instead of vanishing when the buffer wraps.
    this.skidMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      fog: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uColor: { value: new THREE.Color(INK) }, uHead: { value: 0 }, uMax: { value: MAX_SKID } }]),
      vertexShader: /* glsl */ `
        attribute float aN; uniform float uHead; uniform float uMax; varying float vA;
        #include <fog_pars_vertex>
        void main(){
          float age = uHead - aN;
          vA = 0.6 * (1.0 - smoothstep(uMax * 0.5, uMax * 0.98, age));
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor; varying float vA;
        #include <fog_pars_fragment>
        void main(){
          gl_FragColor = vec4(uColor, vA);
          #include <colorspace_fragment>
          #include <fog_fragment>
        }`,
    });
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
    // [视] Cyan air lines streaming off the player's car while a boost strip pushes it.
    this.trailMat = new THREE.MeshBasicMaterial({ color: 0x7ff3ff, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false });

    // Roadside streaks: thin pale dashes low beside the road that rush past the camera at speed.
    this.streakPos = new Float32Array(STREAKS * 4 * 3);
    const idx: number[] = [];
    for (let k = 0; k < STREAKS; k++) idx.push(k * 4, k * 4 + 1, k * 4 + 2, k * 4, k * 4 + 2, k * 4 + 3);
    this.streakGeo = new THREE.BufferGeometry();
    this.streakGeo.setAttribute('position', new THREE.BufferAttribute(this.streakPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.streakGeo.setIndex(idx);
    this.streakMat = new THREE.MeshBasicMaterial({ color: 0xfff6e6, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false });
    this.streakMesh = new THREE.Mesh(this.streakGeo, this.streakMat);
    this.streakMesh.frustumCulled = false;
    this.streakMesh.renderOrder = 4;
    this.streakMesh.visible = false;
    this.group.add(this.streakMesh);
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
    this.skidTotal = 0;
    this.skidMat.uniforms.uHead.value = 0;
    this.skidGeo.setDrawRange(0, 0);
    this.streaks.length = 0;
    this.streakMesh.visible = false;
    this.lastSkid.clear();
    this.emitAcc.fill(0);
    this.driftOn.fill(0);
    for (const t of this.tows) this.group.remove(t);
    this.tows.length = 0;
    this.airT.fill(0);
    this.airVy.fill(0);
    this.boostK = 0;
    this.boostAt = -99;
    this.boostSustain = 0;
    this.prevStore = 0;
    this.prevPush = 0;
    if (!this.trail) {
      this.trail = new THREE.Mesh(this.towGeo, this.trailMat);
      this.trail.frustumCulled = false;
      this.trail.renderOrder = 4;
      this.trail.visible = false;
      this.group.add(this.trail);
    }
    this.trail.visible = false;
    for (let i = 0; i < carCount; i++) {
      const m = new THREE.Mesh(this.towGeo, this.towMat);
      m.visible = false;
      m.frustumCulled = false;
      m.renderOrder = 4;
      this.group.add(m);
      this.tows.push(m);
    }
  }

  spawn(cell: number, x: number, y: number, z: number, vx: number, vy: number, vz: number, size0: number, size1: number, life: number, tint = 0xffffff, peak = 0.25, spin = 0, grav = 0): void {
    if (this.parts.length >= MAX_P) this.parts.shift();
    const c = _col.setHex(tint);
    this.parts.push({ x, y, z, vx, vy, vz, age: 0, life, size0, size1, rot: (Math.random() - 0.5) * 0.6, spin, cell, r: c.r, g: c.g, b: c.b, peak, grav });
  }

  private radiusOf(specId: string): number {
    let r = this.wheelR.get(specId);
    if (r === undefined) {
      r = specOf(specId).wheelRadius;
      this.wheelR.set(specId, r);
    }
    return r;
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
    const pl = this.player;
    if (pl && p.distanceToSquared(pl.position) < 16) {
      // Learn where the exhaust is on the car (Game knows the model), for the flames of a boost strip.
      _q.copy(pl.quaternion).invert();
      this.exhaustLocal.copy(p).sub(pl.position).applyQuaternion(_q);
    }
    const k = this.boostK;
    if (k > 0.05) {
      // Under a boost strip: a long jet, two tongues of flame, the second trailing.
      this.spawn(SPRITE.flame, p.x, p.y, p.z, vx, 0.15, vz, 0.5, 1.25 + 0.6 * k, 0.2, 0xffffff, 0.45);
      this.spawn(SPRITE.flame, p.x - vx * 0.03, p.y + 0.02, p.z - vz * 0.03, vx * 0.8, 0.2, vz * 0.8, 0.4, 0.9 + 0.4 * k, 0.24, 0xbff6ff, 0.5);
      return;
    }
    this.spawn(SPRITE.flame, p.x, p.y, p.z, vx, 0.2, vz, 0.35, 0.95, 0.14, 0xffffff, 0.5);
  }

  /**
   * [视] A car came down from a jump: a ring of dust (snow on snow, spray on tarmac) thrown out round it and stones
   * kicked up. `strength` 0..1 (sink rate and time in the air). update() calls it by itself when a car lands (Game
   * need not call it).
   */
  landing(car: CarState, strength: number, world?: World): void {
    const s = Math.min(1, Math.max(0.15, strength));
    const q = car.isPlayer ? this.quality : this.quality * 0.5;
    let gy = 0;
    let snowy = world ? world.trackDef.environment.theme === 'snow' : false;
    let tarmac = 0;
    for (const w of car.wheels) {
      gy += w.worldPos.y - this.radiusOf(car.specId);
      if (w.surface === 'snow' || w.surface === 'ice') snowy = true;
      if (w.surface === 'asphalt' || w.surface === 'kerb' || w.surface === 'pit') tarmac++;
    }
    gy /= 4;
    const cell = snowy ? SPRITE.snow : tarmac >= 3 ? SPRITE.smokeA : SPRITE.dust;
    const tint = snowy ? 0xffffff : tarmac >= 3 ? 0xd8d2cc : 0xffffff;
    const fx = Math.sin(yawOfQ(car.quaternion));
    const fz = Math.cos(yawOfQ(car.quaternion));
    const n = Math.round((14 + 14 * s) * q);
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2 + Math.random() * 0.4;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      // An ellipse round the car (long along it), thrown outwards and up.
      // (Wider sideways than along: seen from behind, the spray fans out left and right of the car.)
      const ox = fx * ca * 1.9 + fz * sa * 1.5;
      const oz = fz * ca * 1.9 - fx * sa * 1.5;
      const out = (3 + 5 * s + Math.random() * 1.5) * (0.7 + 0.6 * Math.abs(sa));
      const ol = Math.hypot(ox, oz) || 1;
      this.spawn(
        cell,
        car.position.x + ox * 0.8,
        gy + 0.2,
        car.position.z + oz * 0.8,
        (ox / ol) * out + car.velocity.x * 0.35,
        0.5 + 1.3 * s + Math.random() * 0.6,
        (oz / ol) * out + car.velocity.z * 0.35,
        0.35,
        1.1 + 1.2 * s + Math.random() * 0.4,
        0.8 + 0.4 * s + Math.random() * 0.25,
        tint,
        0.2,
        (Math.random() - 0.5) * 2,
      );
    }
    if (tarmac < 3) {
      const m = Math.round((5 + 9 * s) * q);
      for (let k = 0; k < m; k++) {
        const a = Math.random() * Math.PI * 2;
        this.spawn(
          snowy ? SPRITE.snowChunk : SPRITE.stone,
          car.position.x + Math.cos(a) * 1.2,
          gy + 0.1,
          car.position.z + Math.sin(a) * 1.2,
          Math.cos(a) * (2 + 3 * s) + car.velocity.x * 0.25,
          3 + 3.5 * s + Math.random() * 2,
          Math.sin(a) * (2 + 3 * s) + car.velocity.z * 0.25,
          0.08,
          0.12 + Math.random() * 0.08,
          0.6 + Math.random() * 0.25,
          0xffffff,
          0.15,
          (Math.random() - 0.5) * 12,
          16,
        );
      }
    }
    if (car.isPlayer && s > 0.45) this.word(SPRITE.thud, car.position, 1.1 + 0.5 * s, 0.6, car.velocity.x * 0.6, car.velocity.z * 0.6);
  }

  /**
   * [视] The stored drift charge went off on a boost strip: the exhaust throws a long jet, cyan air lines stream off
   * the car, the speed lines thicken and turn cyan, a word. `charge` 0..3 (cells stored). update() notices it by
   * itself (boostStore falling / exitBoost starting on a strip); Game may call this from 'car:boost-zone' instead.
   */
  boostBurst(car: CarState, charge: number): void {
    if (this.clock - this.boostAt < 1.0) return;
    this.boostAt = this.clock;
    const k = Math.min(1, 0.45 + charge * 0.2);
    this.boostK = Math.max(this.boostK, k);
    this.boostSustain = 0.6 + 0.35 * charge;
    if (car.isPlayer) this.word(SPRITE.rush, car.position, 1.5 + 0.4 * k, 0.7, car.velocity.x * 0.8, car.velocity.z * 0.8);
    for (let i = 0; i < 3; i++) this.exhaustJet(car, 0.03 * i);
  }

  private exhaustJet(car: CarState, back: number): void {
    _a.copy(this.exhaustLocal).applyQuaternion(car.quaternion).add(car.position);
    _a.addScaledVector(car.velocity, -back);
    this.flame(_a, car.velocity.x * 0.9, car.velocity.z * 0.9);
  }

  update(world: World, track: TrackSpline, camera: THREE.PerspectiveCamera, player: CarState, dt: number, speedFeel: number): void {
    this.clock += dt;
    this.player = player;
    const cars = world.cars;
    const live = world.race.phase !== 'formation' && world.race.phase !== 'lights' && world.race.phase !== 'idle';

    /* ── [视] landings: off the ground for more than 0.15 s, then down ── */
    for (const car of cars) {
      const id = car.id & 63;
      const off = car.chassis.airborne || (car.wheels[0] && !car.wheels[0].contact && !car.wheels[1].contact && !car.wheels[2].contact && !car.wheels[3].contact);
      if (off) {
        this.airT[id] += dt;
        this.airVy[id] = car.velocity.y;
      } else {
        if (this.airT[id] > 0.15 && live && (car.isPlayer || car.position.distanceToSquared(camera.position) < 70 * 70)) {
          const sink = Math.max(0, -this.airVy[id]);
          this.landing(car, sink / 7 + (this.airT[id] - 0.15) * 0.4, world);
        }
        this.airT[id] = 0;
      }
    }

    /* ── [视] a boost strip going off (self-detected; Game may call boostBurst instead) ── */
    {
      const eng = player.engine as { boostStore?: number; exitBoost?: number };
      const store = eng.boostStore ?? 0;
      const push = eng.exitBoost ?? 0;
      const onStrip = live && track.boostZones.length > 0 && (track.boostAt(player.track.s) || track.boostAt(player.track.s - 12));
      // (The store may drain over the push rather than all at once: compare with what it was when the strip began.)
      if (!onStrip) this.prevStore = store;
      else if ((this.prevStore > 0.3 && this.prevStore - store > 0.12) || (push > 0.05 && this.prevPush <= 0.05)) {
        this.boostBurst(player, Math.max(this.prevStore, push * 2));
        this.prevStore = 0;
      }
      this.prevPush = push;
      // Held up while the push lasts, then fades.
      if (this.boostSustain > 0) {
        this.boostSustain -= dt;
        if (push > 0.05) this.boostSustain = Math.max(this.boostSustain, 0.15);
        this.boostK = Math.max(this.boostK, 0.75);
      } else this.boostK = Math.max(0, this.boostK - dt * 1.6);
      if (this.boostK > 0.3 && live) {
        this.boostFlameAcc += dt;
        if (this.boostFlameAcc > 0.05) {
          this.boostFlameAcc = 0;
          this.exhaustJet(player, 0);
        }
      }
      const tr = this.trail;
      if (tr) {
        const on = this.boostK > 0.03 && live && player.speedAbs > 5;
        tr.visible = on;
        if (on) {
          tr.position.copy(player.position);
          tr.quaternion.copy(player.quaternion);
          tr.translateZ(-1.6);
          const jig = 0.8 + 0.4 * ((Math.floor(this.clock * 12) * 7) % 5) / 4;
          // (Short enough to end in front of the chase camera, about 7 m behind the car.)
          tr.scale.set(1.15, 1, Math.min(5.5, player.speedAbs * 0.15) * jig * (0.5 + 0.5 * this.boostK));
          this.trailMat.opacity = 0.85 * Math.min(1, this.boostK * 1.5);
        }
      }
    }

    /* ── what the tyres are doing ── */
    for (const car of cars) {
      const near = car.isPlayer || car.position.distanceToSquared(camera.position) < 70 * 70;
      let rearSlide = 0;
      const radius = this.radiusOf(car.specId);
      for (let i = 0; i < 4; i++) {
        const w = car.wheels[i];
        const key = car.id * 4 + i;
        const tarmac = w.surface === 'asphalt' || w.surface === 'kerb' || w.surface === 'pit';
        const loose = !tarmac && w.surface !== 'wall';
        const slipping = w.contact && car.speedAbs > 4 && (w.slip > 1.12 || w.locked || (i >= 2 && car.engine.handbrake));
        if (i >= 2 && slipping) rearSlide++;
        // Rubber on the road.
        const prev = this.lastSkid.get(key);
        if (slipping && tarmac && near && live) {
          const lx = car.velocity.z;
          const lz = -car.velocity.x;
          const ln = Math.hypot(lx, lz) || 1;
          // On the ground under the wheel: its centre less its own radius.
          const cur = { x: w.worldPos.x, y: w.worldPos.y - radius, z: w.worldPos.z, lx: (lx / ln) * 0.1, lz: (lz / ln) * 0.1, on: true };
          if (prev && prev.on) {
            const d2 = (cur.x - prev.x) ** 2 + (cur.z - prev.z) ** 2;
            if (d2 > 0.16 && d2 < 100) {
              this.skid(prev, cur, track);
              this.lastSkid.set(key, cur);
            } else if (d2 >= 100) this.lastSkid.set(key, cur);
          } else this.lastSkid.set(key, cur);
        } else if (prev) prev.on = false;
        // Smoke off the tarmac; dust and thrown gravel off anything loose.
        if (!near || !w.contact || !live) continue;
        let rate = 0;
        let cell: number = SPRITE.smokeA;
        const slide = Math.max(0, w.slip - 1);
        if (tarmac && slipping) rate = Math.min(17, 6 + slide * 22) * (i >= 2 ? 1 : 0.45);
        else if (loose && car.speedAbs > 5) {
          // More off the driven rear and when the tyre is scrabbling sideways.
          rate = Math.min(20, car.speedAbs * 0.32 * (i >= 2 ? 1 : 0.5) * (1 + Math.min(1.5, slide * 2)));
          cell = SPRITE.dust;
        }
        if (rate <= 0) continue;
        const scale = this.quality * (car.isPlayer ? 1 : 0.55);
        this.emitAcc[key] += rate * dt * scale;
        // Snow and ice (or anything loose on the snow stage, e.g. the banks): white spray and snow chunks, never brown dirt.
        const isSnowStage = w.surface === 'snow' || w.surface === 'ice' || world.trackDef.environment.theme === 'snow';
        const tint = isSnowStage ? 0xffffff : w.surface === 'grass' ? 0xc4d79a : 0xffffff;
        const gy = w.worldPos.y - radius;
        while (this.emitAcc[key] >= 1) {
          this.emitAcc[key] -= 1;
          const dust = cell === SPRITE.dust;
          const big = dust ? (isSnowStage ? 0.92 : 0.75) + Math.min(0.65, car.speedAbs * 0.014) : 0.5;
          this.spawn(
            dust ? (isSnowStage ? SPRITE.snow : SPRITE.dust) : Math.random() < 0.5 ? SPRITE.smokeA : SPRITE.smokeB,
            w.worldPos.x + (Math.random() - 0.5) * 0.3,
            dust ? gy + 0.16 : w.worldPos.y - 0.1,
            w.worldPos.z + (Math.random() - 0.5) * 0.3,
            car.velocity.x * (dust ? 0.18 : 0.1) + (Math.random() - 0.5) * 1.2,
            (dust ? (isSnowStage ? 0.85 : 0.6) : 0.4) + Math.random() * 0.65,
            car.velocity.z * (dust ? 0.18 : 0.1) + (Math.random() - 0.5) * 1.2,
            0.22,
            big + Math.random() * 0.45,
            (dust ? 0.65 : 0.45) + Math.random() * 0.3,
            tint,
            isSnowStage ? 0.25 : 0.3,
            (Math.random() - 0.5) * 2,
          );
          if (dust && w.surface !== 'grass' && Math.random() < 0.7) {
            const vn = Math.max(1, car.speedAbs);
            for (let k = 0; k < 2; k++) {
              const side = (Math.random() - 0.5) * 3;
              this.spawn(
                isSnowStage ? SPRITE.snowChunk : SPRITE.stone,
                w.worldPos.x,
                gy + 0.1,
                w.worldPos.z,
                -car.velocity.x * 0.08 + (side * car.velocity.z) / vn,
                2.2 + Math.random() * 2.8,
                -car.velocity.z * 0.08 - (side * car.velocity.x) / vn,
                0.07,
                0.1 + Math.random() * 0.07,
                0.45 + Math.random() * 0.2,
                0xffffff,
                0.15,
                (Math.random() - 0.5) * 12,
                16,
              );
            }
          }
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
      p.vy -= p.grav * dt;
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
    // (A boost strip thickens them and turns them cyan.)
    const feel = speedFeel > 0 ? Math.min(1.25, speedFeel + 0.55 * this.boostK) : 0;
    u.amount.value += (feel - u.amount.value) * Math.min(1, dt * (this.boostK > 0.3 ? 9 : 5));
    u.tick.value = Math.floor(this.clock * (this.boostK > 0.3 ? 16 : 12));
    u.aspect.value = camera.aspect;
    (u.tint.value as THREE.Color).setHex(this.boostK > 0.3 ? 0x7ff3ff : player.aero.slipstream > 0.05 ? 0xbfe9e4 : 0xfff6e6);
    this.lines.visible = u.amount.value > 0.02;
    this.updateStreaks(track, camera, player, live, dt);
    if (this.shake > 0) this.shake = Math.max(0, this.shake - dt * 2.4);
  }

  private skid(a: { x: number; y: number; z: number; lx: number; lz: number }, b: { x: number; y: number; z: number; lx: number; lz: number }, _track: TrackSpline): void {
    const o = this.skidHead * 18;
    const P = this.skidPos;
    const put = (k: number, x: number, y: number, z: number): void => {
      P[o + k * 3] = x;
      P[o + k * 3 + 1] = y + 0.02;
      P[o + k * 3 + 2] = z;
    };
    this.skidN.fill(this.skidTotal, this.skidHead * 6, this.skidHead * 6 + 6);
    put(0, a.x - a.lx, a.y, a.z - a.lz);
    put(1, a.x + a.lx, a.y, a.z + a.lz);
    put(2, b.x + b.lx, b.y, b.z + b.lz);
    put(3, a.x - a.lx, a.y, a.z - a.lz);
    put(4, b.x + b.lx, b.y, b.z + b.lz);
    put(5, b.x - b.lx, b.y, b.z - b.lz);
    // Upload only the segment just written, not the whole buffer.
    const pos = this.skidGeo.getAttribute('position') as THREE.BufferAttribute;
    pos.addUpdateRange(o, 18);
    pos.needsUpdate = true;
    const n = this.skidGeo.getAttribute('aN') as THREE.BufferAttribute;
    n.addUpdateRange(this.skidHead * 6, 6);
    n.needsUpdate = true;
    this.skidHead = (this.skidHead + 1) % MAX_SKID;
    this.skidCount = Math.min(MAX_SKID, this.skidCount + 1);
    this.skidTotal++;
    this.skidMat.uniforms.uHead.value = this.skidTotal;
    this.skidGeo.setDrawRange(0, this.skidCount * 6);
  }

  /** Pale dashes beside the road, low down, that rush past the camera: the near field that sells speed. */
  private updateStreaks(track: TrackSpline, camera: THREE.PerspectiveCamera, player: CarState, live: boolean, dt: number): void {
    const v = player.speedAbs;
    const want = live ? smooth01((v - 16) / 26) * 0.55 * CAM.near : 0;
    this.streakMat.opacity += (want - this.streakMat.opacity) * Math.min(1, dt * 4);
    const on = this.streakMat.opacity > 0.01;
    this.streakMesh.visible = on;
    if (!on) return;
    const L = track.length;
    const carS = player.track.s;
    const rel = (s: number): number => {
      let d = s - carS;
      if (d > L / 2) d -= L;
      if (d < -L / 2) d += L;
      return d;
    };
    _sm ??= track.sample(carS);
    const out = _sm;
    const place = (st: { s: number; lat: number; h: number }, ahead: number): void => {
      st.s = track.wrapS(carS + ahead);
      const sm = track.sample(st.s, out);
      const half = sm.width / 2;
      const side = Math.random() < 0.5 ? -1 : 1;
      track.corridorAt(st.s, side * (half + 0.5), _corr);
      const edge = side > 0 ? _corr.maxLateral : -_corr.minLateral;
      const room = Math.max(0.4, edge - half - 0.4);
      st.lat = side * (half + 0.3 + Math.random() * Math.min(room, 4));
      st.h = 0.12 + Math.random() * Math.random() * 1.6;
    };
    while (this.streaks.length < STREAKS) {
      const st = { s: 0, lat: 0, h: 0 };
      place(st, 5 + Math.random() * 80);
      this.streaks.push(st);
    }
    // Long enough to read as motion over a couple of frames, short enough to stay a dash.
    const len = Math.min(3.2, Math.max(0.6, v * 0.055));
    const P = this.streakPos;
    for (let k = 0; k < STREAKS; k++) {
      const st = this.streaks[k];
      const d = rel(st.s);
      if (d < -14 || d > 95) place(st, 45 + Math.random() * 45);
      const sm = track.sample(st.s, out);
      _a.copy(sm.position).addScaledVector(sm.left, st.lat);
      _a.y += st.h;
      _b.copy(_a).addScaledVector(sm.tangent, -len);
      // Ribbon facing the camera.
      _c.subVectors(camera.position, _a);
      _d.crossVectors(sm.tangent, _c).normalize().multiplyScalar(0.035 + 0.02 * (k % 3));
      const o = k * 12;
      P[o] = _a.x - _d.x;
      P[o + 1] = _a.y - _d.y;
      P[o + 2] = _a.z - _d.z;
      P[o + 3] = _a.x + _d.x;
      P[o + 4] = _a.y + _d.y;
      P[o + 5] = _a.z + _d.z;
      P[o + 6] = _b.x + _d.x;
      P[o + 7] = _b.y + _d.y;
      P[o + 8] = _b.z + _d.z;
      P[o + 9] = _b.x - _d.x;
      P[o + 10] = _b.y - _d.y;
      P[o + 11] = _b.z - _d.z;
    }
    (this.streakGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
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
    this.trailMat.dispose();
    this.streakGeo.dispose();
    this.streakMat.dispose();
  }
}

const STREAKS = 22;
const smooth01 = (x: number): number => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
};
const _col = new THREE.Color();
const _q = new THREE.Quaternion();
const yawOfQ = (q: { w: number; x: number; y: number; z: number }): number => Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x));
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _d = new THREE.Vector3();
const _corr = { kind: 'track' as 'track' | 'pit' | 'merged', minLateral: 0, maxLateral: 0 };
let _sm: TrackSample | null = null;
