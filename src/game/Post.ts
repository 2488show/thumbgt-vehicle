/**
 * 后期（[光] 第 4 轮重写，[镜头] 第 7 轮加镜头效果）。
 *
 * 场景先画进一张 HDR（半浮点、多重采样）的离屏图；不透明物体画完时把深度拷进一张深度纹理（look/depth.ts，
 * 也给软粒子等读 `getSceneDepth()`）。然后：
 *
 *   半分辨率（各 1/4 像素量）：
 *     A1 环境光遮蔽：从深度还原位置和法线，SAO 式半球采样（high 12、mid 6），4×4 交错旋转；
 *     A2 遮蔽去噪：深度感知的 4×4 盒式模糊（4 次线性取样），输出 r = 遮蔽、g = 视空间深度；
 *     D1 景深准备：画面缩一半 × 遮蔽，a = 带符号的弥散圆半径（远 +、近 −，单位：半分辨率像素）；
 *     D2 景深聚集：Vogel 螺旋 24 / 12 次取样，按弥散圆「以收代散」（近处模糊的东西能盖过清楚的背景，
 *        远处模糊的东西不会渗进清楚的车身）。
 *   1/4 分辨率：
 *     V  体积光：沿视线逐像素步进（high 16 步、mid 10 步，蓝噪声抖动起点），每一步查太阳阴影贴图，
 *        受光的空气按 HG 相函数向镜头散射（逆光时最强）、贴地更浓；和上一帧按相机运动重投影后混合（去抖动噪点）。
 *        这一项代替了原来从太阳位置做径向模糊的屏幕空间光柱（没有阴影贴图的 low 档两样都没有）；
 *     泛光：亮部提取 + 高斯模糊（不变）。
 *   全屏一次合成：抗锯齿（FXAA，在色调映射后的亮度上找边）→ 相机动态模糊（按深度重投影，车本身不糊）
 *     → × 遮蔽 → 景深混合（按全分辨率深度算的弥散圆，轮廓清楚）→ 泛光 + 体积光 + 光斑 → 色调映射 → 调色
 *     → 调色查找表（3D，最多三张按生态区权重混）→ 暗角 → 胶片颗粒 → 放能闪白。
 *
 * 全屏处理次数（high）：1 全屏 + 4 半分辨率 + 1–6 个 1/4（体积光 1、泛光 5）。各档见 vis/look/lens.ts 的 LENS_TIER。
 * 每个效果都能在 `__lens.on` 里单独关（调试），关掉的不占处理次数。
 *
 * 离屏图和屏幕大小不一致（或者 enabled = false）时直接画到屏幕上（用渲染器自带的 ACES 色调映射），画面绝不会被拉伸。
 */
import * as THREE from 'three';
import type { VisQuality } from './vis/quality';
import { DepthGrabber } from './vis/look/depth';
import { frozenTime } from './perfProbe';
import { LENS, LENS_TIER, LUT_SIZE, blueNoise, lutTextures } from './vis/look/lens';

const FULL_VERT = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

/** 深度相关的公共函数（各个着色器共用；uniform 对象也是共用的同一份）。 */
const DEPTH_GLSL = /* glsl */ `
  uniform highp sampler2D tDepth;
  uniform vec2 uNF;      // 近、远裁剪面
  uniform vec4 uProj;    // 投影矩阵 e0 e5 e8 e9（支持偏心视锥）
  // 非线性深度 → 视空间距离（米，正数）；天空给 6e4。
  float linZ(float d){ return d >= 0.999999 ? 6e4 : uNF.x * uNF.y / (uNF.y - d * (uNF.y - uNF.x)); }
  vec3 viewPos(vec2 uv, float Z){
    vec2 n = uv * 2.0 - 1.0;
    return vec3(Z * (n.x + uProj.z) / uProj.x, Z * (n.y + uProj.w) / uProj.y, -Z);
  }
  // 弥散圆（半分辨率像素，远 +、近 −）。uDof：对焦距离、清楚范围、远处最大、近处最大。
  uniform vec4 uDof;
  float cocOf(float Z){
    float f = uDof.z * clamp(1.0 - (uDof.x + uDof.y) / Z, 0.0, 1.0);
    float n = uDof.w * clamp(max(uDof.x - uDof.y, 0.05) / Z - 1.0, 0.0, 1.0);
    return f - n;
  }
`;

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
  /** [镜头] 半分辨率：遮蔽原始 / 去噪后、景深准备 / 聚集。1/4：体积光（两张轮换，存上一帧）。 */
  private readonly hAo: THREE.WebGLRenderTarget;
  private readonly hAoB: THREE.WebGLRenderTarget;
  private readonly hC: THREE.WebGLRenderTarget;
  private readonly hD: THREE.WebGLRenderTarget;
  private readonly vA: THREE.WebGLRenderTarget;
  private readonly vB: THREE.WebGLRenderTarget;
  private readonly depth: DepthGrabber;
  private readonly quad: THREE.Mesh;
  private readonly scene = new THREE.Scene();
  private readonly cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly mat: THREE.ShaderMaterial;
  private readonly brightMat: THREE.ShaderMaterial;
  private readonly blurMat: THREE.ShaderMaterial;
  private readonly shaftMat: THREE.ShaderMaterial;
  private readonly aoMat: THREE.ShaderMaterial;
  private readonly aoBlurMat: THREE.ShaderMaterial;
  private readonly prepMat: THREE.ShaderMaterial;
  private readonly gatherMat: THREE.ShaderMaterial;
  private readonly volMat: THREE.ShaderMaterial;
  /** 0..1.6 blur strength, 0..1 vignette, 0..1 flash (decayed by the camera). */
  blur = 0;
  vignette = 0.32;
  flash = 0;
  /** [特效 8] 尾灯后方的热浪：x, y = 中心（屏幕 uv）、z = 半径（按画面高度的比例）、w = 扭曲幅度（uv）；w = 0 不做。 */
  readonly heat = new THREE.Vector4();
  /** [特效 8] 画面四周的一层淡色光晕（车内加速时的淡红），0 = 不加。 */
  readonly edgeTint = new THREE.Color(0, 0, 0);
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
  /** [镜头] 每帧由 Look 写：对焦距离（米，镜头到车）、车内程度（0..1）、太阳光（体积光读它的阴影贴图）、
   *  调色查找表权重（秋林 / 雪林 / 木屋村）、贴地雾层的高度（世界 y）。 */
  focusDist = 6;
  cockpitK = 0;
  sunLight: THREE.DirectionalLight | null = null;
  readonly sunDirWorld = new THREE.Vector3(0, 0.34, 0.94);
  readonly lutW = new THREE.Vector3(1, 0, 0);
  groundY = 0;
  /** Multisample count actually used (0 = none; edges smoothed in the pass instead). */
  readonly samples: number;
  /** 离屏图是否是半浮点（HDR）。不支持时退回 8 位，泛光门槛相应降低，深度类效果关掉。 */
  readonly hdr: boolean;
  /** For tests: how the last frame was drawn. */
  readonly status = { path: 'none' as 'post' | 'direct' | 'none', w: 0, h: 0, canvasW: 0, canvasH: 0, passes: 0, lens: '', focus: 0, cockpit: 0 };
  sceneTriangles = 0;
  sceneCalls = 0;

  /** 共用 uniform（同一个对象放进多个材质）。 */
  private readonly uNF = { value: new THREE.Vector2(0.1, 1000) };
  private readonly uProj = { value: new THREE.Vector4(1, 1, 0, 0) };
  private readonly uDof = { value: new THREE.Vector4(6, 3, 0, 0) };
  private readonly tDepth: { value: THREE.Texture | null } = { value: null };
  private readonly tNoise: { value: THREE.Texture };
  /** 上一帧的相机（动态模糊、体积光的帧间混合）。 */
  private readonly prevView = new THREE.Matrix4();
  private readonly prevProj = new THREE.Matrix4();
  private readonly prevPos = new THREE.Vector3();
  private readonly prevQuat = new THREE.Quaternion();
  private havePrev = false;
  private frame = 0;
  private volFlip = false;
  private volHistory = false;
  private compositeKey = -1;
  private lastTime = 0;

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
    this.hAo = new THREE.WebGLRenderTarget(16, 16, small);
    this.hAoB = new THREE.WebGLRenderTarget(16, 16, small);
    this.hC = new THREE.WebGLRenderTarget(16, 16, small);
    this.hD = new THREE.WebGLRenderTarget(16, 16, small);
    this.vA = new THREE.WebGLRenderTarget(16, 16, small);
    this.vB = new THREE.WebGLRenderTarget(16, 16, small);
    this.depth = new DepthGrabber(renderer);
    this.tNoise = { value: blueNoise() };

    const common = { depthTest: false, depthWrite: false, vertexShader: FULL_VERT };
    const shared = { tDepth: this.tDepth, uNF: this.uNF, uProj: this.uProj, uDof: this.uDof };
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

    /* ───── [镜头] 环境光遮蔽（半分辨率） ───── */
    this.aoMat = new THREE.ShaderMaterial({
      ...common,
      defines: { AO_N: 12 },
      uniforms: { ...shared, uTexel: { value: new THREE.Vector2() }, uAoInt: { value: 1 } },
      fragmentShader: /* glsl */ `
        precision highp float;
        varying vec2 vUv;
        ${DEPTH_GLSL}
        uniform vec2 uTexel;
        uniform float uAoInt;
        vec3 posAt(vec2 uv){ return viewPos(uv, linZ(texture2D(tDepth, uv).r)); }
        void main(){
          // 半分辨率像素中心落在 4 个全分辨率像素的角上：取左下那个像素的中心，最近点取样才不会左右摇摆。
          vec2 uv0 = vUv - 0.5 * uTexel;
          float Z = linZ(texture2D(tDepth, uv0).r);
          if (Z > 150.0) { gl_FragColor = vec4(1.0, min(Z, 6e4), 0.0, 1.0); return; }
          vec3 P = viewPos(uv0, Z);
          // 法线：左右、上下各取一个邻居，每个方向用差得少的那一边（物体边缘不会出错的法线）。
          vec3 pr = posAt(uv0 + vec2(uTexel.x, 0.0)) - P, pl = P - posAt(uv0 - vec2(uTexel.x, 0.0));
          vec3 pu = posAt(uv0 + vec2(0.0, uTexel.y)) - P, pd = P - posAt(uv0 - vec2(0.0, uTexel.y));
          vec3 dx = abs(pr.z) < abs(pl.z) ? pr : pl;
          vec3 dy = abs(pu.z) < abs(pd.z) ? pu : pd;
          vec3 n = normalize(cross(dx, dy));
          // 采样半径（米）随距离长：车内几厘米，车和石头大半米，远处一米多。
          float R = clamp(0.14 * Z, 0.08, 1.2);
          vec2 rad = R * 0.5 * vec2(uProj.x, uProj.y) / Z;
          // 4×4 交错旋转（下一步的 4×4 盒式模糊正好把它抹平）。
          vec2 fc = mod(floor(gl_FragCoord.xy), 4.0);
          float rot = (fc.x * 4.0 + fc.y + mod(fc.x + fc.y, 2.0) * 8.0) * 0.3927;
          float sum = 0.0;
          for (int i = 0; i < AO_N; i++) {
            float t = (float(i) + 0.5) / float(AO_N);
            float a = float(i) * 2.39996 + rot;
            vec2 suv = uv0 + vec2(cos(a), sin(a)) * t * rad;
            vec3 v = posAt(suv) - P;
            float vv = dot(v, v);
            float vn = dot(v, n);
            float f = max(R * R - vv, 0.0);
            sum += f * f * f * max((vn - 0.03 * R) / (0.02 * R * R + vv), 0.0);
          }
          float ao = max(0.0, 1.0 - sum * uAoInt * 5.0 / (pow(R, 6.0) * float(AO_N)));
          ao = mix(ao, 1.0, smoothstep(70.0, 140.0, Z));
          // 车内（1.5 m 以内）只留四成：内饰本来就暗，全量会把仪表台压黑。
          ao = mix(1.0, ao, 0.4 + 0.6 * smoothstep(0.8, 2.5, Z));
          gl_FragColor = vec4(ao, Z, 0.0, 1.0);
        }`,
    });
    this.aoBlurMat = new THREE.ShaderMaterial({
      ...common,
      uniforms: { tAo: { value: this.hAo.texture }, uHTexel: { value: new THREE.Vector2() } },
      fragmentShader: /* glsl */ `
        precision highp float;
        varying vec2 vUv;
        uniform sampler2D tAo;
        uniform vec2 uHTexel;
        void main(){
          vec4 c = texture2D(tAo, vUv);
          float Z = c.g;
          // 4 次线性取样（每次正好落在 2×2 像素的角上）= 4×4 盒式模糊；深度差大的不算。
          float s = 0.0, w = 0.0;
          for (int i = 0; i < 4; i++) {
            vec2 o = vec2(i == 0 || i == 2 ? -0.5 : 1.5, i < 2 ? -0.5 : 1.5);
            vec4 t = texture2D(tAo, vUv + o * uHTexel);
            float wt = max(0.0, 1.0 - abs(t.g - Z) / (0.08 * Z + 0.05));
            s += t.r * wt;
            w += wt;
          }
          gl_FragColor = vec4(w > 0.01 ? s / w : c.r, Z, 0.0, 1.0);
        }`,
    });
    /* ───── [镜头] 景深（半分辨率） ───── */
    this.prepMat = new THREE.ShaderMaterial({
      ...common,
      defines: {},
      uniforms: { ...shared, tMap: { value: this.target.texture }, tAoB: { value: this.hAoB.texture }, uAoK: { value: 1 } },
      fragmentShader: /* glsl */ `
        precision highp float;
        varying vec2 vUv;
        ${DEPTH_GLSL}
        uniform sampler2D tMap, tAoB;
        uniform float uAoK;
        void main(){
          // 半分辨率像素中心正好在 4 个全分辨率像素的角上：一次线性取样 = 2×2 平均。
          vec3 c = min(texture2D(tMap, vUv).rgb, vec3(64.0));
        #ifdef AO
          vec4 a = texture2D(tAoB, vUv);
          c *= mix(1.0, a.r, uAoK);
          float Z = a.g;
        #else
          float Z = linZ(texture2D(tDepth, vUv - 0.25 * vec2(dFdx(vUv.x), dFdy(vUv.y))).r);
        #endif
          gl_FragColor = vec4(c, cocOf(Z));
        }`,
    });
    this.gatherMat = new THREE.ShaderMaterial({
      ...common,
      defines: { DOF_N: 24 },
      uniforms: { tC: { value: this.hC.texture }, uHTexel: { value: new THREE.Vector2() }, uMaxR: { value: 4 } },
      fragmentShader: /* glsl */ `
        precision highp float;
        varying vec2 vUv;
        uniform sampler2D tC;
        uniform vec2 uHTexel;
        uniform float uMaxR;
        void main(){
          vec4 C = texture2D(tC, vUv);
          float cc = C.a;
          float cs = abs(cc);
          vec3 acc = C.rgb;
          float tot = 1.0;
          // 「以收代散」：每个取样点只有在它自己的弥散圆够大、能盖到这里时才算进来；
          // 比这里远的点，弥散圆最多按这里的两倍算（清楚的车身边上，远处的模糊背景不会渗进来）。
          for (int i = 0; i < DOF_N; i++) {
            float t = (float(i) + 0.5) / float(DOF_N);
            float r = sqrt(t) * uMaxR;
            float a = float(i) * 2.39996;
            vec4 S = texture2D(tC, vUv + vec2(cos(a), sin(a)) * r * uHTexel);
            float ss = abs(S.a);
            if (S.a > cc) ss = min(ss, cs * 2.0);
            float m = smoothstep(r - 0.5, r + 0.5, ss);
            acc += mix(acc / tot, S.rgb, m);
            tot += 1.0;
          }
          gl_FragColor = vec4(acc / tot, cc);
        }`,
    });
    /* ───── [镜头] 体积光（1/4 分辨率） ───── */
    this.volMat = new THREE.ShaderMaterial({
      ...common,
      defines: { VOL_N: 16 },
      uniforms: {
        ...shared,
        tShadow: { value: null },
        tNoise: this.tNoise,
        tHist: { value: null },
        uShadowView: { value: new THREE.Matrix4() },
        uReproj: { value: new THREE.Matrix4() },
        uCamY: { value: new THREE.Vector4() },
        uSunV: { value: new THREE.Vector3() },
        uVol: { value: new THREE.Vector4(70, 0.01, 0, 0.08) },
        uBias: { value: -0.0005 },
        uHistK: { value: 0 },
        uJit: { value: 0 },
      },
      fragmentShader: /* glsl */ `
        precision highp float;
        varying vec2 vUv;
        ${DEPTH_GLSL}
        uniform highp sampler2DShadow tShadow;
        uniform sampler2D tNoise, tHist;
        uniform mat4 uShadowView, uReproj;
        uniform vec4 uCamY, uVol;
        uniform vec3 uSunV;
        uniform float uBias, uHistK, uJit;
        void main(){
          float Z = linZ(texture2D(tDepth, vUv).r);
          vec3 P = viewPos(vUv, Z);
          float hit = length(P);
          vec3 dir = P / hit;
          float L = min(hit, uVol.x);
          float j = fract(texture2D(tNoise, gl_FragCoord.xy / 32.0).r + uJit);
          // 视空间里的直线 → 阴影贴图坐标、世界高度都是 t 的一次函数。
          vec3 s0 = (uShadowView * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
          vec3 sd = (uShadowView * vec4(dir, 0.0)).xyz;
          float yd = dot(uCamY.xyz, dir);
          float dt = L / float(VOL_N);
          float acc = 0.0;
          for (int i = 0; i < VOL_N; i++) {
            float t = (float(i) + j) * dt;
            vec3 sc = s0 + sd * t;
            bool inside = all(greaterThan(sc, vec3(0.0))) && all(lessThan(sc, vec3(1.0)));
            float lit = inside ? texture(tShadow, vec3(sc.xy, sc.z + uBias)) : 1.0;
            float y = uCamY.w + yd * t;
            acc += lit * exp(-max(y - uVol.z, 0.0) * uVol.w);
          }
          acc *= dt * uVol.y;
          // 相函数：Henyey-Greenstein g = 0.5 和各向同性混合（侧光时也看得到光柱），各向同性 = 1。
          float ct = dot(dir, uSunV);
          float g = 0.5;
          float hg = (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * ct, 1.5);
          float v = acc * mix(1.0, hg, 0.8);
          // 和上一帧混合（按相机运动重投影；画面外或刚切镜头不混）。
          vec4 pc = uReproj * vec4(dir * L, 1.0);
          vec2 puv = pc.xy / pc.w * 0.5 + 0.5;
          float k = (pc.w > 0.0 && all(greaterThan(puv, vec2(0.0))) && all(lessThan(puv, vec2(1.0)))) ? uHistK : 0.0;
          if (k > 0.0) v = mix(v, texture2D(tHist, puv).r, k);
          gl_FragColor = vec4(v, min(Z, 6e4), 0.0, 1.0);
        }`,
    });

    this.mat = new THREE.ShaderMaterial({
      ...common,
      defines: {},
      uniforms: {
        ...shared,
        tMap: { value: this.target.texture },
        tBloom: { value: this.qB.texture },
        tShaft: { value: this.qC.texture },
        tAoB: { value: this.hAoB.texture },
        tDof: { value: this.hD.texture },
        tVol: { value: this.vA.texture },
        tLut0: { value: null },
        tLut1: { value: null },
        tLut2: { value: null },
        uLutW: { value: new THREE.Vector3() },
        uLutK: { value: 0 },
        uBloom: { value: 0 },
        uHaze: { value: 0 },
        uShaft: { value: 0 },
        uFlare: { value: 0 },
        uBlur: { value: 0 },
        uVig: { value: 0.3 },
        uFlash: { value: 0 },
        uHeat: { value: this.heat },
        uHeatT: { value: 0 },
        uEdge: { value: this.edgeTint },
        uCentre: { value: this.centre },
        uSunUv: { value: this.sunUv },
        uSunCol: { value: this.sunColor },
        uAspect: { value: 1 },
        uTexel: { value: new THREE.Vector2(1 / 64, 1 / 64) },
        uHTexel: { value: new THREE.Vector2() },
        uQTexel: { value: new THREE.Vector2() },
        uExp: { value: 1 },
        uLift: { value: this.grade.lift },
        uGain: { value: this.grade.gain },
        uGamma: { value: 1 },
        uSat: { value: 1 },
        uCon: { value: 1 },
        uAoK: { value: 1 },
        uVolK: { value: 0 },
        uGrain: { value: 0 },
        uSeed: { value: 0 },
        uReproj: { value: new THREE.Matrix4() },
        uMb: { value: new THREE.Vector2() },
      },
      fragmentShader: /* glsl */ `
        precision highp float;
        varying vec2 vUv;
        ${DEPTH_GLSL}
        uniform sampler2D tMap, tBloom, tShaft, tAoB, tDof, tVol, tLut0, tLut1, tLut2;
        uniform float uBlur, uVig, uAspect, uFlash, uBloom, uHaze, uShaft, uFlare, uExp, uGamma, uSat, uCon;
        uniform float uAoK, uVolK, uGrain, uSeed, uLutK, uHeatT;
        uniform vec4 uHeat;
        uniform vec3 uEdge;
        uniform vec2 uCentre, uTexel, uHTexel, uQTexel, uSunUv, uMb;
        uniform vec3 uSunCol, uLift, uGain, uLutW;
        uniform mat4 uReproj;
        // FXAA 找边用的亮度：先按曝光做个简单的色调映射（在 HDR 上直接比亮度，亮天空边上会判断错）。
        float lumaT(vec3 c){ float l = dot(c, vec3(0.299, 0.587, 0.114)) * uExp; return l / (1.0 + l); }
        vec3 base(vec2 uv){
        #ifdef FXAA
          // 抗锯齿（FXAA，精简版）：多重采样之外再抹一遍高对比的边和透明贴图（草、树叶）的锯齿。
          vec3 rgbM = texture2D(tMap, uv).rgb;
          vec3 rgbNW = texture2D(tMap, uv + vec2(-1.0, -1.0) * uTexel).rgb;
          vec3 rgbNE = texture2D(tMap, uv + vec2(1.0, -1.0) * uTexel).rgb;
          vec3 rgbSW = texture2D(tMap, uv + vec2(-1.0, 1.0) * uTexel).rgb;
          vec3 rgbSE = texture2D(tMap, uv + vec2(1.0, 1.0) * uTexel).rgb;
          float lNW = lumaT(rgbNW), lNE = lumaT(rgbNE), lSW = lumaT(rgbSW), lSE = lumaT(rgbSE), lM = lumaT(rgbM);
          float lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE)));
          float lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
          if (lMax - lMin < max(0.04, lMax * 0.12)) return rgbM;
          vec2 dir = vec2(-((lNW + lNE) - (lSW + lSE)), ((lNW + lSW) - (lNE + lSE)));
          float red = max((lNW + lNE + lSW + lSE) * 0.03125, 0.0078125);
          float rcp = 1.0 / (min(abs(dir.x), abs(dir.y)) + red);
          dir = clamp(dir * rcp, -8.0, 8.0) * uTexel;
          vec3 a = 0.5 * (texture2D(tMap, uv - dir / 6.0).rgb + texture2D(tMap, uv + dir / 6.0).rgb);
          vec3 b = a * 0.5 + 0.25 * (texture2D(tMap, uv - dir * 0.5).rgb + texture2D(tMap, uv + dir * 0.5).rgb);
          float lB = lumaT(b);
          return (lB < lMin || lB > lMax) ? a : b;
        #else
          return texture2D(tMap, uv).rgb;
        #endif
        }
        // 低分辨率图（r = 值，g = 视空间深度）按深度感知上采样：4 个邻居里深度和这里接近的权重大，轮廓不渗光。
        float upsample(sampler2D t, vec2 uv, vec2 tex, float Z){
        #ifdef BILATERAL
          vec2 p = uv / tex - 0.5;
          vec2 f = fract(p);
          vec2 b = (floor(p) + 0.5) * tex;
          vec4 s00 = texture2D(t, b), s10 = texture2D(t, b + vec2(tex.x, 0.0));
          vec4 s01 = texture2D(t, b + vec2(0.0, tex.y)), s11 = texture2D(t, b + tex);
          vec4 w = vec4((1.0 - f.x) * (1.0 - f.y), f.x * (1.0 - f.y), (1.0 - f.x) * f.y, f.x * f.y);
          float e = 0.06 * Z + 0.05;
          w *= vec4(1.0 / (e + abs(s00.g - Z)), 1.0 / (e + abs(s10.g - Z)), 1.0 / (e + abs(s01.g - Z)), 1.0 / (e + abs(s11.g - Z)));
          return dot(w, vec4(s00.r, s10.r, s01.r, s11.r)) / max(dot(w, vec4(1.0)), 1e-6);
        #else
          return texture2D(t, uv).r;
        #endif
        }
        // 3D 调色查找表（横条 PNG：x = r + b × N，y = g）：两次线性取样 + 沿 b 插值。
        vec3 lut(sampler2D t, vec3 c){
          const float N = ${LUT_SIZE.toFixed(1)};
          float b = c.b * (N - 1.0);
          float b0 = floor(b);
          float b1 = min(b0 + 1.0, N - 1.0);
          vec2 rg = c.rg * (N - 1.0) + 0.5;
          vec3 x0 = texture2D(t, vec2((b0 * N + rg.x) / (N * N), rg.y / N)).rgb;
          vec3 x1 = texture2D(t, vec2((b1 * N + rg.x) / (N * N), rg.y / N)).rgb;
          return mix(x0, x1, b - b0);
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
        float hash(vec2 p){ vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
        void main(){
          // [特效 8] 加速时尾灯后方的热浪：局部、很轻的屏幕空间扰动（只扰动场景颜色，不扰动泛光和界面）。
          vec2 hUv = vUv;
          if (uHeat.w > 0.0) {
            vec2 hq = (vUv - uHeat.xy) * vec2(uAspect, 1.0) / max(uHeat.z, 1e-3);
            float hk = exp(-dot(hq, hq) * 1.6);
            if (hk > 0.01) {
              vec2 ph = vUv * vec2(uAspect, 1.0) / max(uHeat.z, 1e-3);
              float wob = sin(ph.y * 9.0 + uHeatT * 21.0 + sin(ph.x * 6.0 - uHeatT * 9.0) * 1.7);
              float wob2 = sin(ph.x * 13.0 - uHeatT * 17.0 + ph.y * 4.0);
              hUv += vec2(wob2 * 0.6, wob) * uHeat.w * hk;
            }
          }
          vec2 d = vUv - uCentre;
          vec2 dd = vec2(d.x * uAspect, d.y);
          float r = length(dd);
        #ifdef DEPTH
          float Z = linZ(texture2D(tDepth, vUv).r);
        #endif
          vec3 c;
        #ifdef MBLUR
          // 相机动态模糊：按深度把这个像素放回上一帧的相机里，沿两帧之间的位移取样。
          // 只算相机运动（车和车内跟着相机走，按深度挡掉：对焦距离以内的不糊）。
          vec4 pc = uReproj * vec4(viewPos(vUv, min(Z, 2000.0)), 1.0);
          vec2 vel = (vUv - (pc.xy / pc.w * 0.5 + 0.5)) * uMb.x;
          float vl = length(vel);
          // 最长 1.5% 屏幕；越靠近车（画面中心）越弱，只在边缘明显。
          vel *= min(1.0, 0.015 / max(vl, 1e-5)) * smoothstep(uMb.y, uMb.y * 1.8, Z) * smoothstep(0.12, 0.55, r);
          if (length(vel / uTexel) < 0.8) {
            c = base(hUv);
          } else {
            // 取样点落在近处（车、车内）的不要：背景拖影不会把车身颜色拖出来（否则车边上一圈重影）。
            vec3 acc = vec3(0.0);
            float wsum = 0.0;
            for (int i = 0; i < MBLUR; i++) {
              vec2 tuv = vUv + vel * ((float(i) + 0.5) / float(MBLUR) - 0.5);
              float w = step(uMb.y * 1.2, linZ(texture2D(tDepth, tuv).r));
              acc += texture2D(tMap, tuv).rgb * w;
              wsum += w;
            }
            c = wsum > 0.5 ? acc / wsum : base(hUv);
          }
        #else
          // 很轻的径向速度模糊：车附近完全清楚，只在画面边缘（low 档）。
          float k = uBlur * smoothstep(0.22, 0.8, r) * 0.035;
          if (k < 0.0005) {
            c = base(hUv);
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
        #endif
        #ifdef AO
          c *= mix(1.0, upsample(tAoB, vUv, uHTexel, Z), uAoK);
        #endif
        #ifdef DOF
          // 景深：按全分辨率深度算这个像素的弥散圆（轮廓清楚），大于约半个半分辨率像素就换成模糊图。
          float coc = abs(cocOf(Z));
          if (coc > 0.25) c = mix(c, texture2D(tDof, vUv).rgb, smoothstep(0.25, 1.1, coc));
        #endif
          c *= uExp;
          // 泛光 + 光柱 + 镜头光斑（HDR 里加，然后一起色调映射）。
          // [气氛] 整体柔光：原图拿掉 haze 那一份，由模糊图（亮部提取里已经加进去）补回来，总亮度不变、画面变柔。
          c = c * (1.0 - uHaze) + texture2D(tBloom, vUv).rgb * uBloom;
        #ifdef VOL
          // 体积光：穿过树缝的光柱和逆光尘雾（1/4 分辨率步进的结果）。
          c += uSunCol * upsample(tVol, vUv, uQTexel, Z) * uVolK;
        #endif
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
        #ifdef LUT
          // [镜头] 调色查找表（拟合「我们的画面 → 参考视频」，在上面的调色之后）。权重随生态区平滑变化。
          s = clamp(s, 0.0, 1.0);
          vec3 m = s * (1.0 - uLutW.x - uLutW.y - uLutW.z);
          if (uLutW.x > 0.001) m += lut(tLut0, s) * uLutW.x;
          if (uLutW.y > 0.001) m += lut(tLut1, s) * uLutW.y;
          if (uLutW.z > 0.001) m += lut(tLut2, s) * uLutW.z;
          s = mix(s, m, uLutK);
        #endif
          // 暗角（柔）。
          vec2 vq = (vUv - 0.5) * vec2(uAspect, 1.0);
          s *= 1.0 - uVig * smoothstep(0.35, 1.0, length(vq) * 1.25);
        #ifdef GRAIN
          // 胶片颗粒：很轻，中间调最明显，每帧换。
          float lg = dot(s, vec3(0.2126, 0.7152, 0.0722));
          s += (hash(gl_FragCoord.xy + uSeed) - 0.5) * uGrain * (0.35 + 2.6 * lg * (1.0 - lg));
        #endif
          // [特效 8] 车内加速：画面四周一层很淡的色光（加法，越靠边越明显）。
          s += uEdge * smoothstep(0.45, 1.15, length(vq) * 1.25);
          // The flash: a warm white burst, strongest towards the edges so the car stays readable.
          s = mix(s, vec3(1.0, 0.96, 0.86), uFlash * (0.18 + 0.5 * smoothstep(0.15, 0.85, r)));
          gl_FragColor = vec4(clamp(s, 0.0, 1.0), 1.0);
        #if defined(DEBUG_AO) && defined(AO)
          gl_FragColor = vec4(vec3(upsample(tAoB, vUv, uHTexel, Z)), 1.0);
        #endif
        #if defined(DEBUG_COC) && defined(DOF)
          float cd = cocOf(Z) / 6.0;
          gl_FragColor = vec4(max(cd, 0.0), max(-cd, 0.0), 0.0, 1.0);
        #endif
        #if defined(DEBUG_VOL) && defined(VOL)
          gl_FragColor = vec4(vec3(upsample(tVol, vUv, uQTexel, Z) * uVolK), 1.0);
        #endif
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
      for (const t of [this.qA, this.qB, this.qC, this.vA, this.vB]) t.setSize(qw, qh);
      const hw = Math.max(8, Math.round(w / 2));
      const hh = Math.max(8, Math.round(h / 2));
      for (const t of [this.hAo, this.hAoB, this.hC, this.hD]) t.setSize(hw, hh);
      this.volHistory = false;
    }
    this.mat.uniforms.uAspect.value = w / h;
    this.brightMat.uniforms.uAspect.value = w / h;
    (this.mat.uniforms.uTexel.value as THREE.Vector2).set(1 / w, 1 / h);
    (this.brightMat.uniforms.uTexel.value as THREE.Vector2).set(1 / w, 1 / h);
    (this.aoMat.uniforms.uTexel.value as THREE.Vector2).set(1 / w, 1 / h);
    const ht = new THREE.Vector2(1 / this.hAo.width, 1 / this.hAo.height);
    (this.mat.uniforms.uHTexel.value as THREE.Vector2).copy(ht);
    (this.aoBlurMat.uniforms.uHTexel.value as THREE.Vector2).copy(ht);
    (this.gatherMat.uniforms.uHTexel.value as THREE.Vector2).copy(ht);
    (this.mat.uniforms.uQTexel.value as THREE.Vector2).set(1 / this.vA.width, 1 / this.vA.height);
  }

  private pass(mat: THREE.ShaderMaterial, to: THREE.WebGLRenderTarget | null): void {
    this.quad.material = mat;
    this.renderer.setRenderTarget(to);
    this.renderer.render(this.scene, this.cam);
    this.status.passes++;
  }

  private setDefine(mat: THREE.ShaderMaterial, name: string, value: number | null): void {
    const d = mat.defines as Record<string, number | string>;
    if (value === null) {
      if (name in d) {
        delete d[name];
        mat.needsUpdate = true;
      }
    } else if (d[name] !== value) {
      d[name] = value;
      mat.needsUpdate = true;
    }
  }

  render(scene: THREE.Scene, camera: THREE.Camera): void {
    this.resize();
    const { canvasW, canvasH } = this.status;
    this.status.passes = 0;
    // Draw straight to the screen if the pass is off, or if the off-screen picture is not exactly the screen's size.
    if (!this.enabled || canvasW < 64 || canvasH < 64 || this.target.width !== canvasW || this.target.height !== canvasH) {
      this.depth.none();
      this.renderer.setRenderTarget(null);
      this.renderer.render(scene, camera);
      this.sceneTriangles = this.renderer.info.render.triangles;
      this.sceneCalls = this.renderer.info.render.calls;
      this.status.path = 'direct';
      this.havePrev = false;
      return;
    }
    const g = this.grade;
    const q = this.quality;
    const tier = LENS_TIER[q];
    const on = LENS.on;
    const cam = camera as THREE.PerspectiveCamera;
    const persp = cam.isPerspectiveCamera === true;
    this.frame++;
    // 两帧之间的真实时间：动态模糊按「固定快门」算（帧率低时每帧位移大，按 1/60 s 折算回来，不会越卡越糊）。
    const now = performance.now();
    const frameDt = this.lastTime > 0 ? Math.min(0.5, Math.max(0.001, (now - this.lastTime) / 1000)) : 1 / 60;
    this.lastTime = now;

    // ── 场景（不透明物体画完时顺带拷深度）──
    const depthFx = this.hdr && persp;
    if (depthFx) {
      this.depth.attach(scene);
      this.depth.begin(this.target, cam);
    } else this.depth.none();
    this.renderer.setRenderTarget(this.target);
    this.renderer.render(scene, camera);
    if (depthFx) this.depth.grab(); // 哨兵没触发（比如场景里没东西）时补拷一次
    this.sceneTriangles = this.renderer.info.render.triangles;
    this.sceneCalls = this.renderer.info.render.calls;
    const depthOk = depthFx && this.depth.ok;

    // ── 相机（共用 uniform）和「切镜头」判断 ──
    camera.updateMatrixWorld();
    const pe = cam.projectionMatrix.elements;
    if (persp) {
      this.uNF.value.set(cam.near, cam.far);
      this.uProj.value.set(pe[0], pe[5], pe[8], pe[9]);
    }
    this.tDepth.value = depthOk ? this.depth.texture : null;
    camera.getWorldPosition(_p);
    camera.getWorldQuaternion(_q);
    const cut = !this.havePrev || _p.distanceTo(this.prevPos) > 6 || _q.angleTo(this.prevQuat) > 0.35;
    // 当前视空间 → 上一帧裁剪空间。
    _m.multiplyMatrices(this.prevProj, this.prevView).multiply(camera.matrixWorld);

    const minDim = Math.min(canvasW, canvasH);
    const wantAo = depthOk && on.ao && tier.ao > 0 && LENS.ao > 0;
    const wantDof = depthOk && on.dof && tier.dof > 0 && LENS.dof > 0;
    const sun = this.sunLight;
    const shadowTex = sun && sun.castShadow && sun.shadow.map ? sun.shadow.map.depthTexture : null;
    const wantVol = depthOk && on.vol && tier.vol > 0 && LENS.vol > 0 && g.shafts > 0 && shadowTex !== null && shadowTex.compareFunction !== null;
    const wantMb = depthOk && on.mblur && tier.mblur > 0 && LENS.mblur > 0;

    // ── 对焦（Look 写 focusDist、cockpitK）──
    {
      const ck = Math.max(0, Math.min(1, this.cockpitK));
      const halfPx = minDim / 2;
      const farMax = LENS.dof * halfPx * THREE.MathUtils.lerp(0.0105, 0.0065, ck);
      const nearMax = LENS.dof * halfPx * THREE.MathUtils.lerp(0.012, 0.003, ck);
      const focus = THREE.MathUtils.lerp(Math.max(1.5, this.focusDist), 26, ck);
      const range = THREE.MathUtils.lerp(LENS.dofRange, 24, ck);
      this.uDof.value.set(focus, range, Math.min(farMax, 12), Math.min(nearMax, 12));
      this.gatherMat.uniforms.uMaxR.value = Math.max(1, Math.min(12, Math.max(farMax, nearMax)));
    }

    // ── 环境光遮蔽 ──
    if (wantAo) {
      this.setDefine(this.aoMat, 'AO_N', tier.ao);
      this.aoMat.uniforms.uAoInt.value = 1.3;
      this.pass(this.aoMat, this.hAo);
      this.pass(this.aoBlurMat, this.hAoB);
    }
    // ── 景深 ──
    if (wantDof) {
      this.setDefine(this.prepMat, 'AO', wantAo ? 1 : null);
      this.prepMat.uniforms.uAoK.value = LENS.ao;
      this.pass(this.prepMat, this.hC);
      this.setDefine(this.gatherMat, 'DOF_N', tier.dof);
      this.pass(this.gatherMat, this.hD);
    }
    // ── 体积光 ──
    let volTex: THREE.Texture | null = null;
    if (wantVol && sun && shadowTex) {
      this.setDefine(this.volMat, 'VOL_N', tier.vol);
      const u = this.volMat.uniforms;
      u.tShadow.value = shadowTex;
      (u.uShadowView.value as THREE.Matrix4).multiplyMatrices(sun.shadow.matrix, camera.matrixWorld);
      (u.uReproj.value as THREE.Matrix4).copy(_m);
      const me = camera.matrixWorld.elements;
      (u.uCamY.value as THREE.Vector4).set(me[1], me[5], me[9], me[13]);
      _v.copy(this.sunDirWorld).transformDirection(camera.matrixWorldInverse);
      (u.uSunV.value as THREE.Vector3).copy(_v);
      // 步进到 70 m（阴影框以内），贴地雾层：车下 1 m 起，往上每 9 m 降到 1/e。
      (u.uVol.value as THREE.Vector4).set(q === 'high' ? 70 : 48, 0.0012, this.groundY + 1, 1 / 9);
      u.uBias.value = sun.shadow.bias - 0.0003;
      const frozen = frozenTime();
      u.uJit.value = frozen ? 0 : (this.frame * 0.618034) % 1;
      const src = this.volFlip ? this.vB : this.vA;
      const dst = this.volFlip ? this.vA : this.vB;
      u.tHist.value = src.texture;
      u.uHistK.value = cut || !this.volHistory || frozen ? 0 : 0.8;
      this.pass(this.volMat, dst);
      this.volFlip = !this.volFlip;
      this.volHistory = true;
      volTex = dst.texture;
    } else this.volHistory = false;

    // ── 泛光（和原来一样），没有体积光时退回径向光柱 ──
    const glow = Math.max(0, Math.min(1, this.sunGlow));
    const effects = q !== 'low';
    const wantShafts = effects && !wantVol && glow > 0.02 && g.shafts > 0;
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
        this.shaftMat.uniforms.uJitter.value = frozenTime() ? 0 : (this.shaftMat.uniforms.uJitter.value + 0.618) % 1;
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

    // ── 合成 ──
    const luts = on.lut && LENS.lut > 0 ? lutTextures() : null;
    const lw = this.lutW;
    const lutOk = luts !== null && lw.x + lw.y + lw.z > 0.001;
    const grain = on.grain && tier.grain && LENS.grain > 0;
    // [性能 9] 合成着色器的开关组合：先拼一个数字键，和上一帧一样就什么都不做（原来每帧 JSON.stringify + Object.entries，
    // 每帧几 KB 垃圾）。只有组合变了才重设 defines、重建状态字符串。
    const dbg = LENS.debug;
    const mbN = wantMb ? tier.mblur : 0;
    const flags =
      (on.aa ? 1 : 0) | (wantDof || wantMb || wantAo || volTex ? 2 : 0) | (wantAo ? 4 : 0) | (wantDof ? 8 : 0) | (volTex ? 16 : 0) |
      (tier.bilateral ? 32 : 0) | (lutOk ? 64 : 0) | (grain ? 128 : 0) | (dbg === 'ao' ? 256 : 0) | (dbg === 'coc' ? 512 : 0) | (dbg === 'vol' ? 1024 : 0);
    const key = flags * 64 + mbN;
    if (key !== this.compositeKey) {
      this.compositeKey = key;
      const defs: Record<string, number | null> = {
        FXAA: flags & 1 ? 1 : null,
        DEPTH: flags & 2 ? 1 : null,
        AO: flags & 4 ? 1 : null,
        DOF: flags & 8 ? 1 : null,
        VOL: flags & 16 ? 1 : null,
        MBLUR: wantMb ? tier.mblur : null,
        BILATERAL: flags & 32 ? 1 : null,
        LUT: flags & 64 ? 1 : null,
        GRAIN: flags & 128 ? 1 : null,
        DEBUG_AO: flags & 256 ? 1 : null,
        DEBUG_COC: flags & 512 ? 1 : null,
        DEBUG_VOL: flags & 1024 ? 1 : null,
      };
      for (const [k, v] of Object.entries(defs)) this.setDefine(this.mat, k, v);
      this.mat.needsUpdate = true;
      this.status.lens = Object.entries(defs)
        .filter(([, v]) => v !== null)
        .map(([k]) => k)
        .join(' ');
    }
    this.status.focus = Math.round(this.uDof.value.x * 100) / 100;
    this.status.cockpit = Math.round(this.cockpitK * 100) / 100;
    const u = this.mat.uniforms;
    u.uBloom.value = effects ? 1 : 0;
    u.uHaze.value = effects ? g.haze : 0;
    u.uShaft.value = wantShafts ? g.shafts * glow : 0;
    u.uFlare.value = effects ? g.flare * glow : 0;
    u.uBlur.value = this.blur;
    u.uVig.value = on.vig ? this.vignette : 0;
    u.uFlash.value = Math.min(1, this.flash);
    u.uHeatT.value = (performance.now() / 1000) % 1000;
    u.uExp.value = g.exposure;
    u.uGamma.value = g.gamma;
    u.uSat.value = g.saturation;
    u.uCon.value = g.contrast;
    u.uAoK.value = LENS.ao;
    u.tVol.value = volTex;
    // 体积光强度：跟着赛道预设的「光柱」量走（秋林 0.55、雪林 0.75……）。
    u.uVolK.value = LENS.vol * g.shafts * 3.2;
    u.uGrain.value = LENS.grain;
    u.uSeed.value = frozenTime() ? 0 : (this.frame % 64) * 17.31;
    if (luts && lutOk) {
      const ready = (t: THREE.Texture): boolean => t.userData.ready === true;
      u.tLut0.value = luts[0];
      u.tLut1.value = luts[1];
      u.tLut2.value = luts[2];
      (u.uLutW.value as THREE.Vector3).set(ready(luts[0]) ? lw.x : 0, ready(luts[1]) ? lw.y : 0, ready(luts[2]) ? lw.z : 0);
      u.uLutK.value = LENS.lut;
    }
    (u.uReproj.value as THREE.Matrix4).copy(_m);
    // 快门：比赛中高速时边缘轻微；切镜头那一帧不糊。对焦距离 × 1.15 以内（车、车内）不糊。
    (u.uMb.value as THREE.Vector2).set(cut ? 0 : LENS.mblur * Math.min(2, 1 / 60 / frameDt), Math.max(2.2, this.focusDist * 1.15 + 1.5) * (1 - this.cockpitK) + 1.6 * this.cockpitK);
    this.pass(this.mat, null);
    this.status.path = 'post';
    this.status.w = this.target.width;
    this.status.h = this.target.height;

    // 记下这一帧的相机。
    this.prevView.copy(camera.matrixWorldInverse);
    this.prevProj.copy(cam.projectionMatrix);
    this.prevPos.copy(_p);
    this.prevQuat.copy(_q);
    this.havePrev = true;
  }

  /** [性能 9] 预编译 9 个后期着色器（按当前开关组合；不然第一帧才同步编译，开局卡一下）。 */
  warm(): void {
    const mats = [this.mat, this.brightMat, this.blurMat, this.shaftMat, this.aoMat, this.aoBlurMat, this.prepMat, this.gatherMat, this.volMat];
    try {
      for (const m of mats) {
        this.quad.material = m;
        this.renderer.compile(this.scene, this.cam);
      }
    } catch {
      /* 编译不了的第一次画时照常编 */
    } finally {
      this.quad.material = this.mat;
    }
  }

  dispose(): void {
    this.target.dispose();
    for (const t of [this.qA, this.qB, this.qC, this.hAo, this.hAoB, this.hC, this.hD, this.vA, this.vB]) t.dispose();
    for (const m of [this.mat, this.brightMat, this.blurMat, this.shaftMat, this.aoMat, this.aoBlurMat, this.prepMat, this.gatherMat, this.volMat]) m.dispose();
    this.depth.dispose();
    this.quad.geometry.dispose();
  }
}

const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _v = new THREE.Vector3();
