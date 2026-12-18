/**
 * [性能 9] 太阳阴影图：静态部分缓存，会动的东西每帧补画（画面和原来一样）。
 *
 * 原来每帧把阴影框（high：车前方 ±75 m，4096²）里所有投影物体（树、草、石头、路边物品、地形……约 70 次绘制、
 * 30 万三角形、1600 万像素）重新画一遍。其中真正每帧在动的只有车（玩家车、幽灵车、车库里的车），
 * 别的都不动（树随风摆，摆幅每帧不到 1 cm）。
 *
 * 现在：
 * - 静态帧（每 `every` 帧一次，或者阴影框要挪、太阳方向变了、阴影图换了）：照原样画「除了会动的根节点以外」的全部
 *   投影物体（整张清除 + 整框），然后把深度拷一份到缓存图 A。阴影框只在静态帧挪（按像素对齐，和原来一样），
 *   中间几帧框留在原处（最多落后几十厘米，框比镜头看到的范围大得多）。
 * - 每帧：先把上一帧车画过的那一小块从 A 拷回来（擦掉上一帧的车影），再只画会动的东西（视口和视锥都缩到它们
 *   在光坐标里的那一小块）。深度取最小，结果和全部一起画完全相同。
 * - 树随风摆在阴影里按 60/every 赫兹更新（every = 4 时 15 Hz，每次移动不到一个阴影像素）。
 * - 另外：画阴影时关颜色写入（只用深度纹理），颜色附件用 8 位单通道（three 默认 RGBA8，4096² 白占 64 MB）。
 *
 * 调试：`window.__shadowCache`（on = false 退回每帧全画；every 静态帧间隔；stats 计数）。
 */
import * as THREE from 'three';

export const SHADOW_CACHE = {
  on: true,
  /** 静态部分每几帧重画一次。 */
  every: 4,
  /** 阴影框中心想去的位置离现在超过这么多米就立刻挪（静态帧）。 */
  maxLag: 3,
  stats: { staticFrames: 0, frames: 0, dynTexels: 0, restoreTexels: 0 },
};
if (typeof window !== 'undefined') (window as unknown as { __shadowCache?: typeof SHADOW_CACHE }).__shadowCache = SHADOW_CACHE;

type FbProps = { __webglFramebuffer?: WebGLFramebuffer };
type Rect = { x0: number; y0: number; x1: number; y1: number };

const _m = new THREE.Matrix4();
const _full = new THREE.Matrix4();
const _s = new THREE.Sphere();
const _c = new THREE.Vector3();

export class ShadowCache {
  /** 会动的投影物体的根节点（Game 放：sessionGroup，里面是车、幽灵车、车库的车）。 */
  readonly dynamic: THREE.Object3D[] = [];
  /** 只用来把 dynamic 交给 three 的阴影渲染遍历（children 直接指过去，不改父子关系）。 */
  private readonly dynRoot = new THREE.Object3D();
  private cache: THREE.WebGLRenderTarget | null = null;
  private cacheFor: THREE.RenderTarget | null = null;
  private readonly cachedLight = new THREE.Vector3(Infinity, 0, 0);
  private readonly cachedTarget = new THREE.Vector3(Infinity, 0, 0);
  private since = 1e9;
  private sinceStatic = 0;
  /** 下一次阴影渲染的模式：整框（静态）或者一块（动的东西）。 */
  private sub: Rect | null = null;
  private prev: Rect | null = null;
  private readonly boxCentre = new THREE.Vector3(Infinity, 0, 0);
  private readonly boxDir = new THREE.Vector3();
  private half = 75;
  /** three 的阴影渲染在调 updateMatrices 之前就按它设视口，所以要在每次渲染之前设好（setSub）。 */
  private vp!: THREE.Vector4;

  private setSub(r: Rect | null): void {
    this.sub = r;
    if (r) this.vp.set(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0);
    else this.vp.set(0, 0, 1, 1);
  }

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly light: THREE.DirectionalLight,
  ) {
    const shadow = light.shadow;
    // 光的正交相机：sub 为 null 时整框；否则缩到这一块（视口同一块，像素位置和整张图一样），
    // 着色器用的 shadow.matrix 始终是整张图的映射。
    const origUpdate = shadow.updateMatrices.bind(shadow);
    const vp = (this.vp = (shadow as unknown as { _viewports: THREE.Vector4[] })._viewports[0]);
    shadow.updateMatrices = (l: THREE.Light): void => {
      const cam = shadow.camera;
      const h = this.half;
      cam.left = -h;
      cam.right = h;
      cam.top = h;
      cam.bottom = -h;
      cam.updateProjectionMatrix();
      origUpdate(l);
      const r = this.sub;
      if (!r) return;
      _full.copy(shadow.matrix);
      cam.left = -h + 2 * h * r.x0;
      cam.right = -h + 2 * h * r.x1;
      cam.bottom = -h + 2 * h * r.y0;
      cam.top = -h + 2 * h * r.y1;
      cam.updateProjectionMatrix();
      origUpdate(l);
      shadow.matrix.copy(_full);
    };

    const sm = renderer.shadowMap;
    const origRender = sm.render.bind(sm);
    const cb = renderer.state.buffers.color;
    sm.render = (lights, scene, camera) => {
      if (!sm.enabled || (!sm.autoUpdate && !sm.needsUpdate) || lights.length === 0) return origRender(lights, scene, camera);
      cb.setMask(false);
      cb.setLocked(true);
      try {
        this.render(origRender, lights, scene, camera);
      } finally {
        cb.setLocked(false);
        cb.setMask(true);
        this.setSub(null);
      }
    };
  }

  /** 阴影框的半宽（米，随画质档）。 */
  setHalf(h: number): void {
    if (h !== this.half) {
      this.half = h;
      this.since = 1e9;
    }
  }

  /**
   * Look 每帧调用：centre = 阴影框中心想去的位置（已按像素对齐），dir = 太阳方向。返回 true 表示这一帧挪框
   * （调用方去摆灯）；false 表示框留在原处（上一次静态帧的位置）。
   */
  wantMove(centre: THREE.Vector3, dir: THREE.Vector3): boolean {
    const move =
      !SHADOW_CACHE.on ||
      this.since >= SHADOW_CACHE.every - 1 ||
      centre.distanceToSquared(this.boxCentre) > SHADOW_CACHE.maxLag * SHADOW_CACHE.maxLag ||
      dir.distanceToSquared(this.boxDir) > 1e-12;
    if (move) {
      this.boxCentre.copy(centre);
      this.boxDir.copy(dir);
      this.since = 0;
    } else this.since++;
    return move;
  }

  private render(origRender: THREE.WebGLShadowMap['render'], lights: THREE.Light[], scene: THREE.Object3D, camera: THREE.Camera): void {
    const light = this.light;
    const map = light.shadow.map;
    if (!SHADOW_CACHE.on || lights.length !== 1 || lights[0] !== light || !map || !light.castShadow) {
      this.setSub(null);
      origRender(lights, scene as THREE.Scene, camera);
      this.since = 1e9;
      this.cachedLight.set(Infinity, 0, 0);
      return;
    }
    const r = this.renderer;
    const sm = r.shadowMap;
    const needs = sm.needsUpdate;
    SHADOW_CACHE.stats.frames++;
    // 缓存图：和阴影图一样大小、一样的深度格式。
    if (this.cacheFor !== map || !this.cache || this.cache.width !== map.width) {
      this.cache?.depthTexture?.dispose();
      this.cache?.dispose();
      const t = new THREE.WebGLRenderTarget(map.width, map.height, { format: THREE.RedFormat, type: THREE.UnsignedByteType, generateMipmaps: false });
      const d = new THREE.DepthTexture(map.width, map.height, THREE.UnsignedIntType);
      d.format = THREE.DepthFormat;
      d.minFilter = THREE.NearestFilter;
      d.magFilter = THREE.NearestFilter;
      t.depthTexture = d;
      t.texture.name = 'sun.shadowCache';
      this.cache = t;
      this.cacheFor = map;
      this.cachedLight.set(Infinity, 0, 0);
    }
    light.updateMatrixWorld();
    light.target.updateMatrixWorld();
    _c.setFromMatrixPosition(light.target.matrixWorld);
    const lp = _m.copy(light.matrixWorld).elements;
    // 静态帧：框挪了，或者离上一次静态帧已经 every 帧（树随风摆要跟上；车停着、框不挪时也一样）。
    const stat =
      this.cachedLight.x !== lp[12] || this.cachedLight.y !== lp[13] || this.cachedLight.z !== lp[14] || !this.cachedTarget.equals(_c) || ++this.sinceStatic >= SHADOW_CACHE.every;
    const dyn = this.dynamic.filter((o) => o.parent !== null);

    if (stat) {
      // 静态帧：会动的藏起来，整框画一遍（three 原样：整张清除、按光的视锥裁剪）。
      const vis = dyn.map((o) => o.visible);
      for (const o of dyn) o.visible = false;
      this.setSub(null);
      origRender(lights, scene as THREE.Scene, camera);
      dyn.forEach((o, i) => (o.visible = vis[i]));
      this.cachedLight.set(lp[12], lp[13], lp[14]);
      this.cachedTarget.copy(_c);
      this.prev = null;
      this.sinceStatic = 0;
      SHADOW_CACHE.stats.staticFrames++;
    }

    // 会动的东西这一帧在光坐标里占的那一块（按像素对齐）。
    const cur = this.dynamicRect(dyn, map.width);
    const restore = stat ? null : unionRect(this.prev, cur);
    // three 的阴影渲染开头会清整张图：换成「把要擦的那块从缓存拷回来」（静态帧则是把整张拷进缓存）。
    const cache = this.cache;
    const props = r.properties as unknown as { get(o: object): FbProps };
    if (!props.get(cache).__webglFramebuffer) r.initRenderTarget(cache);
    const clear = r.clear;
    r.clear = (): void => {
      const mFb = props.get(map).__webglFramebuffer;
      const cFb = props.get(cache).__webglFramebuffer;
      if (!mFb || !cFb) return;
      if (stat) blitDepth(r, mFb, cFb, mFb, null, map.width);
      else if (restore) {
        blitDepth(r, cFb, mFb, mFb, restore, map.width);
        SHADOW_CACHE.stats.restoreTexels += (restore.x1 - restore.x0) * (restore.y1 - restore.y0) * map.width * map.width;
      }
    };
    this.setSub(cur ?? { x0: 0, y0: 0, x1: 1 / map.width, y1: 1 / map.width });
    (this.dynRoot as unknown as { children: THREE.Object3D[] }).children = cur ? dyn : [];
    if (needs) sm.needsUpdate = true; // 第一次 origRender 把它清了；这一趟还要画
    try {
      origRender(lights, this.dynRoot as unknown as THREE.Scene, camera);
    } finally {
      r.clear = clear;
      (this.dynRoot as unknown as { children: THREE.Object3D[] }).children = [];
    }
    if (cur) SHADOW_CACHE.stats.dynTexels += (cur.x1 - cur.x0) * (cur.y1 - cur.y0) * map.width * map.width;
    this.prev = cur;
  }

  /** 会动的投影网格的包围球投到光坐标里的包围矩形（0..1，按像素对齐，外扩 1 像素）；没有就 null。 */
  private dynamicRect(roots: THREE.Object3D[], size: number): Rect | null {
    const cam = this.light.shadow.camera;
    // 整框的光相机（和 updateMatrices 里整框那一步一样）。
    const h = this.half;
    cam.left = -h;
    cam.right = h;
    cam.top = h;
    cam.bottom = -h;
    cam.updateProjectionMatrix();
    cam.position.setFromMatrixPosition(this.light.matrixWorld);
    cam.lookAt(_c.setFromMatrixPosition(this.light.target.matrixWorld));
    cam.updateMatrixWorld();
    _m.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    let u0 = Infinity;
    let v0 = Infinity;
    let u1 = -Infinity;
    let v1 = -Infinity;
    const k = 1 / h; // 米 → ndc
    const visit = (o: THREE.Object3D): void => {
      if (!o.visible) return;
      const m = o as THREE.Mesh;
      if (m.isMesh && m.castShadow && m.geometry) {
        const g = m.geometry;
        if (!g.boundingSphere) g.computeBoundingSphere();
        _s.copy(g.boundingSphere!).applyMatrix4(m.matrixWorld);
        _c.copy(_s.center).applyMatrix4(_m);
        const rr = _s.radius * k;
        if (_c.x - rr < u0) u0 = _c.x - rr;
        if (_c.x + rr > u1) u1 = _c.x + rr;
        if (_c.y - rr < v0) v0 = _c.y - rr;
        if (_c.y + rr > v1) v1 = _c.y + rr;
      }
      for (const ch of o.children) visit(ch);
    };
    for (const r of roots) visit(r);
    if (u0 === Infinity) return null;
    const pad = 1 / size;
    const x0 = Math.max(0, Math.floor(((u0 + 1) / 2 - pad) * size) / size);
    const y0 = Math.max(0, Math.floor(((v0 + 1) / 2 - pad) * size) / size);
    const x1 = Math.min(1, Math.ceil(((u1 + 1) / 2 + pad) * size) / size);
    const y1 = Math.min(1, Math.ceil(((v1 + 1) / 2 + pad) * size) / size);
    if (x1 <= x0 || y1 <= y0) return null;
    return { x0, y0, x1, y1 };
  }

  dispose(): void {
    this.cache?.depthTexture?.dispose();
    this.cache?.dispose();
    this.cache = null;
    this.cacheFor = null;
  }
}

const unionRect = (a: Rect | null, b: Rect | null): Rect | null => {
  if (!a) return b;
  if (!b) return a;
  return { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };
};

/** 深度拷贝（像素一一对应）。rect 为 null 时整张。拷完把画图目标绑回 drawBack。 */
function blitDepth(r: THREE.WebGLRenderer, from: WebGLFramebuffer, to: WebGLFramebuffer, drawBack: WebGLFramebuffer, rect: Rect | null, size: number): void {
  const gl = r.getContext() as WebGL2RenderingContext;
  const st = r.state;
  const x0 = rect ? Math.round(rect.x0 * size) : 0;
  const y0 = rect ? Math.round(rect.y0 * size) : 0;
  const x1 = rect ? Math.round(rect.x1 * size) : size;
  const y1 = rect ? Math.round(rect.y1 * size) : size;
  st.setScissorTest(false);
  st.bindFramebuffer(gl.READ_FRAMEBUFFER, from);
  st.bindFramebuffer(gl.DRAW_FRAMEBUFFER, to);
  gl.blitFramebuffer(x0, y0, x1, y1, x0, y0, x1, y1, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
  st.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
  st.bindFramebuffer(gl.DRAW_FRAMEBUFFER, drawBack);
}
