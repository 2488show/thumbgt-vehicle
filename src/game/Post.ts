/**
 * One full-screen pass after the scene: radial motion blur (sharp in the middle, streaked towards the edges,
 * stronger with speed), a vignette and a flash (the exit push). This is most of what makes a low camera read as fast.
 *
 * Anti-aliasing is done once, here: the scene is drawn into a multisampled target (the renderer itself is created
 * without antialias, so the canvas is not multisampled a second time). Where a multisampled target is not available
 * the target is plain and the pass smooths edges itself (a small FXAA). If the off-screen picture cannot be made the
 * size of the screen, the scene is drawn straight to the screen instead: the picture is never stretched up from a
 * tiny target (that once left the whole screen a blur, the target stuck at 4×4 pixels).
 */
import * as THREE from 'three';

export class Post {
  private target: THREE.WebGLRenderTarget;
  private readonly quad: THREE.Mesh;
  private readonly scene = new THREE.Scene();
  private readonly cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly mat: THREE.ShaderMaterial;
  /** 0..1.6 blur strength, 0..1 vignette, 0..1 flash (decayed by the camera). */
  blur = 0;
  vignette = 0.55;
  flash = 0;
  /** [视] 0..1 colour fringe towards the edges (the push of a boost strip; set by the camera, short). One extra sample. */
  aberr = 0;
  /** Where the blur radiates from, in screen uv (the car, roughly). */
  readonly centre = new THREE.Vector2(0.5, 0.42);
  readonly sunUv = new THREE.Vector2(0.5, 0.72);
  sunGlow = 0;
  readonly sunColor = new THREE.Color(0xffdfa8);
  enabled = true;
  /** Multisample count actually used (0 = none; edges smoothed in the pass instead). */
  readonly samples: number;
  /** For tests: how the last frame was drawn. */
  readonly status = { path: 'none' as 'post' | 'direct' | 'none', w: 0, h: 0, canvasW: 0, canvasH: 0 };
  sceneTriangles = 0;
  sceneCalls = 0;

  constructor(private readonly renderer: THREE.WebGLRenderer) {
    // (Tests can force the fallback: window.__POST_NO_MSAA = true before the game starts.)
    const forced = (globalThis as { __POST_NO_MSAA?: boolean }).__POST_NO_MSAA === true;
    const max = forced ? 0 : (renderer.capabilities.maxSamples ?? 0);
    this.samples = max >= 4 ? 4 : max >= 2 ? 2 : 0;
    this.target = new THREE.WebGLRenderTarget(64, 64, { samples: this.samples, depthBuffer: true });
    this.mat = new THREE.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      defines: this.samples === 0 ? { FXAA: 1 } : {},
      uniforms: {
        tMap: { value: this.target.texture },
        uBlur: { value: 0 },
        uVig: { value: 0.5 },
        uFlash: { value: 0 },
        uAberr: { value: 0 },
        uCentre: { value: this.centre },
        uSunUv: { value: this.sunUv },
        uSunGlow: { value: 0 },
        uSunCol: { value: this.sunColor },
        uAspect: { value: 1 },
        uTexel: { value: new THREE.Vector2(1 / 64, 1 / 64) },
      },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: `
        precision highp float;
        varying vec2 vUv;
        uniform sampler2D tMap;
        uniform float uBlur, uVig, uAspect, uFlash, uSunGlow, uAberr;
        uniform vec2 uCentre, uTexel, uSunUv;
        uniform vec3 uSunCol;
        vec3 base(vec2 uv){
        #ifdef FXAA
          // Edge smoothing for devices without multisampled targets (FXAA, cut down).
          vec3 rgbM = texture2D(tMap, uv).rgb;
          vec3 rgbNW = texture2D(tMap, uv + vec2(-1.0, -1.0) * uTexel).rgb;
          vec3 rgbNE = texture2D(tMap, uv + vec2(1.0, -1.0) * uTexel).rgb;
          vec3 rgbSW = texture2D(tMap, uv + vec2(-1.0, 1.0) * uTexel).rgb;
          vec3 rgbSE = texture2D(tMap, uv + vec2(1.0, 1.0) * uTexel).rgb;
          vec3 luma = vec3(0.299, 0.587, 0.114);
          float lNW = dot(rgbNW, luma), lNE = dot(rgbNE, luma), lSW = dot(rgbSW, luma), lSE = dot(rgbSE, luma), lM = dot(rgbM, luma);
          float lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE)));
          float lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
          vec2 dir = vec2(-((lNW + lNE) - (lSW + lSE)), ((lNW + lSW) - (lNE + lSE)));
          float red = max((lNW + lNE + lSW + lSE) * 0.03125, 0.0078125);
          float rcp = 1.0 / (min(abs(dir.x), abs(dir.y)) + red);
          dir = clamp(dir * rcp, -8.0, 8.0) * uTexel;
          vec3 a = 0.5 * (texture2D(tMap, uv - dir / 6.0).rgb + texture2D(tMap, uv + dir / 6.0).rgb);
          vec3 b = a * 0.5 + 0.25 * (texture2D(tMap, uv - dir * 0.5).rgb + texture2D(tMap, uv + dir * 0.5).rgb);
          float lB = dot(b, luma);
          return (lB < lMin || lB > lMax) ? a : b;
        #else
          return texture2D(tMap, uv).rgb;
        #endif
        }
        void main(){
          vec2 d = vUv - uCentre;
          vec2 dd = vec2(d.x * uAspect, d.y);
          float r = length(dd);
          // Nothing near the car; growing to the edges.
          float k = uBlur * smoothstep(0.16, 0.75, r) * 0.11;
          vec3 c;
          if (k < 0.0005) {
            c = base(vUv);
          } else {
            c = vec3(0.0);
            float w = 0.0;
            for (int i = 0; i < 9; i++) {
              float t = float(i) / 8.0;
              float wi = 1.0 - t * 0.6;
              c += texture2D(tMap, vUv - d * k * t).rgb * wi;
              w += wi;
            }
            c /= w;
          }
          // [视] Boost punch: the red channel pulled outwards towards the edges (one extra sample, only while it lasts).
          if (uAberr > 0.002) {
            float ka = uAberr * smoothstep(0.12, 0.8, r) * 0.016;
            c.r = mix(c.r, texture2D(tMap, vUv + d * ka / max(r, 0.05)).r, 0.85);
            c.b += 0.05 * uAberr * smoothstep(0.3, 0.9, r);
          }
          c *= 1.0 - uVig * smoothstep(0.35, 0.95, r);
          // Warm backlit atmospheric sun bloom when looking toward the low sun.
          if (uSunGlow > 0.001) {
            vec2 sd = (vUv - uSunUv) * vec2(uAspect, 1.0);
            float sr = length(sd);
            float bloom = exp(-sr * 2.8) * 0.42 + exp(-sr * 8.5) * 0.28;
            c += uSunCol * bloom * uSunGlow;
          }
          // The flash: a warm white burst, strongest towards the edges so the car stays readable.
          c = mix(c, vec3(1.0, 0.96, 0.86), uFlash * (0.18 + 0.5 * smoothstep(0.15, 0.85, r)));
          gl_FragColor = vec4(c, 1.0);
          #include <colorspace_fragment>
        }`,
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
  }

  private readonly size = new THREE.Vector2();

  /** Match the off-screen picture to the canvas. Checked every frame: a canvas can change size without telling us. */
  resize(): void {
    const s = this.renderer.getDrawingBufferSize(this.size);
    const w = Math.round(s.x);
    const h = Math.round(s.y);
    this.status.canvasW = w;
    this.status.canvasH = h;
    if (w < 64 || h < 64) return;
    if (this.target.width !== w || this.target.height !== h) this.target.setSize(w, h);
    this.mat.uniforms.uAspect.value = w / h;
    (this.mat.uniforms.uTexel.value as THREE.Vector2).set(1 / w, 1 / h);
  }

  render(scene: THREE.Scene, camera: THREE.Camera): void {
    this.resize();
    const { canvasW, canvasH } = this.status;
    // Draw straight to the screen if the pass is off, or if the off-screen picture is not exactly the screen's size.
    if (!this.enabled || canvasW < 64 || canvasH < 64 || this.target.width !== canvasW || this.target.height !== canvasH) {
      this.renderer.setRenderTarget(null);
      this.renderer.render(scene, camera);
      this.sceneTriangles = this.renderer.info.render.triangles;
      this.sceneCalls = this.renderer.info.render.calls;
      this.status.path = 'direct';
      return;
    }
    this.mat.uniforms.uBlur.value = this.blur;
    this.mat.uniforms.uVig.value = this.vignette;
    this.mat.uniforms.uFlash.value = Math.min(1, this.flash);
    this.mat.uniforms.uAberr.value = Math.min(1, this.aberr);
    this.mat.uniforms.uSunGlow.value = this.sunGlow;
    this.renderer.setRenderTarget(this.target);
    this.renderer.render(scene, camera);
    this.sceneTriangles = this.renderer.info.render.triangles;
    this.sceneCalls = this.renderer.info.render.calls;
    this.renderer.setRenderTarget(null);
    this.renderer.render(this.scene, this.cam);
    this.status.path = 'post';
    this.status.w = this.target.width;
    this.status.h = this.target.height;
  }

  dispose(): void {
    this.target.dispose();
    this.mat.dispose();
    this.quad.geometry.dispose();
  }
}
