/**
 * Everything that is not driving: the garage (pick a car, hear it, set the race), pause, results and the settings
 * sheet with the feel sliders. Plain DOM over the 3D view; the car being chosen stands on the start line behind it.
 */
import { CAR_SPECS, peakPower, specOf, type CarSpec } from '../core/cars';
import { LEVELS, TUNABLES, baseValues, choosePreset, resetTuning, setTunable, type Settings } from './settings';
import { COURSES } from '../core/courses';
import { FEEL_PRESETS } from '../physics/feelPresets';
import { buzz, canVibrate } from './haptic';
import { formatTime } from './Hud';

export const MENU_CSS = /* css */ `
.menu{position:absolute;inset:0;font-family:var(--zh);color:var(--ink);user-select:none;-webkit-user-select:none;display:none}
.menu.on{display:block}
.menu button{font-family:var(--zh);color:var(--ink);cursor:pointer;-webkit-tap-highlight-color:transparent}
.menu .card{background:var(--paper);border:3px solid var(--ink);box-shadow:5px 5px 0 var(--ink)}
.menu .title{position:absolute;left:calc(16px + env(safe-area-inset-left));top:calc(12px + env(safe-area-inset-top));transform:rotate(-3deg);transform-origin:left top}
.menu .title h1{margin:0;font:italic 900 44px var(--num);color:var(--sun);-webkit-text-stroke:3px var(--ink);paint-order:stroke fill;text-shadow:4px 4px 0 var(--ink);letter-spacing:.01em;line-height:1}
.menu .title h1 span{font-family:var(--zh);font-style:normal}
.menu .title p{margin:6px 0 0 4px;display:inline-block;background:var(--ink);color:var(--paper);font-weight:800;font-size:12px;padding:3px 10px;letter-spacing:.08em}
.menu .gear{position:absolute;right:calc(12px + env(safe-area-inset-right));top:calc(12px + env(safe-area-inset-top));width:44px;height:44px;border-radius:50%;background:var(--paper);border:3px solid var(--ink);box-shadow:3px 3px 0 var(--ink);font-size:20px;padding:0}
.menu .sheet{position:absolute;display:flex;flex-direction:column;gap:9px}
.menu.port .sheet{left:10px;right:10px;bottom:calc(10px + env(safe-area-inset-bottom))}
.menu.land .sheet{right:calc(14px + env(safe-area-inset-right));top:calc(64px + env(safe-area-inset-top));bottom:calc(10px + env(safe-area-inset-bottom));width:min(360px,44vw);justify-content:flex-end}
.menu .car{padding:9px 12px 10px;position:relative}
.menu .car .row{display:flex;align-items:center;gap:8px}
.menu .car .nav{flex:none;width:40px;height:40px;border-radius:50%;border:3px solid var(--ink);background:var(--sun);font:900 18px var(--num);box-shadow:2px 2px 0 var(--ink);padding:0}
.menu .car .nav:active,.menu .gear:active,.menu .go:active,.menu .opt button:active,.menu .rev:active,.menu .dlg button:active{transform:translate(2px,2px);box-shadow:1px 1px 0 var(--ink)}
.menu .car .name{flex:1;text-align:center;min-width:0}
.menu .car .name b{display:block;font-size:24px;font-weight:900;line-height:1.1}
.menu .car .name small{display:block;font-size:11px;font-weight:700;opacity:.78;margin-top:2px}
.menu .car .tag{font-size:12.5px;font-weight:600;line-height:1.4;margin:6px 2px 5px}
.menu .car .badges{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:7px;align-items:center}
.menu .car .badge{background:var(--ink);color:var(--paper);font:italic 900 13px var(--num);padding:2px 8px;transform:skewX(-8deg)}
.menu .car .badge.zh{font:800 11.5px var(--zh)}
.menu .car .badge.hot{background:var(--hot);color:#fff}
.menu .rev{margin-left:auto;background:var(--teal);color:#fff!important;border:3px solid var(--ink);box-shadow:2px 2px 0 var(--ink);font-weight:900;font-size:12.5px;padding:3px 10px}
.menu .stats{display:grid;grid-template-columns:auto 1fr auto auto 1fr auto;gap:4px 6px;align-items:center;font-size:11.5px;font-weight:800}
.menu .stats .bar{height:9px;border:2px solid var(--ink);background:#fff}
.menu .stats .bar i{display:block;height:100%;background:var(--hot)}
.menu .stats .v{font:italic 900 13px var(--num);text-align:right;white-space:nowrap}
.menu .opts>span{white-space:nowrap}
.menu .opt{min-width:0;flex-wrap:wrap}
.menu .opt button{flex:1 1 auto}
.menu .opts{padding:8px 10px;display:grid;grid-template-columns:auto minmax(0,1fr);gap:6px 10px;align-items:center;font-size:12.5px;font-weight:800}
.menu .opt{display:flex;gap:5px}
.menu .opt.g3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:5px}
.menu .opt.g3 button{padding:5px 1px}
.menu .pair{grid-column:1/3;display:grid;grid-template-columns:auto minmax(0,1fr) auto minmax(0,1fr);gap:6px 8px;align-items:center}
.menu .pb{grid-column:1/3;display:flex;justify-content:space-between;align-items:baseline;gap:8px;font-size:12px;font-weight:800;background:var(--ink);color:var(--paper);padding:4px 8px}
.menu .pb .num{font:italic 900 16px var(--num);color:var(--sun)}
.menu .feelnote{font-size:11.5px;font-weight:700;line-height:1.45;background:rgba(42,167,160,.14);border-left:4px solid var(--teal);padding:4px 8px}
.menu .toast{position:absolute;left:50%;top:calc(120px + env(safe-area-inset-top));transform:translateX(-50%);max-width:min(340px,86vw);width:max-content;box-sizing:border-box;background:var(--ink);color:var(--paper);border:3px solid var(--paper);font-weight:800;font-size:13px;line-height:1.45;padding:7px 12px;opacity:0;transition:opacity .25s;pointer-events:none;z-index:5;text-align:center}
.menu .toast.on{opacity:1}
.menu .busy{position:absolute;inset:0;display:none;align-items:center;justify-content:center;background:rgba(26,20,32,.45);z-index:4}
.menu .busy.on{display:flex}
.menu .busy b{background:var(--ink);color:var(--sun);font:900 20px var(--zh);padding:10px 22px;border:3px solid var(--sun);transform:skewX(-8deg)}
.menu .dlg .sec{font-size:12px;font-weight:900;letter-spacing:.08em;opacity:.7;margin-top:2px}
.menu .dlg .opts{padding:0;border:0;box-shadow:none;background:none}
.menu .dlg .btns button.lite{background:var(--paper);font-size:13px}
.menu .opt button{flex:1;border:2.5px solid var(--ink);background:#fff;font-weight:800;font-size:12px;padding:6px 1px;min-width:0;white-space:nowrap;box-shadow:2px 2px 0 var(--ink)}
.menu .opt button.sel{background:var(--ink);color:var(--paper)}
.menu .how small{display:block;opacity:.6;font-size:9.5px;margin-top:2px}
.menu .how{font-size:11.5px;font-weight:600;line-height:1.45;grid-column:1/3;background:rgba(26,20,32,.07);padding:5px 8px;border-left:4px solid var(--hot)}
.menu .snd{font-size:11.5px;font-weight:800;line-height:1.4;grid-column:1/3;background:var(--sun);padding:5px 8px;border:2px solid var(--ink)}
.menu .go{border:3px solid var(--ink);background:var(--hot);color:#fff!important;font-weight:900;font-size:24px;letter-spacing:.2em;padding:10px 0 11px;box-shadow:5px 5px 0 var(--ink);text-shadow:2px 2px 0 var(--ink)}
.menu .veil{position:absolute;inset:0;background:rgba(26,20,32,.55);display:none;overflow:auto;-webkit-overflow-scrolling:touch;padding:calc(14px + env(safe-area-inset-top)) 14px calc(14px + env(safe-area-inset-bottom));box-sizing:border-box}
.menu .veil.on{display:flex}
.menu .dlg{width:min(430px,100%);margin:auto;box-sizing:border-box;padding:14px 16px 16px;display:flex;flex-direction:column;gap:10px}
.menu .dlg h2{margin:0;font-size:22px;font-weight:900;display:flex;align-items:baseline;gap:10px}
.menu .dlg h2 em{font:italic 900 46px var(--num);color:var(--hot);-webkit-text-stroke:2px var(--ink);paint-order:stroke fill;line-height:.9}
.menu .dlg .btns{display:flex;gap:8px;flex-wrap:wrap}
.menu .dlg .btns button{flex:1;min-width:110px;border:3px solid var(--ink);background:#fff;font-weight:900;font-size:15px;padding:9px 6px;box-shadow:3px 3px 0 var(--ink)}
.menu .dlg .btns button.main{background:var(--hot);color:#fff}
.menu table{border-collapse:collapse;width:100%;font-size:12.5px;font-weight:700}
.menu td{padding:4px 5px;border-bottom:1.5px solid rgba(26,20,32,.25);white-space:nowrap}
.menu td.n{font:italic 900 14px var(--num);text-align:right}
.menu tr.me td{background:var(--sun)}
.menu .line{display:flex;justify-content:space-between;align-items:center;gap:10px;font-size:13px;font-weight:800}
.menu .line input[type=range]{flex:1;accent-color:var(--hot);min-width:0}
.menu .line .num{font:italic 900 14px var(--num);min-width:42px;text-align:right}
.menu .tune{border-top:2px dashed var(--ink);padding-top:8px;display:flex;flex-direction:column;gap:7px}
.menu .tune .t label{display:flex;justify-content:space-between;font-size:11.5px;font-weight:700;gap:8px}
.menu .tune .t input{width:100%;accent-color:var(--teal)}
.menu .small{font-size:11.5px;font-weight:600;line-height:1.5;opacity:.85}
.menu .loading{position:absolute;inset:0;display:none;align-items:center;justify-content:center;background:var(--ink);color:var(--sun);font:italic 900 34px var(--num)}
.menu .loading.on{display:flex}
@media (max-height:520px) and (orientation:landscape){.menu .title h1{font-size:32px}.menu .car .tag,.menu .how{display:none}.menu .stats{grid-template-columns:auto 1fr auto auto 1fr auto;gap:2px 6px;font-size:10.5px}.menu .stats .v{font-size:11.5px}.menu .car{padding:6px 10px 7px}.menu .car .name b{font-size:19px}.menu .car .nav{width:34px;height:34px}.menu .car .badges{margin:5px 0}.menu .opts{padding:6px 8px;gap:4px 8px;font-size:11.5px}.menu .opt button{padding:4px 2px;font-size:11.5px}.menu.land .sheet{top:calc(6px + env(safe-area-inset-top));gap:6px;width:min(400px,50vw)}.menu .go{font-size:19px;padding:5px 0 6px}.menu .gear{right:auto;left:calc(14px + env(safe-area-inset-left));top:auto;bottom:calc(12px + env(safe-area-inset-bottom))}}
@media (orientation:portrait){.menu .title h1{font-size:36px}.menu .title p{font-size:11px}.menu .how small{display:none}.menu .opts{gap:5px 8px}}
@media (max-height:720px) and (orientation:portrait){.menu .car .tag{min-height:0}.menu .how{display:none}}
`;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, parent: HTMLElement, html = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html) e.innerHTML = html;
  parent.appendChild(e);
  return e;
};

const LAYOUT_NAME: Record<string, string> = { FF: '前置前驱', FR: '前置后驱', MR: '中置后驱', '4WD': '四驱' };
/** How much the car asks of its driver, 1..3. */
const HANDFUL: Record<string, number> = { shanque: 1, xuexian: 1, chisun: 2, zhiyuan: 2, jifeng: 3, fengniao: 3 };

export interface ResultRow {
  pos: number;
  code: string;
  car: string;
  time: string;
  best: string;
  me: boolean;
}

export interface MenuCallbacks {
  onCar(id: string): void;
  onRev(): void;
  onStart(): void;
  onChange(): void;
  onResume(): void;
  onRestart(): void;
  onQuit(): void;
  onEndEndless(): void;
  onTune(id: string, value: number): void;
  onUi(): void;
}

export class Menu {
  readonly root: HTMLDivElement;
  private readonly s: Settings;
  private readonly cb: MenuCallbacks;
  private readonly garage: HTMLDivElement;
  private readonly carName: HTMLElement;
  private readonly carSub: HTMLElement;
  private readonly carTag: HTMLElement;
  private readonly badges: HTMLElement;
  private readonly stats: HTMLElement;
  private readonly how: HTMLElement;
  private readonly optButtons: { key: keyof Settings; value: number | string; b: HTMLButtonElement }[] = [];
  private readonly veil: HTMLDivElement;
  private readonly dlg: HTMLDivElement;
  private readonly loading: HTMLDivElement;
  private portrait = false;
  private soundNote!: HTMLElement;
  private readonly pbLine: HTMLElement;
  private readonly toastEl: HTMLDivElement;
  private readonly busyEl: HTMLDivElement;
  private toastTimer = 0;
  private lapsLabel!: HTMLElement;
  private lapsOpt!: HTMLElement;

  /** Tell the player when the browser has not let the sound start. */
  setSoundState(state: string, muted: boolean): void {
    const bad = state !== 'running';
    this.soundNote.style.display = bad || muted ? '' : 'none';
    this.soundNote.textContent = muted ? '声音：音量被调到了 0（在 ⚙ 里调回来）' : state === 'none' ? '声音：点一下屏幕任意处开启' : `声音还没启动（${state}）：再点一下屏幕；苹果手机请把侧边静音键拨开、调高媒体音量`;
  }

  constructor(parent: HTMLElement, settings: Settings, cb: MenuCallbacks) {
    this.s = settings;
    this.cb = cb;
    this.root = el('div', 'menu', parent);
    this.garage = el('div', '', this.root);
    const title = el('div', 'title', this.garage);
    el('h1', '', title, '<span>拇指</span> GT');
    el('p', '', title, '一根拇指 · 一台真车 · 黄昏赛道');
    const gear = el('button', 'gear', this.garage, '⚙');
    gear.setAttribute('aria-label', '设置');
    gear.addEventListener('click', () => {
      cb.onUi();
      this.showSettings(false);
    });

    const sheet = el('div', 'sheet', this.garage);
    const car = el('div', 'card car', sheet);
    const row = el('div', 'row', car);
    const prev = el('button', 'nav', row, '◀');
    prev.setAttribute('aria-label', '上一台');
    const name = el('div', 'name', row);
    this.carName = el('b', '', name);
    this.carSub = el('small', '', name);
    const next = el('button', 'nav', row, '▶');
    next.setAttribute('aria-label', '下一台');
    this.carTag = el('div', 'tag', car);
    this.badges = el('div', 'badges', car);
    this.stats = el('div', 'stats', car);
    const step = (d: number): void => {
      const i = CAR_SPECS.findIndex((c) => c.id === this.s.carId);
      this.s.carId = CAR_SPECS[(i + d + CAR_SPECS.length) % CAR_SPECS.length].id;
      cb.onUi();
      cb.onCar(this.s.carId);
      cb.onChange();
      this.refresh();
    };
    prev.addEventListener('click', () => step(-1));
    next.addEventListener('click', () => step(1));

    const opts = el('div', 'card opts', sheet);
    const option = (label: string, key: keyof Settings, choices: [string, number | string][], parent: HTMLElement = opts, cls = 'opt'): void => {
      el('span', '', parent, label);
      const o = el('div', cls, parent);
      for (const [text, value] of choices) {
        const b = el('button', '', o, text);
        b.addEventListener('click', () => {
          (this.s as unknown as Record<string, unknown>)[key] = value;
          cb.onUi();
          cb.onChange();
          this.refresh();
        });
        this.optButtons.push({ key, value, b });
      }
    };
    // Mode toggle: Lap Race vs Endless Real-World Highway
    el('span', '', opts, '模式');
    const modeOpt = el('div', 'opt', opts);
    for (const [text, m] of [
      ['绕圈赛', 'race'],
      ['无限公路', 'endless'],
    ] as const) {
      const b = el('button', '', modeOpt, text);
      b.addEventListener('click', () => {
        const switchingToEndless = m === 'endless' && this.s.mode !== 'endless';
        this.s.mode = m;
        if (switchingToEndless) {
          this.s.trackId = 'sella-ronda';
        }
        cb.onUi();
        cb.onChange();
        this.refresh();
      });
      this.optButtons.push({ key: 'mode', value: m, b });
    }
    // Nine courses fit cleanly into a 3x3 grid.
    option(
      '赛道',
      'trackId',
      COURSES.map((c) => [c.name, c.id] as [string, string]),
      opts,
      'opt g3',
    );
    const pair = el('div', 'pair', opts);
    option(
      '圈数',
      'laps',
      [
        ['1', 1],
        ['2', 2],
        ['3', 3],
        ['5', 5],
      ],
      pair,
    );
    this.lapsLabel = pair.children[0] as HTMLElement;
    this.lapsOpt = pair.children[1] as HTMLElement;
    option(
      '对手',
      'rivals',
      [
        ['0', 0],
        ['1', 1],
        ['3', 3],
        ['5', 5],
      ],
      pair,
    );
    const pair2 = el('div', 'pair', opts);
    option(
      '水平',
      'level',
      LEVELS.map((l, i) => [l.name, i] as [string, number]),
      pair2,
    );
    this.feelRow(pair2, undefined, '手感');
    this.pbLine = el('div', 'pb', opts);
    this.how = el('div', 'how', opts);
    this.soundNote = el('div', 'snd', opts);
    this.soundNote.style.display = 'none';
    const go = el('button', 'go', sheet, '出发');
    go.addEventListener('click', () => cb.onStart());

    this.veil = el('div', 'veil', this.root);
    this.dlg = el('div', 'card dlg', this.veil);
    this.loading = el('div', 'loading', this.root, '装车中…');
    this.busyEl = el('div', 'busy', this.root, '<b>载入中…</b>');
    this.toastEl = el('div', 'toast', this.root);
    this.layout();
    this.refresh();
  }

  layout(): void {
    const w = this.root.clientWidth || window.innerWidth;
    const h = this.root.clientHeight || window.innerHeight;
    this.portrait = h > w;
    this.root.classList.toggle('port', this.portrait);
    this.root.classList.toggle('land', !this.portrait);
    this.refreshHow();
  }

  private refreshHow(): void {
    const touch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
    const course = COURSES.find((c) => c.id === this.s.trackId) ?? COURSES[0];
    this.how.innerHTML = `<b>${course.name}</b>：${course.description}<br>${touch ? '按住屏幕任意处<b>左右拉</b>' : '按 <b>← →</b> 或 A D'}：拉多少，车尾甩多少；松手收直。<small>${course.credit ?? ''}</small>`;
  }

  private refresh(): void {
    const spec = specOf(this.s.carId);
    this.carName.textContent = spec.name;
    this.carSub.textContent = `${spec.engine.label} · ${spec.gearbox.label}`;
    this.carTag.textContent = spec.tagline;
    const hand = HANDFUL[spec.id] ?? 2;
    this.badges.innerHTML = `<span class="badge">${spec.layout}</span><span class="badge zh">${LAYOUT_NAME[spec.layout] ?? ''}</span><span class="badge zh ${hand >= 3 ? 'hot' : ''}">上手 ${'★'.repeat(hand)}${'☆'.repeat(3 - hand)}</span>`;
    const rev = el('button', 'rev', this.badges, '听声浪 ♪');
    rev.addEventListener('click', () => this.cb.onRev());
    this.stats.innerHTML = '';
    const pw = peakPower(spec);
    const mass = spec.mass + spec.fuel;
    const stat = (label: string, frac: number, value: string): void => {
      el('span', '', this.stats, label);
      const bar = el('span', 'bar', this.stats);
      el('i', '', bar).style.width = `${Math.round(Math.min(1, Math.max(0.04, frac)) * 100)}%`;
      el('span', 'v', this.stats, value);
    };
    const best = this.all((c) => peakPower(c).kw / (c.mass + c.fuel));
    stat('马力', pw.kw / 230, `${Math.round(pw.kw * 1.36)}PS`);
    stat('轻量', 1 - (mass - 1000) / 700, `${Math.round(mass)}kg`);
    stat('推重', pw.kw / mass / best, `${(mass / (pw.kw * 1.36)).toFixed(1)}`);
    stat('抓地', (spec.tyre.mu - 0.95) / 0.26, `μ ${spec.tyre.mu.toFixed(2)}`);
    for (const o of this.optButtons) o.b.classList.toggle('sel', (this.s as unknown as Record<string, unknown>)[o.key] === o.value);
    const endless = this.s.mode === 'endless';
    this.lapsLabel.style.display = endless ? 'none' : '';
    this.lapsOpt.style.display = endless ? 'none' : '';
    const course = COURSES.find((c) => c.id === this.s.trackId) ?? COURSES[0];
    if (endless) {
      const kmBest = this.s.endlessBestKm?.[`${course.id}:${spec.id}`] ?? 0;
      this.pbLine.innerHTML = kmBest > 0 ? `<span>最远里程 · ${spec.name} @ ${course.name}</span><span class="num">${kmBest.toFixed(1)} km</span>` : `<span>无限模式 · ${spec.name} @ ${course.name}</span><span class="num">0.0 km</span>`;
    } else {
      const pb = this.s.best[`${course.id}:${spec.id}`];
      this.pbLine.innerHTML = pb > 0 ? `<span>最好单圈 · ${spec.name} @ ${course.name}</span><span class="num">${formatTime(pb)}</span>` : `<span>${spec.name} 还没在${course.name}跑过</span><span class="num">-:--.--</span>`;
    }
    this.refreshHow();
  }

  /** The feel preset row: one button per preset in src/physics/feelPresets.ts; the choice is remembered. */
  private feelRow(parent: HTMLElement, onPick?: () => void, label = '手感方案'): void {
    el('span', '', parent, label);
    const o = el('div', 'opt', parent);
    for (const p of FEEL_PRESETS) {
      const b = el('button', '', o, p.name);
      b.dataset.feel = p.id;
      b.classList.toggle('sel', this.s.feel === p.id);
      b.addEventListener('click', () => {
        this.cb.onUi();
        const note = choosePreset(this.s, p.id);
        this.cb.onChange();
        for (const x of this.root.querySelectorAll<HTMLButtonElement>('button[data-feel]')) x.classList.toggle('sel', x.dataset.feel === this.s.feel);
        this.toast(`手感方案「${p.name}」：${note}`);
        onPick?.();
      });
    }
  }

  /** A short message over whatever is showing. */
  toast(text: string, seconds = 3.2): void {
    this.toastEl.textContent = text;
    this.toastEl.classList.add('on');
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.toastEl.classList.remove('on'), seconds * 1000);
  }

  /** "Loading" over the garage while a course is being built (the build blocks the page for up to ~1.5 s). */
  busy(on: boolean): void {
    this.busyEl.classList.toggle('on', on);
  }

  private all(f: (c: CarSpec) => number): number {
    return Math.max(...CAR_SPECS.map(f));
  }

  showGarage(): void {
    this.root.classList.add('on');
    this.garage.style.display = '';
    this.veil.classList.remove('on');
    this.loading.classList.remove('on');
    this.refresh();
  }

  showLoading(on: boolean): void {
    this.root.classList.add('on');
    this.garage.style.display = 'none';
    this.veil.classList.remove('on');
    this.loading.classList.toggle('on', on);
    if (!on) this.root.classList.remove('on');
  }

  hide(): void {
    this.root.classList.remove('on');
    this.veil.classList.remove('on');
  }

  get open(): boolean {
    return this.root.classList.contains('on');
  }

  private dialog(): HTMLDivElement {
    this.root.classList.add('on');
    this.veil.classList.add('on');
    this.dlg.innerHTML = '';
    this.dlg.scrollTop = 0;
    return this.dlg;
  }

  private buttons(parent: HTMLElement, list: [string, () => void, boolean?][]): void {
    const row = el('div', 'btns', parent);
    for (const [text, fn, main] of list) {
      const b = el('button', main ? 'main' : '', row, text);
      b.addEventListener('click', () => {
        this.cb.onUi();
        fn();
      });
    }
  }

  showPause(endless = false): void {
    this.garage.style.display = 'none';
    const d = this.dialog();
    el('h2', '', d, endless ? '暂停 · 无限公路' : '暂停');
    this.audioLines(d);
    const o = el('div', 'opts', d);
    this.feelRow(o);
    const btns: [string, () => void, boolean?][] = [['继续', () => this.cb.onResume(), true]];
    if (endless) btns.push(['结束并结算', () => this.cb.onEndEndless()]);
    btns.push(['重新开始', () => this.cb.onRestart()], ['回车库', () => this.cb.onQuit()], ['设置', () => this.showSettings(true)]);
    this.buttons(d, btns);
    const touch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
    if (!touch) el('div', 'small', d, '键盘：← → 或 A D 甩尾 · R 复位到路上 · C 拉远镜头 · Esc 暂停');
  }

  showEndlessResults(
    distKm: number,
    bestKmBefore: number,
    elapsedSec: number,
    avgSpeedKmh: number,
    laps: number,
    drift: number,
    driftBest: number,
    passesCrossed: number,
  ): void {
    this.garage.style.display = 'none';
    const d = this.dialog();
    const newRec = distKm > 0.05 && distKm > bestKmBefore;
    el('h2', '', d, `<span>无限里程</span><em style="font-size:38px">${distKm.toFixed(2)} km</em>`);
    el('div', 'line', d, `<span>行驶时间${newRec && bestKmBefore > 0 ? ' <b style="color:var(--hot)">最远新纪录!</b>' : ''}</span><span class="num">${formatTime(elapsedSec)}</span>`);
    el('div', 'line', d, `<span>平均时速</span><span class="num">${Math.round(avgSpeedKmh)} km/h</span>`);
    el('div', 'line', d, `<span>经过垭口 / 完成环线</span><span class="num">${passesCrossed} 座 / ${laps} 圈</span>`);
    if (bestKmBefore > 0) {
      el('div', 'line', d, `<span>此前最远记录</span><span class="num">${bestKmBefore.toFixed(2)} km</span>`);
    }
    el('div', 'line', d, `<span>漂移总分${driftBest > 0 && drift > driftBest ? ' <b style="color:var(--hot)">新高!</b>' : ''}</span><span class="num">${Math.round(drift)}${driftBest > 0 ? ` <small style="opacity:.6">/ 最高 ${Math.round(Math.max(drift, driftBest))}</small>` : ''}</span>`);
    this.buttons(d, [
      ['再跑一程', () => this.cb.onRestart(), true],
      ['回车库', () => this.cb.onQuit()],
    ]);
  }

  /**
   * `bestLap`/`pbBefore` in seconds (0 = none). A first run on this car and course has nothing to beat, so it is
   * never called a record. With no rivals there is no position to show: the time is the result.
   */
  showResults(position: number, total: number, rows: ResultRow[], drift: number, bestLap: number, pbBefore: number, finish: string, driftBest = 0): void {
    this.garage.style.display = 'none';
    const d = this.dialog();
    if (total <= 1) {
      el('h2', '', d, `<span>完赛</span><em style="font-size:40px">${finish}</em>`);
    } else {
      const word = position === 1 ? '冠军!' : position <= 3 ? '登上领奖台' : '完赛';
      el('h2', '', d, `<em>P${position}</em><span>${word} <small style="font-size:13px;opacity:.7">/ ${total} 台</small></span>`);
      const t = el('table', '', d);
      for (const r of rows) {
        const tr = el('tr', r.me ? 'me' : '', t);
        el('td', 'n', tr, String(r.pos));
        el('td', '', tr, r.code);
        el('td', '', tr, r.car);
        el('td', 'n', tr, r.time);
        el('td', 'n', tr, r.best);
      }
    }
    const record = bestLap > 0 && pbBefore > 0 && bestLap < pbBefore;
    el('div', 'line', d, `<span>最快单圈${record ? ' <b style="color:var(--hot)">新纪录!</b>' : pbBefore > 0 ? '' : ' <small style="opacity:.7">（第一次跑，记为最好）</small>'}</span><span class="num">${formatTime(bestLap)}</span>`);
    if (pbBefore > 0 && bestLap > 0) {
      const dt = bestLap - pbBefore;
      el('div', 'line', d, `<span>之前最好 ${formatTime(pbBefore)}</span><span class="num" style="color:${dt < 0 ? '#16806f' : '#c0301a'}">${dt < 0 ? '−' : '+'}${Math.abs(dt).toFixed(2)}</span>`);
    }
    el('div', 'line', d, `<span>漂移总分${driftBest > 0 && drift > driftBest ? ' <b style="color:var(--hot)">新高!</b>' : ''}</span><span class="num">${Math.round(drift)}${driftBest > 0 ? ` <small style="opacity:.6">/ 最高 ${Math.round(Math.max(drift, driftBest))}</small>` : ''}</span>`);
    this.buttons(d, [
      ['再来一局', () => this.cb.onRestart(), true],
      ['换车', () => this.cb.onQuit()],
    ]);
  }

  private audioLines(d: HTMLElement): void {
    const vol = el('label', 'line', d, '<span>音量</span>');
    const r = el('input', '', vol);
    r.type = 'range';
    r.min = '0';
    r.max = '1';
    r.step = '0.05';
    r.value = String(this.s.muted ? 0 : this.s.volume);
    r.addEventListener('input', () => {
      this.s.volume = Number(r.value);
      this.s.muted = this.s.volume <= 0.001;
      this.cb.onChange();
    });
    const q = el('label', 'line', d, '<span>画面精细度</span>');
    const qr = el('input', '', q);
    qr.type = 'range';
    qr.min = '0.5';
    qr.max = '1';
    qr.step = '0.05';
    qr.value = String(this.s.quality);
    qr.addEventListener('input', () => {
      this.s.quality = Number(qr.value);
      this.cb.onChange();
    });
  }

  private toggle(parent: HTMLElement, label: string, key: 'vibrate' | 'flash' | 'chassis' | 'thumbGuide' | 'loud'): void {
    el('span', '', parent, label);
    const o = el('div', 'opt', parent);
    for (const [text, v] of [
      ['开', true],
      ['关', false],
    ] as [string, boolean][]) {
      const b = el('button', this.s[key] === v ? 'sel' : '', o, text);
      b.addEventListener('click', () => {
        this.s[key] = v;
        this.cb.onUi();
        this.cb.onChange();
        for (const x of o.children) x.classList.toggle('sel', x === b);
      });
    }
  }

  showSettings(inRace: boolean): void {
    const d = this.dialog();
    el('h2', '', d, '设置');
    this.audioLines(d);
    const lo = el('div', 'opts', d);
    this.toggle(lo, '静音键打开时也出声', 'loud');
    el('div', 'small', d, '开：苹果手机拨到静音也有声音，但会暂停你在听的音乐。关：和别的音乐一起放，静音键打开时没有声音。');
    el('div', 'sec', d, '反馈');
    const fb = el('div', 'opts', d);
    this.toggle(fb, canVibrate() ? '震动' : '震动（苹果：试验）', 'vibrate');
    this.toggle(fb, '边缘闪光', 'flash');
    this.toggle(fb, '底盘小仪表', 'chassis');
    this.toggle(fb, '拇指轨迹', 'thumbGuide');
    el('div', 'small', d, canVibrate() ? '换挡（升挡轻、降挡重）、擦墙、完美漂移、助推会震一下。' : '苹果网页没有震动接口，这里用的是变通办法，未必有感觉；“边缘闪光”是不靠震动的替代：屏幕边缘短闪一下，降挡和擦墙时转速表抖一下。');
    this.buttons(d, [['试一下震动和闪光', () => buzz('test')]]);
    el('div', 'sec', d, '手感');
    const fo = el('div', 'opts', d);
    const note = el('div', 'feelnote', d);
    const sync = (): void => {
      const p = FEEL_PRESETS.find((x) => x.id === this.s.feel);
      note.textContent = p ? `「${p.name}」：${p.note}` : '还没选手感方案：现在用的是滑杆的默认值。点上面的按钮切换，同一条路连跑几次比较。';
    };
    const tune = el('div', 'tune', d);
    const rows: { id: string; input: HTMLInputElement; val: HTMLElement; mark: HTMLElement }[] = [];
    const syncRows = (): void => {
      const base = baseValues(this.s);
      for (const r of rows) {
        const t = TUNABLES.find((x) => x.id === r.id);
        if (!t) continue;
        r.input.value = String(t.value);
        r.val.textContent = String(t.value);
        r.mark.textContent = r.id in this.s.tuning ? `（默认 ${base[r.id] ?? ''}）` : '';
      }
    };
    this.feelRow(fo, () => {
      sync();
      syncRows();
    });
    sync();
    el('div', 'small', d, '下面是手感参数，拖动立刻生效（比赛中也可以在暂停里调）。只有改过的才会记在这台设备上。');
    d.appendChild(tune);
    for (const t of TUNABLES) {
      const row = el('div', 't', tune);
      const label = el('label', '', row, `<span>${t.label}</span>`);
      const mark = el('small', '', label.firstElementChild as HTMLElement);
      mark.style.opacity = '.6';
      const val = el('b', '', label, String(t.value));
      const input = el('input', '', row);
      input.type = 'range';
      input.min = String(t.min);
      input.max = String(t.max);
      input.step = String(t.step);
      input.value = String(t.value);
      input.addEventListener('input', () => {
        setTunable(this.s, t.id, Number(input.value));
        this.cb.onChange();
        syncRows();
      });
      rows.push({ id: t.id, input, val, mark });
    }
    syncRows();
    this.buttons(d, [
      [
        '恢复默认',
        () => {
          resetTuning(this.s);
          this.cb.onChange();
          syncRows();
          this.toast(this.s.feel ? '滑杆已恢复为所选手感方案的数值' : '滑杆已恢复默认值');
        },
      ],
      [
        '好了',
        () => {
          if (inRace) this.showPause();
          else this.showGarage();
        },
        true,
      ],
    ]);
  }
}
