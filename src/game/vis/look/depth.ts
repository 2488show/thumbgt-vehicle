/**
 * 场景深度图（[镜头] 第 4 轮实现）。
 *
 * 后期管线（Post.ts）把场景画进多重采样的 HDR 离屏图。这里在**不透明物体画完、半透明物体开画之前**，
 * 把那张图的深度「拷」（blitFramebuffer）到一张单采样的深度纹理里：
 *   - 半透明物体（软粒子、尘雾等）在同一帧里就能读到这一帧的不透明深度（没有一帧延迟，也没有读写同一张图的反馈环）；
 *   - 后期（景深、环境光遮蔽、体积光、动态模糊）在场景画完后读同一张。
 *
 * 拷贝的时机用一个「哨兵」物体：一个看不见的退化三角形，标成半透明、renderOrder 极小，所以它是半透明列表里第一个画的，
 * three 画它之前调用它的 onBeforeRender，那时候所有不透明物体都已经画完。只在当前渲染目标是后期的离屏图时才拷
 * （后视镜之类的别的渲染会跳过）。多一次绘制调用（退化三角形，不出像素）。
 *
 * 读的一方（软粒子、雾、体积光等）在 texture 为 null 时要能退化处理（low 档、直接画到屏幕时都是 null）。
 * 深度值是普通的非线性深度（0..1，透视投影）。还原成视空间距离：
 *   viewZ = near * far / (far - d * (far - near))      （正数，米）
 * 采样用最近点（NearestFilter），不要线性插值。
 */
import * as THREE from 'three';

export interface SceneDepth {
  texture: THREE.Texture | null;
  near: number;
  far: number;
  resolution: THREE.Vector2;
}

const current: SceneDepth = { texture: null, near: 0.1, far: 1000, resolution: new THREE.Vector2(1, 1) };

export const getSceneDepth = (): SceneDepth => current;

/** 只给 A 包（后期管线）调用。 */
export const setSceneDepth = (d: Partial<SceneDepth>): void => {
  Object.assign(current, d);
};

type FbProps = { __webglFramebuffer?: WebGLFramebuffer; __webglMultisampledFramebuffer?: WebGLFramebuffer };

/**
 * 深度拷贝器：Post 持有一个，`attach(scene)` 把哨兵放进场景，每帧 `begin(source, camera)` 之后渲染场景即可。
 */
export class DepthGrabber {
  /** 单采样、带深度纹理的目标（颜色附件不用，最小尺寸跟随源）。 */
  target: THREE.WebGLRenderTarget;
  texture: THREE.DepthTexture;
  private readonly sentinel: THREE.Mesh;
  private source: THREE.WebGLRenderTarget | null = null;
  /** 这一帧拷过没有（没拷时 Post 在场景画完后补拷一次）。 */
  grabbed = false;
  ok = true;

  constructor(private readonly renderer: THREE.WebGLRenderer) {
    const made = DepthGrabber.make(16, 16);
    this.texture = made.texture;
    this.target = made.target;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0, 0, 0, 0], 3));
    const m = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, depthTest: false, colorWrite: false });
    this.sentinel = new THREE.Mesh(g, m);
    this.sentinel.name = 'lens:depthSentinel';
    this.sentinel.frustumCulled = false;
    this.sentinel.renderOrder = -1e9;
    this.sentinel.onBeforeRender = (r) => {
      if (this.source && r.getRenderTarget() === this.source) this.grab();
    };
  }

  private static make(w: number, h: number): { texture: THREE.DepthTexture; target: THREE.WebGLRenderTarget } {
    const texture = new THREE.DepthTexture(w, h, THREE.UnsignedIntType);
    texture.format = THREE.DepthFormat;
    texture.minFilter = THREE.NearestFilter;
    texture.magFilter = THREE.NearestFilter;
    const target = new THREE.WebGLRenderTarget(w, h, {
      depthBuffer: true,
      depthTexture: texture,
      type: THREE.UnsignedByteType,
      samples: 0,
    });
    target.texture.name = 'lens:depthCopyColor';
    return { texture, target };
  }

  /** 把哨兵挂进场景（每帧调用也没关系：已经在场景里就不动）。 */
  attach(scene: THREE.Scene): void {
    if (this.sentinel.parent !== scene) scene.add(this.sentinel);
  }

  /** 每帧渲染场景之前：指定要拷谁的深度。 */
  begin(source: THREE.WebGLRenderTarget, camera: THREE.PerspectiveCamera): void {
    this.source = source;
    this.grabbed = false;
    if (this.target.width !== source.width || this.target.height !== source.height) {
      // [收尾] 不用 setSize：three r185 的 RenderTarget.setSize 不管深度纹理，窗口改尺寸（横竖屏切换）以后
      // 深度纹理还是旧尺寸，拷贝目标的附件尺寸不一致，每帧报 GL_INVALID_FRAMEBUFFER_OPERATION、深度图失效。
      // 尺寸变了就整套重建（只在改尺寸那一帧发生）。
      this.target.dispose();
      this.texture.dispose();
      const made = DepthGrabber.make(source.width, source.height);
      this.texture = made.texture;
      this.target = made.target;
    }
    current.texture = this.ok ? this.texture : null;
    current.near = camera.near;
    current.far = camera.far;
    current.resolution.set(source.width, source.height);
  }

  /** 这一帧不走后期（直接画到屏幕）：深度不可用。 */
  none(): void {
    this.source = null;
    current.texture = null;
  }

  /** 把源的深度拷过来（哨兵调用；没触发时 Post 在场景画完后补一次）。 */
  grab(): void {
    if (this.grabbed || !this.source || !this.ok) return;
    this.grabbed = true;
    const r = this.renderer;
    const gl = r.getContext() as WebGL2RenderingContext;
    if (!(gl as { blitFramebuffer?: unknown }).blitFramebuffer) {
      this.ok = false;
      current.texture = null;
      return;
    }
    const props = r.properties as unknown as { get(o: object): FbProps };
    if (!props.get(this.target).__webglFramebuffer) r.initRenderTarget(this.target);
    const sp = props.get(this.source);
    const src = sp.__webglMultisampledFramebuffer ?? sp.__webglFramebuffer;
    const dst = props.get(this.target).__webglFramebuffer;
    if (!src || !dst) return;
    const st = r.state;
    const w = this.source.width;
    const h = this.source.height;
    st.bindFramebuffer(gl.READ_FRAMEBUFFER, src);
    st.bindFramebuffer(gl.DRAW_FRAMEBUFFER, dst);
    gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
    st.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    st.bindFramebuffer(gl.DRAW_FRAMEBUFFER, src);
  }

  dispose(): void {
    this.sentinel.removeFromParent();
    this.sentinel.geometry.dispose();
    (this.sentinel.material as THREE.Material).dispose();
    this.target.dispose();
    this.texture.dispose();
    if (current.texture === this.texture) current.texture = null;
  }
}
