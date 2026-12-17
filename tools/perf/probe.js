// [性能 9] 注入页面的测量探针（bench.mjs 用 addInitScript 在游戏脚本之前装好）。
// 1) 固定随机种子：Math.random 换成 mulberry32（种子 window.__benchSeed，默认 12345）。
// 2) 虚拟时钟：performance.now / Date.now / requestAnimationFrame 都走虚拟时间，每帧前进固定的 dt，
//    和机器快慢无关（同样的输入 → 同样的模拟）；真实时钟留在 window.__realNow。
//    __bench.auto = true 时用真实 setTimeout 自动一帧一帧推（加载、倒计时阶段），测量时改成手动 __bench.frame()。
// 3) WebGL 计数：每帧的绘制次数、三角形、按「这一趟渲染画到哪」分类（scene / shadow / post:* / mirror / cube / env / other），
//    每类的渲染目标像素量（宽 × 高 × 多重采样数）、拷贝（blit）次数和像素，useProgram 切换次数；
//    显存估计：按 GL 对象跟踪 buffer / texture / renderbuffer 的字节数（创建、改尺寸、删除都跟）。
// 4) 可选 GPU（SwiftShader）分段计时：每趟渲染前后 gl.finish()，把软件光栅化的耗时记到这一类上。
(() => {
  const realNow = performance.now.bind(performance);
  const realDateNow = Date.now.bind(Date);
  const realRaf = window.requestAnimationFrame.bind(window);
  window.__realNow = realNow;
  // ── 1 随机 ──
  let seed = (window.__benchSeed ?? 12345) >>> 0;
  Math.random = () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  // ── 2 虚拟时钟 ──
  const B = (window.__bench = {
    vnow: 1000, dt: 1000 / 60, auto: true, frozen: false, queue: [], frameNo: 0,
    gpuTiming: false, finishAfterFrame: true,
    // 每帧统计（frame() 开始时清零）
    cur: null, frames: [],
    record: false,
  });
  const epoch = realDateNow() - 1000;
  performance.now = () => B.vnow;
  Date.now = () => Math.floor(epoch + B.vnow);
  window.requestAnimationFrame = (cb) => { B.queue.push(cb); return B.queue.length; };
  window.cancelAnimationFrame = () => {};
  const newStats = () => ({ calls: 0, tris: 0, progSwitch: 0, blits: 0, blitPx: 0, cat: {}, gpu: {}, jsMs: 0, gpuMs: 0, heap: 0, dom: 0 });
  let gl = null;
  const px1 = new Uint8Array(4);
  // gl.finish() 在 Chrome 里不等 GPU 进程；从默认帧缓冲读 1 个像素才真的等前面的命令全部执行完。
  B.sync = () => {
    const fb = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px1);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fb);
  };
  B.frame = () => {
    if (!B.frozen) B.vnow += B.dt;
    const q = B.queue; B.queue = [];
    B.cur = newStats();
    const heap0 = performance.memory ? performance.memory.usedJSHeapSize : 0;
    const t0 = realNow();
    for (const cb of q) { try { cb(B.vnow); } catch (e) { console.error('frame error', e && e.stack || e); } }
    const t1 = realNow();
    const heap1 = performance.memory ? performance.memory.usedJSHeapSize : 0;
    if (gl && B.finishAfterFrame) B.sync();
    const t2 = realNow();
    B.cur.jsMs = t1 - t0;
    B.cur.gpuMs = t2 - t1;
    B.cur.heap = heap1 - heap0;
    B.cur.dom = B.domMut; B.domMut = 0;
    B.frameNo++;
    if (B.record) B.frames.push(B.cur);
    return B.cur;
  };
  const pump = () => {
    if (B.auto) B.frame();
    setTimeout(pump, B.auto ? 4 : 50);
  };
  setTimeout(pump, 0);
  B.domMut = 0;
  const mo = new MutationObserver((l) => { B.domMut += l.length; });
  const watch = () => { if (document.body) mo.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true }); else setTimeout(watch, 10); };
  watch();
  // ── 3 WebGL 计数 ──
  B.label = 'other';
  B.mem = { buf: new Map(), tex: new Map(), rb: new Map() };
  const P = WebGL2RenderingContext.prototype;
  const bpp = (f, g) => {
    const m = { 0x8058: 4, 0x8c43: 4, 0x881a: 8, 0x8814: 16, 0x822d: 2, 0x822f: 4, 0x8229: 1, 0x822b: 2, 0x8051: 3, 0x8c41: 3, 0x881b: 6, 0x8815: 12, 0x822e: 4, 0x8230: 8,
      0x88f0: 4, 0x81a6: 4, 0x8cac: 4, 0x81a5: 2, 0x8cad: 8, 0x1908: 4, 0x1907: 3, 0x1909: 1, 0x190a: 2, 0x1906: 1, 0x1902: 4, 0x84f9: 4, 0x8d62: 2, 0x8c3a: 4, 0x8c3d: 4, 0x8059: 4 };
    let b = m[f] ?? 4;
    if ((f === 0x1908 || f === 0x1907) && g === 0x140b) b *= 2; // half float
    if ((f === 0x1908 || f === 0x1907) && g === 0x1406) b *= 4; // float
    return b;
  };
  const boundBuf = {}; let unit = 0; const boundTex = {};
  // 包装：每帧都会调很多次的函数用固定参数个数（不分配参数数组，探针自己不制造垃圾）；少见的用 apply(arguments)。
  const wrap = (name, f) => { const o = P[name]; if (!o) return; P[name] = function () { return f.call(this, o, arguments); }; };
  const wrapN = (name, mk) => { const o = P[name]; if (!o) return; P[name] = mk(o); };
  wrapN('bindBuffer', (o) => function (t, b) { boundBuf[t] = b; return o.call(this, t, b); });
  wrap('bufferData', function (o, a) { const b = boundBuf[a[0]]; if (b) B.mem.buf.set(b, typeof a[1] === 'number' ? a[1] : (a[1]?.byteLength ?? 0)); return o.apply(this, a); });
  wrapN('deleteBuffer', (o) => function (b) { B.mem.buf.delete(b); return o.call(this, b); });
  wrapN('activeTexture', (o) => function (u) { unit = u; return o.call(this, u); });
  const texKey = (u, t) => u * 65536 + t;
  wrapN('bindTexture', (o) => function (t, x) { boundTex[texKey(unit, t)] = x; return o.call(this, t, x); });
  const texOf = (target) => boundTex[texKey(unit, target >= 0x8515 && target <= 0x851a ? 0x8513 : target)];
  wrap('texStorage2D', function (o, a) {
    const [target, levels, fmt, w, h] = a; let s = 0, ww = w, hh = h;
    for (let i = 0; i < levels; i++) { s += ww * hh; ww = Math.max(1, ww >> 1); hh = Math.max(1, hh >> 1); }
    const t = texOf(target); if (t) B.mem.tex.set(t, s * bpp(fmt) * (target === 0x8513 ? 6 : 1));
    return o.apply(this, a);
  });
  wrap('texStorage3D', function (o, a) { const [target, levels, fmt, w, h, d] = a; const t = texOf(target); if (t) B.mem.tex.set(t, w * h * d * bpp(fmt) * (levels > 1 ? 1.33 : 1)); return o.apply(this, a); });
  wrap('texImage2D', function (o, a) {
    const target = a[0], level = a[1]; let w, h, fmt = a[2], type;
    if (a.length >= 8) { w = a[3]; h = a[4]; type = a[7]; } else { const src = a[5]; w = src?.width ?? src?.videoWidth ?? 0; h = src?.height ?? src?.videoHeight ?? 0; type = a[4]; }
    const t = texOf(target);
    if (t && level === 0) { const key = t; const prev = B.mem.tex.get(key) || 0; const face = target >= 0x8515 && target <= 0x851a; const add = w * h * bpp(fmt, type); B.mem.tex.set(key, face ? prev + add : add); }
    return o.apply(this, a);
  });
  wrap('compressedTexImage2D', function (o, a) { const t = texOf(a[0]); if (t && a[1] === 0) B.mem.tex.set(t, (a[6]?.byteLength ?? 0) * 1.33); return o.apply(this, a); });
  wrap('deleteTexture', function (o, a) { B.mem.tex.delete(a[0]); return o.apply(this, a); });
  let boundRb = null;
  wrapN('bindRenderbuffer', (o) => function (t, b) { boundRb = b; return o.call(this, t, b); });
  wrap('renderbufferStorage', function (o, a) { if (boundRb) B.mem.rb.set(boundRb, a[2] * a[3] * bpp(a[1])); return o.apply(this, a); });
  wrap('renderbufferStorageMultisample', function (o, a) { if (boundRb) B.mem.rb.set(boundRb, a[3] * a[4] * bpp(a[2]) * Math.max(1, a[1])); return o.apply(this, a); });
  wrap('deleteRenderbuffer', function (o, a) { B.mem.rb.delete(a[0]); return o.apply(this, a); });
  B.vram = () => { let s = { buf: 0, tex: 0, rb: 0 }; for (const v of B.mem.buf.values()) s.buf += v; for (const v of B.mem.tex.values()) s.tex += v; for (const v of B.mem.rb.values()) s.rb += v; return s; };
  // 绘制

  const triOf = (mode, n) => (mode === 4 ? n / 3 : mode === 5 || mode === 6 ? Math.max(0, n - 2) : 0);
  const onDraw = (tris) => {
    const c = B.cur; if (!c) return;
    c.calls++; c.tris += tris;
    const k = c.cat[B.label] || (c.cat[B.label] = { calls: 0, tris: 0, passes: 0, px: 0 });
    k.calls++; k.tris += tris;
  };
  wrapN('drawArrays', (o) => function (m, f, c) { onDraw(triOf(m, c)); return o.call(this, m, f, c); });
  wrapN('drawElements', (o) => function (m, c, t, off) { onDraw(triOf(m, c)); return o.call(this, m, c, t, off); });
  wrapN('drawArraysInstanced', (o) => function (m, f, c, n) { onDraw(triOf(m, c) * n); return o.call(this, m, f, c, n); });
  wrapN('drawElementsInstanced', (o) => function (m, c, t, off, n) { onDraw(triOf(m, c) * n); return o.call(this, m, c, t, off, n); });
  wrapN('useProgram', (o) => function (p) { if (B.cur) B.cur.progSwitch++; return o.call(this, p); });
  wrap('blitFramebuffer', function (o, a) { if (B.cur) { B.cur.blits++; B.cur.blitPx += Math.abs((a[2] - a[0]) * (a[3] - a[1])); const k = B.cur.cat['blit'] || (B.cur.cat['blit'] = { calls: 0, tris: 0, passes: 0, px: 0 }); k.passes++; k.px += Math.abs((a[2] - a[0]) * (a[3] - a[1])); } return o.apply(this, a); });
  // ── 4 渲染分类（游戏起来后由 bench 调 __bench.hook()）──
  B.hook = () => {
    const g = window.__game; const r = g.renderer; const post = g.post;
    gl = r.getContext();
    if (r.__benchHooked) return; r.__benchHooked = true;
    const names = new Map([[post.mat, 'composite'], [post.brightMat, 'bright'], [post.blurMat, 'blur'], [post.shaftMat, 'shaft'], [post.aoMat, 'ao'], [post.aoBlurMat, 'aoBlur'], [post.prepMat, 'dofPrep'], [post.gatherMat, 'dofGather'], [post.volMat, 'vol']]);
    const stack = [];
    const enter = (label, px) => {
      const c = B.cur;
      if (c) { const k = c.cat[label] || (c.cat[label] = { calls: 0, tris: 0, passes: 0, px: 0 }); k.passes++; k.px += px; }
      if (B.gpuTiming && gl) B.sync();
      stack.push({ label: B.label, t: realNow(), child: 0 });
      B.label = label;
    };
    const leave = () => {
      if (B.gpuTiming && gl) B.sync();
      const fr = stack.pop(); const dt = realNow() - fr.t;
      if (B.cur && B.gpuTiming) { B.cur.gpu[B.label] = (B.cur.gpu[B.label] || 0) + dt - fr.child; }
      if (stack.length) stack[stack.length - 1].child += dt;
      B.label = fr.label;
    };
    const origRender = r.render.bind(r);
    r.render = (scene, camera) => {
      if (B.skipRender) return;
      const t = r.getRenderTarget();
      let label = 'other';
      if (camera === post.cam) label = 'post:' + (names.get(post.quad.material) || 'unknown');
      else if (t && t === post.target) label = 'scene';
      else if (t && t.isWebGLCubeRenderTarget) label = scene.isScene && scene === g.scene ? 'cube' : 'env';
      else if (t && t.texture && t.texture.repeat && t.texture.repeat.x === -1) label = 'mirror';
      else if (!t) label = 'direct';
      const px = t ? t.width * t.height * Math.max(1, t.samples || 0) * (t.isWebGLCubeRenderTarget ? 1 : 1) : r.domElement.width * r.domElement.height;
      enter(label, px);
      try { return origRender(scene, camera); } finally { leave(); }
    };
    // 诊断：每次绘制记到「哪一趟 / 哪个物体」上（B.diag = {} 时记，平时不记）。
    const origRBD = r.renderBufferDirect.bind(r);
    const pathOf = (o) => { const a = []; let x = o; for (let i = 0; x && i < 4; i++, x = x.parent) a.push(x.name || x.type); return a.join('<'); };
    r.renderBufferDirect = (camera, scene, geometry, material, object, group) => {
      if (B.diag) {
        const before = B.cur ? B.cur.tris : 0;
        const mp = r.properties.get(material); const prog0 = mp.currentProgram; const ver0 = mp.__version;
        const res = origRBD(camera, scene, geometry, material, object, group);
        if (mp.currentProgram !== prog0 || mp.__version !== ver0) {
          const kk = 'PROGCHANGE ' + B.label + ' | ' + (material.name || material.type) + '#' + material.id + ' | ' + pathOf(object) + (object.isInstancedMesh ? ' inst' : '') + ' rs' + object.receiveShadow + (ver0 !== material.version ? ' ver' : '');
          B.diag[kk] = B.diag[kk] || { n: 0, tris: 0 }; B.diag[kk].n++;
        }
        const tris = (B.cur ? B.cur.tris : 0) - before;
        const key = B.label + ' | ' + pathOf(object) + ' | ' + (material.name || material.type) + (object.isInstancedMesh ? ' inst' + object.count : '') + (material.alphaTest > 0 || material.transparent ? (material.transparent ? ' T' : ' A') : '');
        const d = B.diag[key] || (B.diag[key] = { n: 0, tris: 0 });
        d.n++; d.tris += tris;
        return res;
      }
      return origRBD(camera, scene, geometry, material, object, group);
    };
    const sm = r.shadowMap; const origShadow = sm.render.bind(sm);
    sm.render = (lights, scene, camera) => {
      let px = 0; for (const l of lights) if (l.castShadow && l.shadow && (sm.needsUpdate || sm.autoUpdate)) px += l.shadow.mapSize.x * l.shadow.mapSize.y;
      if (!(sm.enabled && (sm.autoUpdate || sm.needsUpdate) && lights.length)) return origShadow(lights, scene, camera);
      enter('shadow', px);
      try { return origShadow(lights, scene, camera); } finally { leave(); }
    };
  };
})();
