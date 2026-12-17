/**
 * 实例化散布 + 距离分级：把树、草、石头按地面格子（默认 128 米）分桶，每个格子每种东西一个 InstancedMesh。
 *  - 每个格子有自己的包围球，看不见的格子由 three 的视锥裁剪掉；
 *  - 每帧按车到格子的距离切换：近处用细模型（near），远处用简化模型（far），超出范围的不画（草、石头远处直接不画）。
 * 绘制次数 ≈ 视野里的格子数 × 种类数，所以格子不能太小、种类不能太多。
 */
import * as THREE from 'three';
import { visQuality } from '../quality';
import { noReflect } from '../layers';

export interface ScatterLod {
  geo: THREE.BufferGeometry;
  mat: THREE.Material;
  /** 到这个距离（米）为止用这一级。 */
  range: number;
  castShadow?: boolean;
  receiveShadow?: boolean;
  /** [植被] 阴影用的深度材质（卡片按透明测试投影）。 */
  depthMat?: THREE.Material;
}
export interface ScatterKind {
  near: ScatterLod;
  far?: ScatterLod;
  /**
   * [收尾] 车漆动态反射里画不画。不填时：有远处简化模型的（树）画；没有、而且近处范围 < 200 米的小东西
   * （草、蕨、灌木、落叶、小石头、倒木）不画——反射只有 128²，看不出来，每面能省一半以上的绘制。
   */
  reflect?: boolean;
}

interface CellMesh {
  kind: number;
  near: THREE.InstancedMesh | null;
  far: THREE.InstancedMesh | null;
}
/** 远处简化模型相同的几种合成一个网格（例如两种松树、落叶松远处都是同一个简化松树）。 */
interface FarMesh {
  mesh: THREE.InstancedMesh;
  range: number;
  nearRange: number;
}
interface Cell {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  meshes: CellMesh[];
  fars: FarMesh[];
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

/** 每个实例 12 个数：x y z 偏航 sx sy sz r g b 前后倾 左右倾。 */
const STRIDE = 12;

export class Scatter {
  readonly group = new THREE.Group();
  private readonly data: number[][];
  private readonly hasColor: boolean[];
  private cells: Cell[] = [];
  private readonly rangeK: number;
  private lastX = Infinity;
  private lastZ = Infinity;
  /** 所有实例都用细模型时的三角形数（上限估计，报告用）。 */
  trianglesNear = 0;

  constructor(
    private readonly kinds: ScatterKind[],
    private readonly cellSize = 128,
    /** 超过这个距离什么都不画（长路分块用）。 */
    private readonly maxRange = Infinity,
  ) {
    this.data = kinds.map(() => []);
    this.hasColor = kinds.map(() => false);
    this.rangeK = visQuality() === 'high' ? 1 : visQuality() === 'mid' ? 0.8 : 0.6;
    this.group.name = 'scene-scatter';
  }

  add(kind: number, x: number, y: number, z: number, yaw: number, sx: number, sy: number, sz: number, color?: THREE.Color | null, tiltX = 0, tiltZ = 0): void {
    const d = this.data[kind];
    if (color) this.hasColor[kind] = true;
    d.push(x, y, z, yaw, sx, sy, sz, color ? color.r : 1, color ? color.g : 1, color ? color.b : 1, tiltX, tiltZ);
  }

  count(kind: number): number {
    return this.data[kind].length / STRIDE;
  }

  /** 按格子建网格。建完以后 add 的不算。 */
  build(): THREE.Group {
    const cs = this.cellSize;
    const map = new Map<string, number[][]>();
    for (let k = 0; k < this.kinds.length; k++) {
      const d = this.data[k];
      for (let i = 0; i < d.length; i += STRIDE) {
        const key = `${Math.floor(d[i] / cs)},${Math.floor(d[i + 2] / cs)}`;
        let lists = map.get(key);
        if (!lists) {
          lists = this.kinds.map(() => []);
          map.set(key, lists);
        }
        lists[k].push(i);
      }
    }
    for (const [key, lists] of map) {
      const [cx, cz] = key.split(',').map(Number);
      const cell: Cell = { x0: cx * cs, z0: cz * cs, x1: (cx + 1) * cs, z1: (cz + 1) * cs, meshes: [], fars: [] };
      // 远处合并：同一个简化几何的几种放进一个网格
      const farGroups = new Map<THREE.BufferGeometry, { lod: ScatterLod; items: [number, number][]; nearRange: number }>();
      for (let k = 0; k < this.kinds.length; k++) {
        const far = this.kinds[k].far;
        if (!far || !lists[k].length) continue;
        let fg = farGroups.get(far.geo);
        if (!fg) {
          fg = { lod: far, items: [], nearRange: this.kinds[k].near.range };
          farGroups.set(far.geo, fg);
        }
        for (const i of lists[k]) fg.items.push([k, i]);
      }
      for (const fg of farGroups.values()) {
        const im = new THREE.InstancedMesh(fg.lod.geo, fg.lod.mat, fg.items.length);
        let colored = false;
        fg.items.forEach(([k, i], n) => {
          const d = this.data[k];
          _e.set(d[i + 10], d[i + 3], d[i + 11], 'YXZ');
          _q.setFromEuler(_e);
          _p.set(d[i], d[i + 1], d[i + 2]);
          _s.set(d[i + 4], d[i + 5], d[i + 6]);
          _m.compose(_p, _q, _s);
          im.setMatrixAt(n, _m);
          if (this.hasColor[k]) colored = true;
        });
        if (colored) fg.items.forEach(([k, i], n) => im.setColorAt(n, _c.setRGB(this.data[k][i + 7], this.data[k][i + 8], this.data[k][i + 9])));
        im.instanceMatrix.needsUpdate = true;
        if (im.instanceColor) im.instanceColor.needsUpdate = true;
        im.castShadow = !!fg.lod.castShadow;
        if (fg.lod.depthMat) im.customDepthMaterial = fg.lod.depthMat;
        im.receiveShadow = fg.lod.receiveShadow ?? false;
        im.matrixAutoUpdate = false;
        im.computeBoundingSphere();
        im.visible = false;
        this.group.add(im);
        cell.fars.push({ mesh: im, range: fg.lod.range, nearRange: fg.nearRange });
      }
      for (let k = 0; k < this.kinds.length; k++) {
        const idx = lists[k];
        if (!idx.length) continue;
        const kind = this.kinds[k];
        const mk = (lod: ScatterLod): THREE.InstancedMesh => {
          const im = new THREE.InstancedMesh(lod.geo, lod.mat, idx.length);
          const d = this.data[k];
          for (let n = 0; n < idx.length; n++) {
            const i = idx[n];
            _e.set(d[i + 10], d[i + 3], d[i + 11], 'YXZ');
            _q.setFromEuler(_e);
            _p.set(d[i], d[i + 1], d[i + 2]);
            _s.set(d[i + 4], d[i + 5], d[i + 6]);
            _m.compose(_p, _q, _s);
            im.setMatrixAt(n, _m);
            if (this.hasColor[k]) im.setColorAt(n, _c.setRGB(d[i + 7], d[i + 8], d[i + 9]));
          }
          im.instanceMatrix.needsUpdate = true;
          if (im.instanceColor) im.instanceColor.needsUpdate = true;
          im.castShadow = !!lod.castShadow;
          if (lod.depthMat) im.customDepthMaterial = lod.depthMat;
          im.receiveShadow = lod.receiveShadow ?? true;
          im.matrixAutoUpdate = false;
          im.computeBoundingSphere();
          im.computeBoundingBox();
          im.visible = false;
          this.group.add(im);
          return im;
        };
        const near = mk(kind.near);
        if (!(kind.reflect ?? (!!kind.far || kind.near.range >= 200))) noReflect(near);
        const far = null;
        this.trianglesNear += (kind.near.geo.getAttribute('position').count / 3) * idx.length;
        cell.meshes.push({ kind: k, near, far });
      }
      this.cells.push(cell);
    }
    // 调试：每种的数量和单个三角形数（window.__game.trackScene.group 里能查到）
    this.group.userData.stats = this.kinds.map((kd, k) => ({ n: this.count(k), tri: kd.near.geo.getAttribute('position').count / 3 }));
    return this.group;
  }

  /** 每帧：按观察点到格子的距离切换细 / 简 / 不画。移动不到 4 米不重算。 */
  update(pos: THREE.Vector3, force = false): void {
    if (!force && Math.abs(pos.x - this.lastX) < 4 && Math.abs(pos.z - this.lastZ) < 4) return;
    this.lastX = pos.x;
    this.lastZ = pos.z;
    const k = this.rangeK;
    for (const c of this.cells) {
      const dx = Math.max(c.x0 - pos.x, 0, pos.x - c.x1);
      const dz = Math.max(c.z0 - pos.z, 0, pos.z - c.z1);
      const d = Math.hypot(dx, dz);
      for (const m of c.meshes) {
        const kind = this.kinds[m.kind];
        const nearOn = d < kind.near.range * k;
        if (m.near) m.near.visible = nearOn;
      }
      for (const f of c.fars) f.mesh.visible = d >= f.nearRange * k && d < Math.min(f.range, this.maxRange);
    }
  }

  dispose(): void {
    for (const c of this.cells) {
      for (const m of c.meshes) {
        m.near?.dispose();
        m.far?.dispose();
      }
      for (const f of c.fars) f.mesh.dispose();
    }
    this.cells = [];
    this.group.clear();
  }
}
