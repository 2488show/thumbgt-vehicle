/**
 * 小红书小工具要求能在安卓 8.1 自带的 Chrome 61 内核上跑：补上包里用到、而 Chrome 61 没有的三个运行时函数。
 * 只在缺的时候补，新浏览器上什么也不做。这个文件必须是 main.ts 的第一个 import。
 */
const g = (typeof self !== 'undefined' ? self : window) as unknown as Record<string, unknown>;
if (typeof g.globalThis === 'undefined') g.globalThis = g;
if (typeof Object.fromEntries !== 'function') {
  (Object as unknown as { fromEntries: (it: Iterable<readonly [PropertyKey, unknown]>) => object }).fromEntries = (it) => {
    const o: Record<PropertyKey, unknown> = {};
    for (const [k, v] of it) o[k] = v;
    return o;
  };
}
if (typeof g.queueMicrotask !== 'function') g.queueMicrotask = (f: () => void): void => void Promise.resolve().then(f);
export {};
