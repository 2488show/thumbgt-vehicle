/**
 * 后期（[光] 第 4 轮重写）。场景先画进一张 HDR（半浮点、多重采样）的离屏图，然后：
 *
 *   1. 亮部提取 + 缩到 1/4：rgb = 泛光源（只有很亮的东西：日轮、射灯、阳光下的雪面高光），a = 光柱源（太阳附近的亮天空）；
 *   2. 光柱：在 1/4 图上从太阳位置做径向模糊（树干、树冠挡住天空的地方就成了一道道光柱）；
 *   3. 泛光：1/4 图上横、竖两次高斯模糊；
 *   4. 合成（全屏一次）：场景 + 泛光 + 光柱 + 镜头光斑 → 色调映射（中性曲线）→ 调色（暗部抬起 / 亮部增益 / 伽马 / 饱和度 / 对比度）
 *      → 暗角 → 很轻的径向速度模糊 → 放能闪白。没有多重采样时这里顺带做 FXAA。
 *
 * 比赛中不再有色差（`aberr` 保留字段，但不再使用）；径向模糊降到原来的 1/3。
 * 画质档：high 全开；mid 光柱采样减半；low 关泛光、光柱、光斑，只剩合成这一次全屏处理（调色、暗角仍在）。
 *
 * 离屏图和屏幕大小不一致（或者 enabled = false）时直接画到屏幕上（用渲染器自带的 ACES 色调映射），画面绝不会被拉伸。
 */
import * as THREE from 'three';
import type { VisQuality } from './vis/quality';

const FULL_VERT = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

/** 调色参数（每帧由 Look 写入）。 */
export interface GradeParams {
  exposure: number;
  lift: THREE.Vector3;
  gain: THREE.Vector3;
  gamma: number;
  saturation: number;
  contrast: number;
  bloomThreshold: number;
  bloomStrength: number;
  shafts: number;
  flare: number;
  /** [气氛] 0..1：整体柔光（画面和自己 1/4 分辨率的模糊图混合，空气里一层发光的雾）。0 = 关。 */
  haze: number;
}

export class Post {
  private target: THREE.WebGLRenderTarget;
  /** 1/4 分辨率：亮部（rgb 泛光源，a 光柱源）、模糊中间结果、光柱。 */
  private readonly qA: THREE.WebGLRenderTarget;
  private readonly qB: THREE.WebGLRenderTarget;
  private readonly qC: THREE.WebGLRenderTarget;
  private readonly quad: THREE.Mesh;
  private readonly scene = new THREE.Scene();
  private readonly cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly mat: THREE.ShaderMaterial;
  private readonly brightMat: THREE.ShaderMaterial;
  private readonly blurMat: THREE.ShaderMaterial;
  private readonly shaftMat: THREE.ShaderMaterial;
  /** 0..1.6 blur strength, 0..1 vignette, 0..1 flash (decayed by the camera). */
  blur = 0;
  vignette = 0.32;
  flash = 0;
  /** [光] 不再使用（比赛中去掉色差），字段保留给 Camera 写。 */
  aberr = 0;
  /** Where the blur radiates from, in screen uv (the car, roughly). */
  readonly centre = new THREE.Vector2(0.5, 0.42);
  /** 太阳在屏幕上的位置（uv，可以在屏幕外）。 */
  readonly sunUv = new THREE.Vector2(0.5, 0.72);
  /** 0..1：太阳朝向镜头的程度（逆光光柱、光斑的总量）。 */
  sunGlow = 0;
  readonly sunColor = new THREE.Color(0xffdfa8);
  enabled = true;
  /** 当前画质档（Look 根据 quality.ts 写入）。 */
  quality: VisQuality = 'high';
  readonly grade: GradeParams = {
    exposure: 1,
    lift: new THREE.Vector3(0.03, 0.03, 0.045),
    gain: new THREE.Vector3(1, 1, 1),
    gamma: 1,
    saturation: 1.05,
    contrast: 1.04,
    bloomThreshold: 1.05,
    bloomStrength: 0.32,
    shafts: 0.5,
    flare: 0.4,
    haze: 0,
  };
  /** Multisample count actually used (0 = none; edges smoothed in the pass instead). */
  readonly samples: number;
  /** 离屏图是否是半浮点（HDR）。不支持时退回 8 位，泛光门槛相应降低。 */
  readonly hdr: boolean;
  /** For tests: how the last frame was drawn. */
  readonly status = { path: 'none' as 'post' | 'direct' | 'none', w: 0, h: 0, canvasW: 0, canvasH: 0, passes: 0 };
  sceneTriangles = 0;
  sceneCalls = 0;

  constructor(private readonly renderer: THREE.WebGLRenderer) {
    // (Tests can force the fallback: window.__POST_NO_MSAA = true before the game starts.)
    const forced = (globalThis as { __POST_NO_MSAA?: boolean }).__POST_NO_MSAA === true;
    const max = forced ? 0 : (renderer.capabilities.maxSamples ?? 0);
    this.samples = max >= 4 ? 4 : max >= 2 ? 2 : 0;
    const ext = renderer.extensions;
    this.hdr = ext.has('EXT_color_buffer_float') || ext.has('EXT_color_buffer_half_float');
    const type = this.hdr ? THREE.HalfFloatType : THREE.UnsignedByteType;
    this.target = new THREE.WebGLRenderTarget(64, 64, { samples: this.samples, depthBuffer: true, type });
    const small = { depthBuffer: false, type, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
    this.qA = new THREE.WebGLRenderTarget(16, 16, small);
    this.qB = new THREE.WebGLRenderTarget(16, 16, small);
    this.qC = new THREE.WebGLRenderTarget(16, 16, small);

    const common = { depthTest: false, depthWrite: false, vertexShader: FULL_VERT };
    this.brightMat = new THREE.ShaderMaterial({
      ...common,
      uniforms: {
        tMap: { value: this.target.texture },
        uTexel: { value: new THREE.Vector2() },
        uThr: { value: 1 },
        uExp: { value: 1 },
        uSunUv: { value: this.sunUv },
        uAspect: { value: 1 },
        uBloomK: { value: 1 },
        uHaze: { value: 0 },
      },
      fragmentShader: /* glsl */ `
        precision highp float;
        varying vec2 vUv;
        uniform sampler2D tMap;
        uniform vec2 uTexel, uSunUv;
        uniform float uThr, uExp, uAspect, uBloomK, uHaze;
        void main(){
          // 4×4 像素逐个取（采在像素中心，不依赖半浮点图的线性过滤，有的设备不支持），按亮度加权平均（Karis 平均）：
          // 轮毂、车漆上一两个像素的高光不会变成方形亮斑。
          vec3 acc = vec3(0.0);
          float wsum = 0.0;
          for (int y = 0; y < 4; y++) {
            for (int x = 0; x < 4; x++) {
              vec3 t = texture2D(tMap, vUv + uTexel * vec2(float(x) - 1.5, float(y) - 1.5)).rgb;
              float wt = 1.0 / (1.0 + dot(t, vec3(0.2126, 0.7152, 0.0722)) * uExp);
              acc += t * wt;
              wsum += wt;
            }
          }
          vec3 c = min(acc / wsum * uExp, vec3(12.0));
          float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
          // 软门槛：门槛以下平滑过渡，不会一圈硬边。
          float knee = uThr * 0.5;
          float s = clamp(l - uThr + knee, 0.0, 2.0 * knee);
          s = s * s / (4.0 * knee + 1e-4);
          float w = max(s, l - uThr) / max(l, 1e-4);
          // 光柱源：太阳附近的亮处（天空、日轮），越靠近太阳越强。
          vec2 sd = (vUv - uSunUv) * vec2(uAspect, 1.0);
          float near = exp(-dot(sd, sd) * 5.0);
          float sky = smoothstep(0.55, 1.4, l);
          // [气氛] rgb = 泛光源 × 泛光强度 + 整体柔光（整幅画面 × haze，模糊后在合成里替换掉原图的同样一份）。
          gl_FragColor = vec4(c * w * uBloomK + min(c, vec3(4.0)) * uHaze, sky * near);
        }`,
    });
    this.blurMat = new THREE.ShaderMaterial({
      ...common,
      uniforms: { tMap: { value: null }, uDir: { value: new THREE.Vector2() } },
      fragmentShader: /* glsl */ `
        precision highp float;
        varying vec2 vUv;
        uniform sampler2D tMap;
        uniform vec2 uDir;
        void main(){
          // 9 抽头高斯，每个抽头正好采在像素中心（不依赖线性过滤）。
          vec3 c = texture2D(tMap, vUv).rgb * 0.2270;
          c += (texture2D(tMap, vUv + uDir).rgb + texture2D(tMap, vUv - uDir).rgb) * 0.1946;
          c += (texture2D(tMap, vUv + uDir * 2.0).rgb + texture2D(tMap, vUv - uDir * 2.0).rgb) * 0.1216;
          c += (texture2D(tMap, vUv + uDir * 3.0).rgb + texture2D(tMap, vUv - uDir * 3.0).rgb) * 0.0541;
          c += (texture2D(tMap, vUv + uDir * 4.0).rgb + texture2D(tMap, vUv - uDir * 4.0).rgb) * 0.0162;
          gl_FragColor = vec4(c, 1.0);
        }`,
    });
    this.shaftMat = new THREE.ShaderMaterial({
      ...common,
      defines: { TAPS: 28 },
      uniforms: { tMap: { value: this.qA.texture }, uSunUv: { value: this.sunUv }, uJitter: { value: 0 } },
      fragmentShader: /* glsl */ `
        precision highp float;
        varying vec2 vUv;
        uniform sampler2D tMap;
        uniform vec2 uSunUv;
        uniform float uJitter;
        float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
        void main(){
          vec2 d = (uSunUv - vUv);
          float len = length(d);
          vec2 step = d / float(TAPS) * min(1.0, 0.85 / max(len, 1e-3)) * 0.95;
          vec2 uv = vUv + step * (hash(vUv * 731.0 + uJitter) - 0.5);
          float acc = 0.0, w = 1.0;
          for (int i = 0; i < TAPS; i++) {
            acc += texture2D(tMap, uv).a * w;
            w *= 0.965;
            uv += step;
          }
          float r = acc / float(TAPS);
          gl_FragColor = vec4(r, r, r, 1.0);
        }`,
    });

    this.mat = new THREE.ShaderMaterial({
      ...common,
      defines: this.samples === 0 ? { FXAA: 1 } : {},
      uniforms: {
        tMap: { value: this.target.texture },
        tBloom: { value: this.qB.texture },
        tShaft: { value: this.qC.texture },
        uBloom: { value: 0 },
        uHaze: { value: 0 },
        uShaft: { value: 0 },
        uFlare: { value: 0 },
        uBlur: { value: 0 },
        uVig: { value: 0.3 },
        uFlash: { value: 0 },
        uCentre: { value: this.centre },
        uSunUv: { value: this.sunUv },
        uSunCol: { value: this.sunColor },
        uAspect: { value: 1 },
        uTexel: { value: new THREE.Vector2(1 / 64, 1 / 64) },
        uExp: { value: 1 },
        uLift: { value: this.grade.lift },
        uGain: { value: this.grade.gain },
        uGamma: { value: 1 },
        uSat: { value: 1 },
        uCon: { value: 1 },
      },
      fragmentShader: /* glsl */ `
        precision highp float;
        varying vec2 vUv;
        uniform sampler2D tMap, tBloom, tShaft;
        uniform float uBlur, uVig, uAspect, uFlash, uBloom, uHaze, uShaft, uFlare, uExp, uGamma, uSat, uCon;
        uniform vec2 uCentre, uTexel, uSunUv;
        uniform vec3 uSunCol, uLift, uGain;
        vec3 base(vec2 uv){
        #ifdef FXAA
          // Edge smoothing for devices without multisampled targets (FXAA, cut down).
          vec3 rgbM = texture2D(tMap, uv).rgb;
          vec3 rgbNW = texture2D(tMap, uv + vec2(-1.0, -1.0) * uTexel).rgb;
          vec3 rgbNE = texture2D(tMap, uv + vec2(1.0, -1.0) * uTexel).rgb;
          vec3 rgbSW = texture2D(tMap, uv + vec2(-1.0, 1.0) * uTexel).rgb;
          vec3 rgbSE = texture2D(tMap, uv + vec2(1.0, 1.0) * uTexel).rgb;
          vec3 luma = vec3(0.299, 0.587, 0.114);
          float lNW = dot(min(rgbNW, 1.0), luma), lNE = dot(min(rgbNE, 1.0), luma), lSW = dot(min(rgbSW, 1.0), luma), lSE = dot(min(rgbSE, 1.0), luma), lM = dot(min(rgbM, 1.0), luma);
          float lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE)));
          float lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
          vec2 dir = vec2(-((lNW + lNE) - (lSW + lSE)), ((lNW + lSW) - (lNE + lSE)));
          float red = max((lNW + lNE + lSW + lSE) * 0.03125, 0.0078125);
          float rcp = 1.0 / (min(abs(dir.x), abs(dir.y)) + red);
          dir = clamp(dir * rcp, -8.0, 8.0) * uTexel;
          vec3 a = 0.5 * (texture2D(tMap, uv - dir / 6.0).rgb + texture2D(tMap, uv + dir / 6.0).rgb);
          vec3 b = a * 0.5 + 0.25 * (texture2D(tMap, uv - dir * 0.5).rgb + texture2D(tMap, uv + dir * 0.5).rgb);
          float lB = dot(min(b, 1.0), luma);
          return (lB < lMin || lB > lMax) ? a : b;
        #else
          return texture2D(tMap, uv).rgb;
        #endif
        }
        // Khronos PBR Neutral 色调映射：基色保真，只压亮部（适合风格化配色）。
        vec3 neutral(vec3 c){
          const float startC = 0.8 - 0.04;
          const float desat = 0.15;
          float x = min(c.r, min(c.g, c.b));
          float off = x < 0.08 ? x - 6.25 * x * x : 0.04;
          c -= off;
          float peak = max(c.r, max(c.g, c.b));
          if (peak < startC) return c;
          float d = 1.0 - startC;
          float np = 1.0 - d * d / (peak + d - startC);
          c *= np / peak;
          float g = 1.0 - 1.0 / (desat * (peak - np) + 1.0);
          return mix(c, vec3(np), g);
        }
        vec3 toSRGB(vec3 c){ return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
        void main(){
          vec2 d = vUv - uCentre;
          vec2 dd = vec2(d.x * uAspect, d.y);
          float r = length(dd);
          // 很轻的径向速度模糊：车附近完全清楚，只在画面边缘。
          float k = uBlur * smoothstep(0.22, 0.8, r) * 0.035;
          vec3 c;
          if (k < 0.0005) {
            c = base(vUv);
          } else {
            c = vec3(0.0);
            float w = 0.0;
            for (int i = 0; i < 6; i++) {
              float t = float(i) / 5.0;
              float wi = 1.0 - t * 0.6;
              c += texture2D(tMap, vUv - d * k * t).rgb * wi;
              w += wi;
            }
            c /= w;
          }
          c *= uExp;
          // 泛光 + 光柱 + 镜头光斑（HDR 里加，然后一起色调映射）。
          // [气氛] 整体柔光：原图拿掉 haze 那一份，由模糊图（亮部提取里已经加进去）补回来，总亮度不变、画面变柔。
          c = c * (1.0 - uHaze) + texture2D(tBloom, vUv).rgb * uBloom;
          if (uShaft > 0.001) {
            float sh = texture2D(tShaft, vUv).r;
            c += uSunCol * sh * uShaft;
          }
          if (uFlare > 0.001) {
            vec2 sv = (vUv - uSunUv) * vec2(uAspect, 1.0);
            float sr = length(sv);
            // 太阳周围的大片柔光（镜头眩光）。
            c += uSunCol * (exp(-sr * 3.2) * 0.22 + exp(-sr * 12.0) * 0.25) * uFlare;
            // 沿 太阳 → 画面中心 连线的几个光斑。
            vec2 axis = vec2(0.5) - uSunUv;
            for (int i = 0; i < 3; i++) {
              float t = i == 0 ? 0.55 : (i == 1 ? 1.15 : 1.6);
              float rad = i == 0 ? 0.05 : (i == 1 ? 0.09 : 0.035);
              vec2 gp = uSunUv + axis * t * 2.0;
              float gd = length((vUv - gp) * vec2(uAspect, 1.0));
              float ring = smoothstep(rad, rad * 0.6, gd);
              vec3 tint = i == 0 ? vec3(1.0, 0.75, 0.45) : (i == 1 ? vec3(0.55, 0.8, 1.0) : vec3(1.0, 0.9, 0.6));
              c += tint * ring * 0.05 * uFlare;
            }
          }
          c = neutral(max(c, 0.0));
          // 调色（显示空间做，和调色软件里的提升 / 伽马 / 增益一致）。
          vec3 s = toSRGB(clamp(c, 0.0, 1.0));
          s = s * uGain;
          s = uLift + s * (1.0 - uLift);
          s = pow(max(s, 0.0), vec3(1.0 / uGamma));
          float l = dot(s, vec3(0.2126, 0.7152, 0.0722));
          s = mix(vec3(l), s, uSat);
          s = (s - 0.5) * uCon + 0.5;
          // 暗角（柔）。
          vec2 vq = (vUv - 0.5) * vec2(uAspect, 1.0);
          s *= 1.0 - uVig * smoothstep(0.35, 1.0, length(vq) * 1.25);
          // The flash: a warm white burst, strongest towards the edges so the car stays readable.
          s = mix(s, vec3(1.0, 0.96, 0.86), uFlash * (0.18 + 0.5 * smoothstep(0.15, 0.85, r)));
          gl_FragColor = vec4(clamp(s, 0.0, 1.0), 1.0);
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
    if (this.target.width !== w || this.target.height !== h) {
      this.target.setSize(w, h);
      const qw = Math.max(8, Math.round(w / 4));
      const qh = Math.max(8, Math.round(h / 4));
      this.qA.setSize(qw, qh);
      this.qB.setSize(qw, qh);
      this.qC.setSize(qw, qh);
    }
    this.mat.uniforms.uAspect.value = w / h;
    this.brightMat.uniforms.uAspect.value = w / h;
    (this.mat.uniforms.uTexel.value as THREE.Vector2).set(1 / w, 1 / h);
    (this.brightMat.uniforms.uTexel.value as THREE.Vector2).set(1 / w, 1 / h);
  }

  private pass(mat: THREE.ShaderMaterial, to: THREE.WebGLRenderTarget | null): void {
    this.quad.material = mat;
    this.renderer.setRenderTarget(to);
    this.renderer.render(this.scene, this.cam);
    this.status.passes++;
  }

  render(scene: THREE.Scene, camera: THREE.Camera): void {
    this.resize();
    const { canvasW, canvasH } = this.status;
    this.status.passes = 0;
    // Draw straight to the screen if the pass is off, or if the off-screen picture is not exactly the screen's size.
    if (!this.enabled || canvasW < 64 || canvasH < 64 || this.target.width !== canvasW || this.target.height !== canvasH) {
      this.renderer.setRenderTarget(null);
      this.renderer.render(scene, camera);
      this.sceneTriangles = this.renderer.info.render.triangles;
      this.sceneCalls = this.renderer.info.render.calls;
      this.status.path = 'direct';
      return;
    }
    const g = this.grade;
    const q = this.quality;
    this.renderer.setRenderTarget(this.target);
    this.renderer.render(scene, camera);
    this.sceneTriangles = this.renderer.info.render.triangles;
    this.sceneCalls = this.renderer.info.render.calls;

    const glow = Math.max(0, Math.min(1, this.sunGlow));
    const effects = q !== 'low';
    const wantShafts = effects && glow > 0.02 && g.shafts > 0;
    if (effects) {
      // 8 位离屏图（没有半浮点）时亮度不会超过 1，门槛要低一点。
      const thr = this.hdr ? g.bloomThreshold : Math.min(0.82, g.bloomThreshold);
      this.brightMat.uniforms.uThr.value = thr;
      this.brightMat.uniforms.uExp.value = g.exposure;
      // [气氛] 泛光强度挪到亮部提取里乘（数学上和原来一样），这样同一张模糊图还能顺带装整体柔光。
      this.brightMat.uniforms.uBloomK.value = g.bloomStrength;
      this.brightMat.uniforms.uHaze.value = g.haze;
      this.pass(this.brightMat, this.qA);
      if (wantShafts) {
        const taps = q === 'high' ? 28 : 16;
        if (this.shaftMat.defines.TAPS !== taps) {
          this.shaftMat.defines.TAPS = taps;
          this.shaftMat.needsUpdate = true;
        }
        this.shaftMat.uniforms.uJitter.value = (this.shaftMat.uniforms.uJitter.value + 0.618) % 1;
        this.pass(this.shaftMat, this.qC);
      }
      const tw = 1 / this.qA.width;
      const th = 1 / this.qA.height;
      // 横、竖各一次；高档再来一遍（泛光更宽更柔）。
      for (let it = q === 'high' ? 2 : 1; it > 0; it--) {
        this.blurMat.uniforms.tMap.value = this.qA.texture;
        (this.blurMat.uniforms.uDir.value as THREE.Vector2).set(tw, 0);
        this.pass(this.blurMat, this.qB);
        this.blurMat.uniforms.tMap.value = this.qB.texture;
        (this.blurMat.uniforms.uDir.value as THREE.Vector2).set(0, th);
        this.pass(this.blurMat, this.qA);
      }
      this.mat.uniforms.tBloom.value = this.qA.texture;
    }
    const u = this.mat.uniforms;
    u.uBloom.value = effects ? 1 : 0;
    u.uHaze.value = effects ? g.haze : 0;
    u.uShaft.value = wantShafts ? g.shafts * glow : 0;
    u.uFlare.value = effects ? g.flare * glow : 0;
    u.uBlur.value = this.blur;
    u.uVig.value = this.vignette;
    u.uFlash.value = Math.min(1, this.flash);
    u.uExp.value = g.exposure;
    u.uGamma.value = g.gamma;
    u.uSat.value = g.saturation;
    u.uCon.value = g.contrast;
    this.pass(this.mat, null);
    this.status.path = 'post';
    this.status.w = this.target.width;
    this.status.h = this.target.height;
  }

  dispose(): void {
    this.target.dispose();
    this.qA.dispose();
    this.qB.dispose();
    this.qC.dispose();
    this.mat.dispose();
    this.brightMat.dispose();
    this.blurMat.dispose();
    this.shaftMat.dispose();
    this.quad.geometry.dispose();
  }
}
