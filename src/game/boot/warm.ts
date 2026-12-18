/**
 * [报告 9] 启动和开局的加载入口：分步让出主线程、着色器预编译。
 *
 * - `nextPaint()`：等下一次绘制再继续（进度条画得出来，车库界面的点按能及时响应）。
 * - `warmShaders()` / `warmTextures()`：着色器预编译、贴图预上传（见下）。有超时：没做完的留给第一帧照旧做，画面不受影响。
 */
import type * as THREE from 'three';
import type { Menu, MenuCallbacks } from '../Menu';
import type { Settings } from '../settings';

/** main.ts 先建好的车库界面和设置，交给 Game（见 Game 构造函数的 boot 参数）。 */
export interface GameBoot {
  settings: Settings;
  /** 接上 Game 的回调，返回已经在屏幕上的车库界面。 */
  attachMenu(cb: MenuCallbacks): Menu;
  /** 启动进度（0..1，1 = 完成）。 */
  progress?(label: string, frac: number): void;
}

export const nextPaint = (): Promise<void> =>
  new Promise((ok) => {
    let done = false;
    const go = (): void => {
      if (done) return;
      done = true;
      ok();
    };
    requestAnimationFrame(() => setTimeout(go, 0));
    setTimeout(go, 100); // 后台标签页里 rAF 不走
  });

/** 让出主线程一下（输入事件能插进来）；连续干活超过 `sliceMs` 才真的让，避免每件小事都等一帧。 */
const slicer = (sliceMs = 40): (() => Promise<void>) => {
  let t = performance.now();
  return async () => {
    if (performance.now() - t < sliceMs) return;
    await new Promise<void>((ok) => setTimeout(ok, 0));
    t = performance.now();
  };
};

type Prog = { getUniforms(): unknown; isReady(): boolean };

/**
 * 着色器预编译。`target`：场景实际画进去的离屏图（Post 的 target；Post 关着时为 null）——程序的编译参数和画到哪里有关
 * （画到屏幕要色调映射和 sRGB 输出，画到离屏图不要），预编译必须对着同一个目标，否则编了也白编。
 *
 * 1. `renderer.compile` 把场景里所有材质的程序提交给 GPU 进程（主线程不等，GPU 进程在后台编）。
 * 2. 只对「看得见的物体」用到的程序逐个取结果：有 KHR_parallel_shader_compile 就轮询、不阻塞；没有就逐个同步取，
 *    每 40 ms 让一次主线程——原来第一帧里一口气卡几秒的编译，拆成几十个小段，期间车库界面照常响应。
 * 3. `sync` 为真（开局，装车卡片还盖着）：再不做视锥剔除地画一次场景，把剩下的同步编译和贴图上传也做掉，
 *    开局第一帧不再卡。为假（启动时车库）：留给第一帧（这时剩下的已经很少）。
 */
export async function warmShaders(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, target: THREE.WebGLRenderTarget | null, sync: boolean, budgetMs = 8000): Promise<void> {
  const prev = renderer.getRenderTarget();
  const t0 = performance.now();
  const yieldNow = slicer();
  try {
    renderer.setRenderTarget(target);
    renderer.compile(scene, camera);
    renderer.setRenderTarget(prev);
    const progs = new Set<Prog>();
    scene.traverseVisible((o) => {
      const m = (o as THREE.Mesh).material;
      if (!m) return;
      for (const mat of Array.isArray(m) ? m : [m]) {
        const p = (renderer.properties.get(mat) as { currentProgram?: Prog }).currentProgram;
        if (p) progs.add(p);
      }
    });
    if (renderer.extensions.has('KHR_parallel_shader_compile')) {
      let left = [...progs];
      while (left.length && performance.now() - t0 < budgetMs) {
        left = left.filter((p) => !p.isReady());
        if (left.length) await new Promise((ok) => setTimeout(ok, 16));
      }
    } else {
      for (const p of progs) {
        if (performance.now() - t0 > budgetMs) break;
        p.getUniforms();
        await yieldNow();
      }
    }
    if (sync) {
      // 不做视锥剔除：镜头这时还在车库机位，开局才会看到的东西（座舱、发车格上的车）也要编到、贴图也要传上去。
      // 只画 visible 的物体（看不见的不编，和第一帧一致）。
      const culled: THREE.Object3D[] = [];
      scene.traverse((o) => {
        if (o.frustumCulled) {
          o.frustumCulled = false;
          culled.push(o);
        }
      });
      try {
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
      } finally {
        for (const o of culled) o.frustumCulled = true;
      }
    }
  } catch {
    /* 编译失败的材质第一帧照旧报错，和原来一样 */
  } finally {
    renderer.setRenderTarget(prev);
  }
}

/** 已经下载好的贴图逐张传上 GPU（含生成 mipmap），每 40 ms 让一次主线程；没到的等它到了在第一次用时照常上传。 */
export async function warmTextures(renderer: THREE.WebGLRenderer, textures: THREE.Texture[]): Promise<void> {
  const yieldNow = slicer();
  for (const t of textures) {
    try {
      renderer.initTexture(t);
    } catch {
      /* 第一次用时照常上传 */
    }
    await yieldNow();
  }
}
