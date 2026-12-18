/**
 * Everything that is not driving: the garage (pick a car, hear it, set the race), pause, results and the settings
 * sheet with the feel sliders. Plain DOM over the 3D view; the car being chosen stands on the start line behind it.
 */
import { MINI } from '../platform';
import { CAR_SPECS, peakPower, specOf, type CarSpec } from '../core/cars';
import { GARAGE_COURSES, LEVELS, SCHEME_NAME, TUNABLES, baseValues, choosePreset, resetTuning, setTunable, type Settings, type TouchScheme, type Tunable } from './settings';
import { COURSES } from '../core/courses';
import { FEEL_PRESETS } from '../physics/feelPresets';
import { buzz, canVibrate } from './haptic';
import { formatTime } from './formatTime';
import { loadBest } from './bestStore';
import { MEDAL_NAME, medalFor, stageTargets, type Medal } from '../race/targets';

export const MENU_CSS = /* css */ `
.menu{position:absolute;top:0;right:0;bottom:0;left:0;font-family:var(--zh);color:var(--ink);user-select:none;-webkit-user-select:none;display:none}
.menu.on{display:block}
.menu button{font-family:var(--zh);color:var(--ink);cursor:pointer;-webkit-tap-highlight-color:transparent}
.menu .card{background:var(--paper);border:3px solid var(--ink);box-shadow:5px 5px 0 var(--ink)}
.menu .title{position:absolute;left:calc(16px + var(--safe-area-inset-left));top:calc(12px + var(--safe-area-inset-top));transform:rotate(-3deg);transform-origin:left top}
.menu .title h1{margin:0;font:italic 900 44px var(--num);color:var(--sun);-webkit-text-stroke:3px var(--ink);paint-order:stroke fill;text-shadow:4px 4px 0 var(--ink);letter-spacing:.01em;line-height:1}
.menu .title h1 span{font-family:var(--zh);font-style:normal}
.menu .title p{margin:6px 0 0 4px;display:inline-block;background:var(--ink);color:var(--paper);font-weight:800;font-size:12px;padding:3px 10px;letter-spacing:.08em}
.menu .gear{position:absolute;right:calc(12px + var(--safe-area-inset-right));top:calc(12px + var(--safe-area-inset-top));width:44px;height:44px;border-radius:50%;background:var(--paper);border:3px solid var(--ink);box-shadow:3px 3px 0 var(--ink);font-size:20px;padding:0}
.menu .sheet{position:absolute;display:flex;flex-direction:column;gap:9px}
.menu.port .sheet{left:10px;right:10px;bottom:calc(10px + var(--safe-area-inset-bottom))}
.menu.land .sheet{right:calc(14px + var(--safe-area-inset-right));top:calc(64px + var(--safe-area-inset-top));bottom:calc(10px + var(--safe-area-inset-bottom));width:44vw;width:min(360px,44vw);justify-content:flex-end}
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
.menu .opt.gt{display:grid;grid-template-columns:repeat(var(--n,3),minmax(0,1fr));gap:5px}
.menu .opt.gt button{padding:6px 1px;font-size:12px;overflow:hidden;text-overflow:ellipsis}
.menu .pair{grid-column:1/3;display:grid;grid-template-columns:auto minmax(0,1fr) auto minmax(0,1fr);gap:6px 8px;align-items:center}
.menu .pb{grid-column:1/3;display:flex;justify-content:space-between;align-items:baseline;gap:8px;font-size:12px;font-weight:800;background:var(--ink);color:var(--paper);padding:4px 8px}
.menu .pb .num{font:italic 900 16px var(--num);color:var(--sun);white-space:nowrap}
.menu .pb .tg{font-size:11.5px;white-space:nowrap}
.menu .gold{color:#f2c230}.menu .silver{color:#c9d0da}.menu .bronze{color:#d98d4a}
.menu .medal{display:inline-block;font:900 13px var(--zh);padding:2px 9px;border:2.5px solid var(--ink);border-radius:12px;margin-left:6px;vertical-align:middle;color:var(--ink)}
.menu .medal.gold{background:#f2c230}.menu .medal.silver{background:#c9d0da}.menu .medal.bronze{background:#d98d4a}.menu .medal.none{background:var(--paper)}
.menu .splits{display:grid;grid-template-columns:auto 1fr auto;gap:2px 10px;font-size:12.5px;font-weight:800;margin:4px 0}
.menu .splits .num{font:italic 900 14px var(--num);text-align:right}
.menu .splits .dn{color:#16806f}.menu .splits .up{color:#c0301a}
.menu .feelnote{font-size:11.5px;font-weight:700;line-height:1.45;background:rgba(42,167,160,.14);border-left:4px solid var(--teal);padding:4px 8px}
.menu .toast{position:absolute;left:50%;top:calc(120px + var(--safe-area-inset-top));transform:translateX(-50%);max-width:86vw;max-width:min(340px,86vw);width:max-content;box-sizing:border-box;background:var(--ink);color:var(--paper);border:3px solid var(--paper);font-weight:800;font-size:13px;line-height:1.45;padding:7px 12px;opacity:0;transition:opacity .25s;pointer-events:none;z-index:5;text-align:center}
.menu .toast.on{opacity:1}
.menu .busy{position:absolute;top:0;right:0;bottom:0;left:0;display:none;align-items:center;justify-content:center;background:rgba(26,20,32,.45);z-index:4}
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
.menu .veil{position:absolute;top:0;right:0;bottom:0;left:0;background:rgba(26,20,32,.55);display:none;overflow:auto;-webkit-overflow-scrolling:touch;padding:calc(14px + var(--safe-area-inset-top)) 14px calc(14px + var(--safe-area-inset-bottom));box-sizing:border-box}
.menu .veil.on{display:flex}
.menu .dlg{width:100%;width:min(430px,100%);margin:auto;box-sizing:border-box;padding:14px 16px 16px;display:flex;flex-direction:column;gap:10px}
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
.menu .loading{position:absolute;top:0;right:0;bottom:0;left:0;display:none;align-items:center;justify-content:center;background:var(--ink);color:var(--sun);font:italic 900 34px var(--num)}
.menu .loading.on{display:flex}
/* [界] 操作方式、手感说明、调校分组、吸底按钮、横屏车库可滚动 */
.menu .pair.feel{grid-template-columns:auto minmax(0,1fr) minmax(0,1.25fr)}
.menu .feelhint{font-size:10.5px;font-weight:700;line-height:1.35;opacity:.62;padding-left:2px}
.menu .feelhint span{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.menu .feelhint b{display:inline-block;min-width:3.4em;margin-right:2px}
.menu .feelhint span.sel{opacity:1;color:var(--ink)}
.menu .feelhint span.sel b{color:var(--hot)}
.menu .feelhint{opacity:1}.menu .feelhint span{opacity:.55}.menu .feelhint span.sel{opacity:1}
.menu .opt button .ic{display:inline-block;font-size:10px;margin-right:3px;opacity:.85;transform:translateY(-1px)}
.menu .dlg .tune{border-top:0;padding-top:0;gap:6px}
.menu .tune .t input{margin:0;box-sizing:border-box;max-width:100%}
.menu .tune .t label{min-width:0}
.menu .tune .t label span{min-width:0;overflow-wrap:anywhere}
.menu .grp{border:2.5px solid var(--ink);background:#fff;box-shadow:2px 2px 0 var(--ink)}
.menu .grp>summary{list-style:none;cursor:pointer;display:flex;align-items:center;gap:8px;padding:7px 10px;font-weight:900;font-size:13.5px}
.menu .grp>summary::-webkit-details-marker{display:none}
.menu .grp>summary::before{content:'▶';font-size:10px;transition:transform .15s}
.menu .grp[open]>summary::before{transform:rotate(90deg)}
.menu .grp>summary small{margin-left:auto;font-size:11px;font-weight:800;opacity:.6}
.menu .grp>summary small.mod{opacity:1;color:var(--hot)}
.menu .grp .rows{display:flex;flex-direction:column;gap:7px;padding:2px 10px 10px;border-top:2px dashed var(--ink);padding-top:8px}
.menu .dlg .btns.dock{position:sticky;bottom:-16px;margin:2px -16px -16px;padding:10px 16px 12px;background:var(--paper);border-top:3px solid var(--ink);z-index:2}
.menu .sheet>*{flex:none}
.menu.land .sheet{justify-content:flex-start;overflow-y:auto;overflow-x:hidden;-webkit-overflow-scrolling:touch;padding:0 6px 6px 0;scrollbar-width:thin}
.menu.land .sheet>:first-child{margin-top:auto}
.menu.land .go{position:sticky;bottom:0;z-index:1}
@media (max-height:520px) and (orientation:landscape){.menu .opt.g3{grid-template-columns:repeat(4,minmax(0,1fr))}.menu .opt.g3 button,.menu .opt.gt button{padding:4px 1px;font-size:11px}.menu .feelhint{font-size:10px}.menu .title h1{font-size:32px}.menu .car .tag,.menu .how{display:none}.menu .stats{grid-template-columns:auto 1fr auto auto 1fr auto;gap:2px 6px;font-size:10.5px}.menu .stats .v{font-size:11.5px}.menu .car{padding:6px 10px 7px}.menu .car .name b{font-size:19px}.menu .car .nav{width:34px;height:34px}.menu .car .badges{margin:5px 0}.menu .opts{padding:6px 8px;gap:4px 8px;font-size:11.5px}.menu .opt button{padding:4px 2px;font-size:11.5px}.menu.land .sheet{top:calc(6px + var(--safe-area-inset-top));gap:6px;width:50vw;width:min(400px,50vw)}.menu .go{font-size:19px;padding:5px 0 6px}.menu .gear{right:auto;left:calc(14px + var(--safe-area-inset-left));top:auto;bottom:calc(12px + var(--safe-area-inset-bottom))}}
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
  /** 无限公路：结束这一程并结算。 */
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
  /** The pause menu was opened in an endless run (its settings page returns to the same pause menu). */
  private endlessPause = false;
  private readonly toastEl: HTMLDivElement;
  private readonly busyEl: HTMLDivElement;
  private toastTimer = 0;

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
    // 模式：赛段（计时、奖牌、影子车）或无限公路（不停地开，记里程）。选无限公路时没有在跑长路的话，换到塞拉隆达。
    el('span', '', opts, '模式');
    const modeOpt = el('div', 'opt', opts);
    for (const [text, m] of [
      ['赛段计时', 'stage'],
      ['无限公路', 'endless'],
    ] as const) {
      const b = el('button', '', modeOpt, text);
      b.addEventListener('click', () => {
        if (m === 'endless' && this.s.mode !== 'endless' && !COURSES.find((c) => c.id === this.s.trackId)?.longRoad) {
          const long = COURSES.find((c) => c.longRoad);
          if (long) this.s.trackId = long.id;
        }
        this.s.mode = m;
        cb.onUi();
        cb.onChange();
        this.refresh();
      });
      this.optButtons.push({ key: 'mode', value: m, b });
    }
    // [界声] Rally stages only (flat circuits and the test mountain road are hidden, see GARAGE_COURSES): one row of
    // three or four; five or more wrap in rows of three.
    option(
      '赛道',
      'trackId',
      GARAGE_COURSES.map((c) => [c.name, c.id] as [string, string]),
      opts,
      'opt gt',
    );
    const trk = opts.querySelector<HTMLElement>('.opt.gt');
    if (trk) trk.style.setProperty('--n', String(GARAGE_COURSES.length <= 4 ? GARAGE_COURSES.length : 3));
    const pair = el('div', 'pair', opts);
    option(
      '视角',
      'view',
      [
        ['追尾', 'chase'],
        ['车内', 'cockpit'],
      ],
      pair,
    );
    this.schemeRow(pair);
    const feel = el('div', 'pair feel', opts);
    this.feelRow(feel, undefined, '手感');
    el('div', 'feelhint', feel);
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
    const ctl = !touch
      ? '按 <b>← →</b> 或 A D：车尾往那边甩；松手收直。'
      : this.s.control === 'tap'
        ? '按住左下 <b>◀</b> / 右下 <b>▶</b>：按得越久车尾甩得越多；松手收直。'
        : '按住屏幕任意处<b>左右拉</b>：拉多少，车尾甩多少；松手收直。';
    this.how.innerHTML = `<b>${course.name}</b>：${course.description}<br>${ctl}<small>${course.credit ?? ''}</small>`;
    this.refreshFeelHint();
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
    const course = COURSES.find((c) => c.id === this.s.trackId) ?? COURSES[0];
    if (this.s.mode === 'endless') {
      // The endless road: the longest distance so far with this car here.
      const km = this.s.endlessBestKm?.[`${course.id}:${spec.id}`] ?? 0;
      this.pbLine.innerHTML = `<span class="tg">无限公路 · 一直开，暂停里可结束结算</span><span class="num">${km > 0 ? `最远 ${km.toFixed(1)} km` : `<small>${spec.name} 还没开过</small>`}</span>`;
      this.refreshHow();
      return;
    }
    // The stage: the medal times for this car, and the best run so far (with its medal).
    const t = stageTargets(course, spec.id, this.s.feel);
    const run = loadBest(course.id, spec.id, this.s.feel);
    const m = run ? medalFor(run.time, t) : null;
    this.pbLine.innerHTML =
      `<span class="tg"><b class="gold">金</b> ${formatTime(t.gold)} · <b class="silver">银</b> ${formatTime(t.silver)} · <b class="bronze">铜</b> ${formatTime(t.bronze)}</span>` +
      `<span class="num">${run ? `${m ? `<b class="${m}">${MEDAL_NAME[m]}</b> ` : ''}${formatTime(run.time)}` : `<small>${spec.name} 还没跑过</small>`}</span>`;
    this.refreshHow();
  }

  /** [界] The touch scheme row: 滑动 (drag anywhere) or 点按 (hold the ◀ ▶ pads). Remembered; live even mid-race. */
  private schemeRow(parent: HTMLElement, label = '操作'): void {
    el('span', '', parent, label);
    const o = el('div', 'opt', parent);
    const icon: Record<TouchScheme, string> = { swipe: '⇆', tap: '◀▶' };
    for (const m of ['swipe', 'tap'] as TouchScheme[]) {
      const b = el('button', '', o, `<span class="ic">${icon[m]}</span>${SCHEME_NAME[m]}`);
      b.dataset.scheme = m;
      b.classList.toggle('sel', this.s.control === m);
      b.addEventListener('click', () => {
        this.s.control = m;
        this.cb.onUi();
        this.cb.onChange();
        for (const x of this.root.querySelectorAll<HTMLButtonElement>('button[data-scheme]')) x.classList.toggle('sel', x.dataset.scheme === this.s.control);
        this.toast(m === 'tap' ? '操作「点按」：按住左下 ◀ 或右下 ▶，按得越久甩得越多，松手回正' : '操作「滑动」：按住屏幕任意处左右拉，拉多少甩多少，松手回正');
        this.refreshHow();
      });
    }
  }

  /** [界] One line per feel preset beside the buttons, the chosen one in ink. */
  private refreshFeelHint(): void {
    const say: Record<string, string> = { grippy: '容错高、甩起来顺', rally: '贴近真车砂石极限' };
    const html = ['grippy', 'rally']
      .map((id) => {
        const p = FEEL_PRESETS.find((x) => x.id === id);
        return p ? `<span class="${this.s.feel === id ? 'sel' : ''}"><b>${p.name}</b>${say[id]}</span>` : '';
      })
      .join('');
    for (const h of this.root.querySelectorAll<HTMLElement>('.feelhint')) if (h.innerHTML !== html) h.innerHTML = html;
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
        this.toast(`手感「${p.name}」：${note}`);
        this.refresh();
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

  private buttons(parent: HTMLElement, list: [string, () => void, boolean?][], cls = ''): void {
    const row = el('div', `btns${cls ? ` ${cls}` : ''}`, parent);
    for (const [text, fn, main] of list) {
      const b = el('button', main ? 'main' : '', row, text);
      b.addEventListener('click', () => {
        this.cb.onUi();
        fn();
      });
    }
  }

  showPause(endless = false): void {
    this.endlessPause = endless;
    this.garage.style.display = 'none';
    const d = this.dialog();
    el('h2', '', d, endless ? '暂停 · 无限公路' : '暂停');
    this.audioLines(d);
    const o = el('div', 'opts', d);
    this.feelRow(o);
    el('span', '', o);
    el('div', 'feelhint', o);
    this.schemeRow(o);
    this.refreshFeelHint();
    this.buttons(d, [
      ['继续', () => this.cb.onResume(), true],
      ...(endless ? ([['结束并结算', () => this.cb.onEndEndless()]] as [string, () => void][]) : []),
      ['重新开始', () => this.cb.onRestart()],
      ['回车库', () => this.cb.onQuit()],
      ['设置', () => this.showSettings(true)],
    ]);
    const touch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
    if (!touch) el('div', 'small', d, '键盘：← → 或 A D 甩尾 · R 复位到路上 · C 拉远镜头 · Esc 暂停');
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

  /**
   * The end of a stage: the time, the medal it earned, against the best run before it (split by split), the drift
   * total. A first run has nothing to beat, so it is never called a record.
   */
  showStage(o: { time: number; medal: Medal; targets: { gold: number; silver: number; bronze: number }; prev: number; newBest: boolean; splits: number[]; prevSplits: number[]; drift: number; driftBest: number; saved: boolean }): void {
    this.garage.style.display = 'none';
    const d = this.dialog();
    const medal = o.medal ? `<span class="medal ${o.medal}">${MEDAL_NAME[o.medal]}</span>` : '<span class="medal none">无奖牌</span>';
    el('h2', '', d, `<span>完赛 ${medal}</span><em style="font-size:40px">${formatTime(o.time)}</em>`);
    if (o.prev > 0) {
      const dt = o.time - o.prev;
      el('div', 'line', d, `<span>之前最好 ${formatTime(o.prev)}${o.newBest ? ' <b style="color:var(--hot)">新纪录!</b>' : ''}</span><span class="num" style="color:${dt < 0 ? '#16806f' : '#c0301a'}">${dt < 0 ? '−' : '+'}${Math.abs(dt).toFixed(2)}</span>`);
    } else el('div', 'line', d, '<span>第一次跑这条赛段：记为最好，下次会有影子车陪跑</span><span></span>');
    if (o.splits.length > 1) {
      const g = el('div', 'splits', d);
      o.splits.forEach((t, i) => {
        const last = i === o.splits.length - 1;
        const ref = o.prevSplits[i] ?? 0;
        const dd = t > 0 && ref > 0 ? t - ref : NaN;
        el('span', '', g, last ? '终点' : `分段 ${i + 1}`);
        el('span', 'num', g, formatTime(t));
        el('span', `num ${dd < 0 ? 'dn' : 'up'}`, g, Number.isFinite(dd) ? `${dd < 0 ? '−' : '+'}${Math.abs(dd).toFixed(2)}` : '');
      });
    }
    const t = o.targets;
    el('div', 'line', d, `<span><b class="gold">金</b> ${formatTime(t.gold)} · <b class="silver">银</b> ${formatTime(t.silver)} · <b class="bronze">铜</b> ${formatTime(t.bronze)}</span><span></span>`);
    el('div', 'line', d, `<span>漂移总分${o.driftBest > 0 && o.drift > o.driftBest ? ' <b style="color:var(--hot)">新高!</b>' : ''}</span><span class="num">${Math.round(o.drift)}${o.driftBest > 0 ? ` <small style="opacity:.6">/ 最高 ${Math.round(Math.max(o.drift, o.driftBest))}</small>` : ''}</span>`);
    if (o.newBest && !o.saved) el('div', 'small', d, '这台设备存不下影子车（存储已满或被禁用），成绩只记在这一次。');
    this.buttons(d, [
      ['再跑一次', () => this.cb.onRestart(), true],
      ['换车', () => this.cb.onQuit()],
    ]);
  }

  /** 无限公路结算：这一程的里程、时间、平均时速、经过的垭口、绕完的环线、漂移分。 */
  showEndless(o: { km: number; bestBefore: number; seconds: number; avgKmh: number; laps: number; passes: number; drift: number; driftBest: number }): void {
    this.garage.style.display = 'none';
    const d = this.dialog();
    const record = o.km > 0.05 && o.km > o.bestBefore;
    el('h2', '', d, `<span>无限公路${record && o.bestBefore > 0 ? ' <b style="color:var(--hot)">最远新纪录!</b>' : ''}</span><em style="font-size:38px">${o.km.toFixed(2)} km</em>`);
    el('div', 'line', d, `<span>行驶时间</span><span class="num">${formatTime(o.seconds)}</span>`);
    el('div', 'line', d, `<span>平均时速</span><span class="num">${Math.round(o.avgKmh)} km/h</span>`);
    el('div', 'line', d, `<span>经过垭口 / 绕完环线</span><span class="num">${o.passes} 处 / ${o.laps} 圈</span>`);
    if (o.bestBefore > 0) el('div', 'line', d, `<span>之前最远</span><span class="num">${o.bestBefore.toFixed(2)} km</span>`);
    el('div', 'line', d, `<span>漂移总分${o.driftBest > 0 && o.drift > o.driftBest ? ' <b style="color:var(--hot)">新高!</b>' : ''}</span><span class="num">${Math.round(o.drift)}${o.driftBest > 0 ? ` <small style="opacity:.6">/ 最高 ${Math.round(Math.max(o.drift, o.driftBest))}</small>` : ''}</span>`);
    this.buttons(d, [
      ['再开一程', () => this.cb.onRestart(), true],
      ['回车库', () => this.cb.onQuit()],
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

  /** 高级设置（全部滑杆、导出）默认藏起来：连点「设置」标题 5 下才出现。玩家只需要动几样简单的。 */
  private devSettings = false;
  private devTaps = 0;

  showSettings(inRace: boolean): void {
    const d = this.dialog();
    const title = el('h2', '', d, '设置');
    title.addEventListener('click', () => {
      if (++this.devTaps >= 5) {
        this.devTaps = 0;
        this.devSettings = !this.devSettings;
        this.showSettings(inRace);
      }
    });
    this.audioLines(d);
    const lo = el('div', 'opts', d);
    this.toggle(lo, '静音键打开时也出声', 'loud');
    this.toggle(lo, canVibrate() || MINI ? '震动' : '震动（苹果：试验）', 'vibrate');
    el('div', 'sec', d, '操作');
    const co = el('div', 'opts', d);
    this.schemeRow(co, '手机上');
    el('div', 'small', d, '滑动：按住屏幕左右拉，拉多少甩多少。点按：按住左下 ◀ / 右下 ▶。');
    // 以下是高级设置：玩家看不到，开发调试用（连点标题 5 下打开）。
    const adv = el('div', '', d);
    if (!this.devSettings) {
      adv.style.display = 'none';
    }
    const dAdv = adv;
    el('div', 'sec', dAdv, '高级（开发）');
    const exp = el('div', 'opts', dAdv);
    void exp;
    this.buttons(dAdv, [
      [
        '复制我的全部设置',
        () => {
          const text = JSON.stringify(this.s);
          const done = (): void => this.toast('已复制，把它发给开发者即可');
          const fallback = (): void => {
            const ta = el('textarea', '', dAdv);
            ta.value = text;
            ta.readOnly = true;
            ta.style.cssText = 'width:100%;height:120px;font-size:11px';
            ta.select();
            this.toast('复制失败：请手动全选下面的文字复制');
          };
          if (!MINI && navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done, fallback);
          else fallback();
        },
      ],
    ]);
    const fb = el('div', 'opts', dAdv);
    this.toggle(fb, '边缘闪光', 'flash');
    this.toggle(fb, '底盘小仪表', 'chassis');
    this.toggle(fb, '拇指轨迹', 'thumbGuide');
    this.buttons(dAdv, [['试一下震动和闪光', () => buzz('test')]]);
    el('div', 'sec', d, '手感');
    const fo = el('div', 'opts', d);
    const note = el('div', 'feelnote', d);
    const sync = (): void => {
      const p = FEEL_PRESETS.find((x) => x.id === this.s.feel);
      note.textContent = p ? `「${p.name}」：${p.note}` : '';
    };
    const tune = el('div', 'tune', d);
    const rows: { id: string; input: HTMLInputElement; val: HTMLElement; mark: HTMLElement }[] = [];
    // [界] The sliders in folded groups (one open at a time is enough on a phone); each says how many were changed.
    const groups: { name: string; test: (id: string) => boolean; ids: string[]; count?: HTMLElement }[] = [
      { name: '操作', test: (id) => id.startsWith('touch.') || id.startsWith('tap.'), ids: [] },
      { name: '自动车手', test: (id) => id.startsWith('pilot.'), ids: [] },
      { name: '抓地与甩尾', test: (id) => id.startsWith('arc.'), ids: [] },
      { name: '整体速度与车身', test: (id) => id.startsWith('game.') || id.startsWith('body.'), ids: [] },
      { name: '镜头', test: (id) => ['camera.dist', 'camera.height', 'camera.fov', 'camera.vert', 'camera.slide', 'camera.roll'].includes(id), ids: [] },
      { name: '画面反馈', test: (id) => id.startsWith('camera.'), ids: [] },
      { name: '其它', test: () => true, ids: [] },
    ];
    const syncRows = (): void => {
      const base = baseValues(this.s);
      for (const r of rows) {
        const t = TUNABLES.find((x) => x.id === r.id);
        if (!t) continue;
        r.input.value = String(t.value);
        r.val.textContent = String(t.value);
        r.mark.textContent = r.id in this.s.tuning ? `（默认 ${base[r.id] ?? ''}）` : '';
      }
      for (const g of groups) {
        if (!g.count) continue;
        const n = g.ids.filter((id) => id in this.s.tuning).length;
        g.count.textContent = n ? `改过 ${n} 项` : `${g.ids.length} 项`;
        g.count.classList.toggle('mod', n > 0);
      }
    };
    this.feelRow(fo, () => {
      sync();
      syncRows();
    });
    sync();
    el('div', 'small', dAdv, '下面是手感参数，按组展开，拖动立刻生效（比赛中也可以在暂停里调）。只有改过的才会记在这台设备上。');
    dAdv.appendChild(tune);
    const byGroup = new Map<(typeof groups)[number], Tunable[]>();
    for (const t of TUNABLES) {
      const g = groups.find((x) => x.test(t.id)) as (typeof groups)[number];
      g.ids.push(t.id);
      byGroup.set(g, [...(byGroup.get(g) ?? []), t]);
    }
    for (const g of groups) {
      const list = byGroup.get(g);
      if (!list) continue;
      const det = el('details', 'grp', tune);
      const sum = el('summary', '', det, `<span>${g.name}</span>`);
      g.count = el('small', '', sum);
      const box = el('div', 'rows', det);
      for (const t of list) {
        const row = el('div', 't', box);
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
    }
    syncRows();
    this.buttons(d, [
      ...((this.devSettings ? [
      [
        '恢复默认',
        () => {
          resetTuning(this.s);
          this.cb.onChange();
          syncRows();
          this.toast(this.s.feel ? '滑杆已恢复为所选手感方案的数值' : '滑杆已恢复默认值');
        },
      ],
      ] : []) as Parameters<Menu['buttons']>[1]),
      [
        '好了',
        () => {
          if (inRace) this.showPause(this.endlessPause);
          else this.showGarage();
        },
        true,
      ],
    ], 'dock');
  }
}
