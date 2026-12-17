/**
 * [性能 9] 每帧 JS 耗时的调试计时点（默认关，几乎零开销：关着时只是一个布尔判断）。
 *
 * 打开：浏览器控制台 `__perf.on = true`（或测量工具 tools/perf/bench.mjs 打开）。
 * 分四段累计毫秒：logic（模拟步进里除物理以外：输入、对手、赛事、墙碰检测）、physics（物理步进）、
 * scene（场景更新：车、镜头、粒子、尾灯、光、天气、HUD、声音）、render（渲染提交：后视镜 + 后期整条管线的 JS 时间）。
 * `__perf.frames` 是累计帧数；读完自己清零（`__perf.reset()`）。
 *
 * 计时用 `__realNow`（测量工具把 performance.now 换成虚拟时钟时保留的真实时钟），没有就用 performance.now。
 *
 * `__freezeTime`（截图对比用）：为 true 时，后期里和帧号有关的东西（颗粒种子、体积光 / 光柱的抖动、体积光帧间混合）
 * 固定住，同一画面每次画出来逐像素一样。随时间变化的其余东西（云、风、粒子）由测量工具冻结虚拟时钟来停。
 */
type PerfW = { __realNow?: () => number; __freezeTime?: boolean };
const w = (typeof window !== 'undefined' ? window : {}) as unknown as PerfW & { __perf?: typeof PERF };

export const PERF = {
  on: false,
  frames: 0,
  logic: 0,
  physics: 0,
  scene: 0,
  render: 0,
  now(): number {
    return w.__realNow ? w.__realNow() : performance.now();
  },
  reset(): void {
    PERF.frames = 0;
    PERF.logic = 0;
    PERF.physics = 0;
    PERF.scene = 0;
    PERF.render = 0;
  },
};

export const frozenTime = (): boolean => w.__freezeTime === true;

w.__perf = PERF;
