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

export default defineConfig({
  base: './',
  server: { port: 5200, open: false },
  plugins: [preloadGame()],
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 4000,
  },
});
