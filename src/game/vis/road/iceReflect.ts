/**
 * 冰面的平面反射（只在高档、镜头靠近冰面时才画）：
 * 用一台关于冰面水平面镜像的相机，把整个场景画进半分辨率的渲染目标，路面着色器按投影坐标取样。
 * 挂在路面材质的 onBeforeRender 上，所以不需要改 Game.ts。做法和 three 的 Reflector 一样（斜裁剪面）。
 */
import * as THREE from 'three';
import type { TrackSpline } from '../../../core/track/TrackSpline';
import { seeAllLayers } from '../layers';

export interface IceZone {
  /** 冰面中点（世界坐标），用来判断镜头离得近不近。 */
  cx: number;
  cz: number;
  /** 冰面的平均高度（反射平面）。 */
  y: number;
  /** 冰面的大致半径（米）。 */
  r: number;
}

/** 找出赛道上所有冰面段（looseSurfaceAt 返回 'ice' 的连续路段）。 */
export const findIceZones = (track: TrackSpline): IceZone[] => {
  const zones: IceZone[] = [];
  const step = 2;
  let cur: { xs: number; zs: number; ys: number; n: number; pts: THREE.Vector3[] } | null = null;
  const sm = track.sample(0);
  const flush = (): void => {
    if (!cur || cur.n < 2) return;
    const cx = cur.xs / cur.n;
    const cz = cur.zs / cur.n;
    let r = 0;
    for (const p of cur.pts) r = Math.max(r, Math.hypot(p.x - cx, p.z - cz));
    zones.push({ cx, cz, y: cur.ys / cur.n, r: r + 8 });
  };
  for (let s = 0; s < track.length; s += step) {
    const ice = track.looseSurfaceAt(s, 0) === 'ice' || track.looseSurfaceAt(s, 2) === 'ice' || track.looseSurfaceAt(s, -2) === 'ice';
    if (ice) {
      track.sample(s, sm);
      cur ??= { xs: 0, zs: 0, ys: 0, n: 0, pts: [] };
      cur.xs += sm.position.x;
      cur.zs += sm.position.z;
      cur.ys += sm.position.y;
      cur.n++;
      cur.pts.push(sm.position.clone());
    } else if (cur) {
      flush();
      cur = null;
    }
  }
  flush();
  return zones;
};

/**
 * 沿路的冰面遮罩：一行纹理，横坐标是 s / 赛道长度；R 是左半边（u < 0.5）、G 是右半边。
 * 线性过滤，边界自然有约 1 米的过渡（着色器再用噪声把边打散）。
 */
export const buildIceMask = (track: TrackSpline): { tex: THREE.DataTexture; any: boolean } => {
  const W = Math.min(4096, Math.max(16, Math.ceil(track.length)));
  const data = new Uint8Array(W * 4);
  let any = false;
  for (let i = 0; i < W; i++) {
    const s = ((i + 0.5) / W) * track.length;
    const l = track.looseSurfaceAt(s, 2) === 'ice';
    const r = track.looseSurfaceAt(s, -2) === 'ice';
    data[i * 4] = l ? 255 : 0;
    data[i * 4 + 1] = r ? 255 : 0;
    data[i * 4 + 3] = 255;
    if (l || r) any = true;
  }
  const tex = new THREE.DataTexture(data, W, 1, THREE.RGBAFormat);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return { tex, any };
};

export class IceReflector {
  readonly target: THREE.WebGLRenderTarget;
  readonly textureMatrix = new THREE.Matrix4();
  /** 0..1：这一帧有没有画反射（着色器据此在反射和环境贴图之间切换）。 */
  on = 0;
  private readonly cam = new THREE.PerspectiveCamera();
  private busy = false;
  private lastFrame = -1;
  private readonly plane = new THREE.Plane();
  private readonly clip = new THREE.Vector4();
  private readonly q = new THREE.Vector4();
  private readonly camPos = new THREE.Vector3();
  private readonly look = new THREE.Vector3();
  private readonly rot = new THREE.Matrix4();
  private readonly size = new THREE.Vector2();

  constructor(
    private readonly zones: IceZone[],
    private readonly scale = 0.5,
  ) {
    this.target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 0 });
    seeAllLayers(this.cam); // [收尾] 冰面反射照样看到草和小物件
    this.target.texture.generateMipmaps = false;
  }

  /** 在路面材质的 onBeforeRender 里调用。object：路面网格（画反射时先藏起来）。 */
  update(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, object: THREE.Object3D): void {
    if (this.busy) return;
    const frame = renderer.info.render.frame;
    if (frame === this.lastFrame) return;
    this.lastFrame = frame;
    this.on = 0;
    const cam = camera as THREE.PerspectiveCamera;
    if (!cam.isPerspectiveCamera) return;
    this.camPos.setFromMatrixPosition(cam.matrixWorld);
    // 只在镜头离某块冰面足够近时才画。
    let zone: IceZone | null = null;
    let best = Infinity;
    for (const z of this.zones) {
      const d = Math.hypot(this.camPos.x - z.cx, this.camPos.z - z.cz) - z.r;
      if (d < best) {
        best = d;
        zone = z;
      }
    }
    if (!zone || best > 140 || this.camPos.y < zone.y) return;

    renderer.getDrawingBufferSize(this.size);
    const w = Math.max(64, Math.round(this.size.x * this.scale));
    const h = Math.max(64, Math.round(this.size.y * this.scale));
    if (this.target.width !== w || this.target.height !== h) this.target.setSize(w, h);

    // 镜像相机：位置和朝向关于 y = zone.y 平面翻转。
    const y0 = zone.y;
    const rc = this.cam;
    rc.position.set(this.camPos.x, 2 * y0 - this.camPos.y, this.camPos.z);
    this.rot.extractRotation(cam.matrixWorld);
    this.look.set(0, 0, -1).applyMatrix4(this.rot);
    this.look.y = -this.look.y;
    this.look.add(rc.position);
    rc.up.set(0, 1, 0).applyMatrix4(this.rot);
    rc.up.y = -rc.up.y;
    rc.lookAt(this.look);
    rc.far = cam.far;
    rc.near = cam.near;
    rc.updateMatrixWorld();
    rc.projectionMatrix.copy(cam.projectionMatrix);
    rc.projectionMatrixInverse.copy(cam.projectionMatrixInverse);

    this.textureMatrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    this.textureMatrix.multiply(rc.projectionMatrix);
    this.textureMatrix.multiply(rc.matrixWorldInverse);

    // 斜裁剪：只画冰面以上的东西（Lengyel 的做法）。
    this.plane.set(new THREE.Vector3(0, 1, 0), -y0 + 0.02);
    this.plane.applyMatrix4(rc.matrixWorldInverse);
    this.clip.set(this.plane.normal.x, this.plane.normal.y, this.plane.normal.z, this.plane.constant);
    const pm = rc.projectionMatrix.elements;
    this.q.set((Math.sign(this.clip.x) + pm[8]) / pm[0], (Math.sign(this.clip.y) + pm[9]) / pm[5], -1, (1 + pm[10]) / pm[14]);
    this.clip.multiplyScalar(2 / this.clip.dot(this.q));
    pm[2] = this.clip.x;
    pm[6] = this.clip.y;
    pm[10] = this.clip.z + 1;
    pm[14] = this.clip.w;

    this.busy = true;
    const vis = object.visible;
    object.visible = false;
    const prevTarget = renderer.getRenderTarget();
    const prevShadow = renderer.shadowMap.autoUpdate;
    const prevXr = renderer.xr.enabled;
    renderer.xr.enabled = false;
    renderer.shadowMap.autoUpdate = false;
    renderer.setRenderTarget(this.target);
    renderer.state.buffers.depth.setMask(true);
    renderer.clear();
    renderer.render(scene, rc);
    renderer.setRenderTarget(prevTarget);
    renderer.shadowMap.autoUpdate = prevShadow;
    renderer.xr.enabled = prevXr;
    object.visible = vis;
    this.busy = false;
    this.on = 1;
  }

  dispose(): void {
    this.target.dispose();
  }
}
