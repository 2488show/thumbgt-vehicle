/**
 * Everything that is not driving: the garage (pick a car, hear it, set the race), pause, results and the settings
 * sheet with the feel sliders. Plain DOM over the 3D view; the car being chosen stands on the start line behind it.
 */
import { CAR_SPECS, peakPower, specOf, type CarSpec } from '../core/cars';
import { LEVELS, TUNABLES, type Settings } from './settings';
import { COURSES } from '../core/courses';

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
@media (orientation:portrait){.menu .title h1{font-size:36px}.menu .title p{font-size:11px}}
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
    const option = (label: string, key: keyof Settings, choices: [string, number | string][]): void => {
      el('span', '', opts, label);
      const o = el('div', 'opt', opts);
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
    option(
      '赛道',
      'trackId',
      COURSES.map((c) => [c.name, c.id] as [string, string]),
    );
    option('圈数', 'laps', [
      ['1', 1],
      ['2', 2],
      ['3', 3],
      ['5', 5],
    ]);
    option('对手', 'rivals', [
      ['0', 0],
      ['1', 1],
      ['3', 3],
      ['5', 5],
    ]);
    option(
      '水平',
      'level',
      LEVELS.map((l, i) => [l.name, i] as [string, number]),
    );
    this.how = el('div', 'how', opts);
    this.soundNote = el('div', 'snd', opts);
    this.soundNote.style.display = 'none';
    const go = el('button', 'go', sheet, '出发');
    go.addEventListener('click', () => cb.onStart());

    this.veil = el('div', 'veil', this.root);
    this.dlg = el('div', 'card dlg', this.veil);
    this.loading = el('div', 'loading', this.root, '装车中…');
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
    this.refreshHow();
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

  showPause(): void {
    this.garage.style.display = 'none';
    const d = this.dialog();
    el('h2', '', d, '暂停');
    this.audioLines(d);
    this.buttons(d, [
      ['继续', () => this.cb.onResume(), true],
      ['重新开始', () => this.cb.onRestart()],
      ['回车库', () => this.cb.onQuit()],
    ]);
    el('div', 'small', d, '键盘：空格 手刹 · R 复位到路上 · C 拉远镜头 · Esc 暂停');
  }

  showResults(position: number, total: number, rows: ResultRow[], drift: number, bestLap: string, record: boolean): void {
    this.garage.style.display = 'none';
    const d = this.dialog();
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
    el('div', 'line', d, `<span>最快单圈${record ? ' <b style="color:var(--hot)">新纪录!</b>' : ''}</span><span class="num">${bestLap}</span>`);
    el('div', 'line', d, `<span>漂移总分</span><span class="num">${Math.round(drift)}</span>`);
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

  showSettings(inRace: boolean): void {
    const d = this.dialog();
    el('h2', '', d, '设置');
    this.audioLines(d);
    el('div', 'small', d, '下面是手感参数，拖动立刻生效（比赛中也可以在暂停里调）。数值会记在这台设备上。');
    const tune = el('div', 'tune', d);
    for (const t of TUNABLES) {
      const row = el('div', 't', tune);
      const label = el('label', '', row, `<span>${t.label}</span>`);
      const val = el('b', '', label, String(t.value));
      const input = el('input', '', row);
      input.type = 'range';
      input.min = String(t.min);
      input.max = String(t.max);
      input.step = String(t.step);
      input.value = String(t.value);
      input.addEventListener('input', () => {
        this.cb.onTune(t.id, Number(input.value));
        val.textContent = String(t.value);
      });
    }
    this.buttons(d, [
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
