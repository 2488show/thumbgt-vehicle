/**
 * 实例化 + 距离裁剪：每种物品一个 InstancedMesh（一次绘制），实例按 64 m 的网格分桶；
 * 镜头每移动一段距离，只把半径内的实例拷进实例缓冲，并重算包围球让 three 能做视锥裁剪。
 * 所以 18 km 的塞拉隆达和 3 km 的环线走同一套：绘制次数 = 物品种类数，三角形只算附近的。
 */
import * as THREE from 'three';

const CELL = 64;

export interface LayerOpts {
  /** 显示半径（米）。 */
  radius: number;
  castShadow?: boolean;
  receiveShadow?: boolean;
  /** 单个实例的最大尺寸（米），算包围球用。 */
  extent?: number;
  renderOrder?: number;
}

export class InstLayer {
  readonly mesh: THREE.InstancedMesh;
  readonly total: number;
  private readonly mats: Float32Array;
  private readonly px: Float32Array;
  private readonly pz: Float32Array;
  private readonly py: Float32Array;
  private readonly cells = new Map<number, number[]>();
  private readonly radius: number;
  private readonly extent: number;
  /** 驱动层：数量为 0 时也留在渲染列表里（它的 onBeforeRender 负责装填）。 */
  alwaysVisible = false;

  constructor(
    name: string,
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    list: THREE.Matrix4[],
    opts: LayerOpts,
  ) {
    this.total = list.length;
    this.radius = opts.radius;
    this.extent = opts.extent ?? (geo.boundingSphere?.radius ?? 2) * 2;
    this.mats = new Float32Array(Math.max(1, list.length) * 16);
    this.px = new Float32Array(list.length);
    this.py = new Float32Array(list.length);
    this.pz = new Float32Array(list.length);
    list.forEach((m, i) => {
      m.toArray(this.mats, i * 16);
      this.px[i] = m.elements[12];
      this.py[i] = m.elements[13];
      this.pz[i] = m.elements[14];
      const key = cellKey(Math.floor(this.px[i] / CELL), Math.floor(this.pz[i] / CELL));
      let c = this.cells.get(key);
      if (!c) this.cells.set(key, (c = []));
      c.push(i);
    });
    this.mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, list.length));
    this.mesh.name = `props:${name}`;
    this.mesh.count = 0;
    this.mesh.castShadow = !!opts.castShadow;
    this.mesh.receiveShadow = opts.receiveShadow ?? true;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.renderOrder = opts.renderOrder ?? 0;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.visible = false;
    this.mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 0);
  }

  /** 把镜头 `r` 米内的实例装进缓冲。返回装了多少个。 */
  refill(cx: number, cz: number): number {
    const r = this.radius;
    const r2 = r * r;
    const arr = this.mesh.instanceMatrix.array as Float32Array;
    let k = 0;
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    const i0 = Math.floor((cx - r) / CELL);
    const i1 = Math.floor((cx + r) / CELL);
    const j0 = Math.floor((cz - r) / CELL);
    const j1 = Math.floor((cz + r) / CELL);
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        const c = this.cells.get(cellKey(i, j));
        if (!c) continue;
        for (const idx of c) {
          const dx = this.px[idx] - cx;
          const dz = this.pz[idx] - cz;
          if (dx * dx + dz * dz > r2) continue;
          arr.set(this.mats.subarray(idx * 16, idx * 16 + 16), k * 16);
          k++;
          const x = this.px[idx];
          const y = this.py[idx];
          const z = this.pz[idx];
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (z < minZ) minZ = z;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
          if (z > maxZ) maxZ = z;
        }
      }
    }
    this.mesh.count = k;
    this.mesh.visible = k > 0 || this.alwaysVisible;
    if (k > 0) {
      this.mesh.instanceMatrix.clearUpdateRanges();
      this.mesh.instanceMatrix.addUpdateRange(0, k * 16);
      this.mesh.instanceMatrix.needsUpdate = true;
      const bs = this.mesh.boundingSphere as THREE.Sphere;
      bs.center.set((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2);
      bs.radius = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) / 2 + this.extent;
    }
    return k;
  }

  /** 当前显示的三角形数（报告用）。 */
  get liveTriangles(): number {
    const g = this.mesh.geometry;
    const n = g.index ? g.index.count : g.getAttribute('position').count;
    return (n / 3) * this.mesh.count;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.dispose();
  }
}

/** 点精灵层（路灯光晕）：同样按距离装填。 */
export class HaloLayer {
  readonly points: THREE.Points;
  private readonly all: Float32Array;
  private readonly sizes: Float32Array;
  private readonly radius: number;
  private readonly geo: THREE.BufferGeometry;

  constructor(list: { p: THREE.Vector3; size: number }[], mat: THREE.Material, radius: number) {
    this.radius = radius;
    this.all = new Float32Array(list.length * 3);
    this.sizes = new Float32Array(list.length);
    list.forEach((h, i) => {
      this.all[i * 3] = h.p.x;
      this.all[i * 3 + 1] = h.p.y;
      this.all[i * 3 + 2] = h.p.z;
      this.sizes[i] = h.size;
    });
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(Math.max(1, list.length) * 3), 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setDrawRange(0, 0);
    this.points = new THREE.Points(this.geo, mat);
    this.points.name = 'props:halo';
    this.points.frustumCulled = false;
    this.points.renderOrder = 3;
    this.points.matrixAutoUpdate = false;
    this.points.visible = false;
  }

  refill(cx: number, cz: number): void {
    const r2 = this.radius * this.radius;
    const pos = this.geo.getAttribute('position') as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    let k = 0;
    for (let i = 0; i < this.sizes.length; i++) {
      const dx = this.all[i * 3] - cx;
      const dz = this.all[i * 3 + 2] - cz;
      if (dx * dx + dz * dz > r2) continue;
      arr[k * 3] = this.all[i * 3];
      arr[k * 3 + 1] = this.all[i * 3 + 1];
      arr[k * 3 + 2] = this.all[i * 3 + 2];
      k++;
    }
    pos.needsUpdate = true;
    this.geo.setDrawRange(0, k);
    this.points.visible = k > 0;
  }

  dispose(): void {
    this.geo.dispose();
  }
}

const cellKey = (i: number, j: number): number => (i + 4096) * 8192 + (j + 4096);
