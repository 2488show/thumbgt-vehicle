/**
 * [报告 9] 启动和开局的加载入口：分步让出主线程、着色器预编译。
 *
 * - `nextPaint()`：等下一次绘制再继续（进度条画得出来，车库界面的点按能及时响应）。
 * - `warmShaders()`：着色器预编译（见下）。有超时：最多等 `budgetMs`，没编完的留给第一帧照旧同步编译，画面不受影响。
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

/**
 * `target`：场景实际画进去的离屏图（Post 的 target；Post 关着时为 null）。程序的编译参数和画到哪里有关
 * （画到屏幕要色调映射和 sRGB 输出，画到离屏图不要），所以预编译必须对着同一个目标，否则编了也白编。
 *
 * 有 KHR_parallel_shader_compile：compileAsync 提交编译、轮询完成，主线程不等。
 * 没有（比如软件渲染、部分旧机）：compileAsync 帮不上（它会把看不见的物体也编一遍，反而多花时间），
 * `sync` 为真时就对着同一目标直接画一次场景，把同步编译和贴图上传挪到调用方的加载卡片底下；为假时什么也不做
 * （留给第一帧，和原来一样）。
 */
export async function warmShaders(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, target: THREE.WebGLRenderTarget | null, sync: boolean, budgetMs = 6000): Promise<void> {
  const r = renderer as THREE.WebGLRenderer & { compileAsync?: (s: THREE.Object3D, c: THREE.Camera) => Promise<unknown> };
  const parallel = renderer.extensions.has('KHR_parallel_shader_compile') && typeof r.compileAsync === 'function';
  if (!parallel && !sync) return;
  const prev = renderer.getRenderTarget();
  try {
    if (parallel) {
      renderer.setRenderTarget(target);
      const job = r.compileAsync!(scene, camera);
      renderer.setRenderTarget(prev);
      await Promise.race([job, new Promise((ok) => setTimeout(ok, budgetMs))]);
    }
    if (sync) {
      // 画这一次时不做视锥剔除：镜头这时还在车库机位，开局才会看到的东西（座舱、发车格上的车）也要编到。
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
