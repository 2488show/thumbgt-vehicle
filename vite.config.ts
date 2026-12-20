import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

/**
 * [报告 9] 首屏只带车库界面（src/main.ts），游戏本体（three.js、场景、物理、声音）是异步包 gameEntry。
 * 这里在 index.html 里给异步包加一条低优先级的 modulepreload：浏览器解析 HTML 时就开始下载它，
 * 不用等首屏脚本跑完再发请求（省一个往返）；fetchpriority=low 保证它不和首屏脚本抢带宽。
 */
const preloadGame = (): Plugin => ({
  name: 'thumbgt-preload-game',
  apply: 'build',
  transformIndexHtml: {
    order: 'post',
    handler(html, ctx) {
      const chunk = Object.values(ctx.bundle ?? {}).find((c) => c.type === 'chunk' && c.name === 'gameEntry');
      if (!chunk) return html;
      return html.replace('</head>', `    <link rel="modulepreload" href="./${chunk.fileName}" fetchpriority="low" />\n  </head>`);
    },
  },
});

/**
 * 小红书小工具版（`vite build --mode minitool`，再跑 tools/minitool/pack.mjs 打 zip）：容器只认经典脚本、
 * 语法以 Chrome 61 / ES2017 为底线、不许内联脚本。所以整包合成一个 IIFE（异步包也并进来），HTML 里的
 * module 脚本改成带 defer 的经典脚本。静态素材由打包脚本挑着拷（音频转成 audio-data.js），这里不拷 public。
 */
const classicScript = (): Plugin => ({
  name: 'thumbgt-classic-script',
  apply: 'build',
  enforce: 'post',
  generateBundle(_opts, bundle) {
    for (const f of Object.values(bundle)) {
      if (f.type !== 'asset' || !f.fileName.endsWith('.html')) continue;
      let html = String(f.source);
      const tag = /<script type="module" crossorigin src="([^"]+)"><\/script>\s*/;
      const m = tag.exec(html);
      if (!m) throw new Error('minitool: entry script tag not found');
      html = html.replace(tag, '').replace('</body>', `  <script defer src="${m[1]}"></script>\n  </body>`);
      f.source = html;
    }
  },
});

export default defineConfig(({ mode }) => {
  const mini = mode === 'minitool';
  return {
    base: './',
    server: { port: 5200, open: false },
    plugins: mini ? [classicScript()] : [preloadGame()],
    define: { __MINITOOL__: JSON.stringify(mini) },
    resolve: mini ? { alias: [{ find: /^\.\/Recorder$/, replacement: fileURLToPath(new URL('./src/game/RecorderOff.ts', import.meta.url)) }] } : {},
    publicDir: mini ? false : 'public',
    build: mini
      ? {
          target: ['es2017', 'chrome61'],
          outDir: 'dist-mini',
          sourcemap: false,
          modulePreload: false,
          cssCodeSplit: false,
          chunkSizeWarningLimit: 4000,
          rollupOptions: { output: { format: 'iife', inlineDynamicImports: true, entryFileNames: 'assets/game.js' } },
        }
      : {
          target: 'es2022',
          sourcemap: false,
          chunkSizeWarningLimit: 4000,
          // 实验台页（lab.html）是第二个入口，游戏入口（index.html）的产物不受影响
          rollupOptions: { input: { main: fileURLToPath(new URL('./index.html', import.meta.url)), lab: fileURLToPath(new URL('./lab.html', import.meta.url)) } },
        },
  };
});
