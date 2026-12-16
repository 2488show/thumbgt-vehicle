/**
 * Race HUD, drawn like a comic page: paper panels with ink borders, slanted numbers, a rev counter in the middle.
 * DOM for text, two small canvases for the gauge cluster and the course map.
 */
import { LOOK } from './settings';
import { specOf } from '../core/cars';
import type { CarState, World } from '../core/types';
import type { ControlsView } from './Controls';

export const HUD_CSS = /* css */ `
.hud{position:absolute;inset:0;pointer-events:none;color:var(--ink);font-family:var(--zh);user-select:none;-webkit-user-select:none;overflow:hidden}
.hud .panel{position:absolute;background:var(--paper);border:3px solid var(--ink);box-shadow:4px 4px 0 var(--ink);transform:skewX(-8deg);padding:4px 12px 4px 10px}
.hud .panel>*{transform:skewX(8deg)}
.hud .num{font-family:var(--num);font-style:italic;font-weight:900;letter-spacing:-.02em;line-height:1}
.hud .pos{top:calc(10px + env(safe-area-inset-top));left:calc(14px + env(safe-area-inset-left));display:flex;align-items:baseline;gap:6px;background:var(--sun)}
.hud .pos .p{font-size:40px}
.hud .pos .of{font-size:18px;opacity:.75}
.hud .lap{position:absolute;top:calc(68px + env(safe-area-inset-top));left:calc(16px + env(safe-area-inset-left));font-size:12px;font-weight:900;display:flex;gap:6px;align-items:baseline;background:var(--ink);color:var(--paper);padding:3px 10px 3px 8px;transform:skewX(-8deg)}
.hud .lap .num{font-size:19px}
.hud .time{top:calc(10px + env(safe-area-inset-top));right:calc(64px + env(safe-area-inset-right));text-align:right;min-width:118px}
.hud .time .now{font-size:26px}
.hud .time .sub{font-size:12px;font-weight:800;display:flex;justify-content:space-between;gap:10px;opacity:.85}
.hud .time .sub .num{font-size:14px}
.hud .pause{position:absolute;top:calc(10px + env(safe-area-inset-top));right:calc(12px + env(safe-area-inset-right));width:40px;height:40px;pointer-events:auto;background:var(--paper);border:3px solid var(--ink);box-shadow:3px 3px 0 var(--ink);border-radius:50%;font:900 15px var(--num);color:var(--ink);padding:0;cursor:pointer}
.hud .pause:active,.hud .reset:active{transform:translate(2px,2px);box-shadow:1px 1px 0 var(--ink)}
.hud .reset{position:absolute;top:calc(58px + env(safe-area-inset-top));right:calc(12px + env(safe-area-inset-right));width:40px;height:40px;pointer-events:auto;background:var(--sun);border:3px solid var(--ink);box-shadow:3px 3px 0 var(--ink);border-radius:50%;font:900 11px var(--zh);color:var(--ink);padding:0;cursor:pointer;line-height:1}
.hud.port .reset{top:calc(10px + env(safe-area-inset-top));right:calc(60px + env(safe-area-inset-right))}
.hud.port .time{right:calc(108px + env(safe-area-inset-right));min-width:100px}
.hud.port .time .now{font-size:22px}
.hud canvas.gauge{position:absolute;left:50%;bottom:calc(8px + env(safe-area-inset-bottom));transform:translateX(-50%);transform-origin:50% 100%}
.hud canvas.gauge.pop{animation:gpop .22s ease-out}
@keyframes gpop{0%{transform:translateX(-50%) scale(1.2) translateY(5px)}100%{transform:translateX(-50%) scale(1)}}
.hud canvas.map{position:absolute}
.hud.land canvas.map{left:calc(12px + env(safe-area-inset-left));bottom:calc(10px + env(safe-area-inset-bottom));width:132px;height:132px}
.hud.port canvas.map{right:calc(10px + env(safe-area-inset-right));top:calc(74px + env(safe-area-inset-top));width:104px;height:104px}
.hud .tow{left:50%;top:calc(64px + env(safe-area-inset-top));transform:translateX(-50%) skewX(-8deg);background:#fff;display:flex;align-items:center;gap:8px;font-weight:900;font-size:13px;opacity:0;transition:opacity .15s}
.hud .tow.on{opacity:1}
.hud .tow .bar{width:84px;height:10px;border:2px solid var(--ink);background:var(--paper)}
.hud .tow .bar i{display:block;height:100%;background:var(--teal);width:0}
.hud .arc{position:absolute;left:50%;bottom:calc(150px + env(safe-area-inset-bottom));width:230px;height:74px;transform:translateX(-50%);opacity:0;pointer-events:none}
.hud .drift{left:50%;top:calc(104px + env(safe-area-inset-top));transform:translateX(-50%) skewX(-8deg) rotate(-2deg);background:var(--hot);color:#fff;border-color:var(--ink);opacity:0;transition:opacity .2s;text-align:center;white-space:nowrap}
.hud .drift.on{opacity:1}
.hud .drift .lbl{font-size:12px;font-weight:900;letter-spacing:.1em}
.hud .drift .num{font-size:26px;-webkit-text-stroke:1px var(--ink)}
.hud .big{position:absolute;left:50%;top:38%;transform:translate(-50%,-50%);font:italic 900 120px var(--num);color:var(--sun);-webkit-text-stroke:5px var(--ink);paint-order:stroke fill;text-shadow:7px 7px 0 var(--ink);opacity:0;white-space:nowrap}
.hud .big.zh{font-family:var(--zh);font-size:64px;font-style:normal;-webkit-text-stroke:4px var(--ink)}
.hud .big.show{animation:hudPop .9s cubic-bezier(.2,1.6,.4,1) both}
.hud .big.hold{animation:hudPopHold 1.6s cubic-bezier(.2,1.6,.4,1) both}
@keyframes hudPop{0%{opacity:0;transform:translate(-50%,-50%) scale(2.2) rotate(-8deg)}18%{opacity:1;transform:translate(-50%,-50%) scale(1) rotate(-4deg)}70%{opacity:1}100%{opacity:0;transform:translate(-50%,-50%) scale(.9) rotate(-4deg)}}
@keyframes hudPopHold{0%{opacity:0;transform:translate(-50%,-50%) scale(2.2) rotate(-8deg)}12%{opacity:1;transform:translate(-50%,-50%) scale(1) rotate(-4deg)}85%{opacity:1}100%{opacity:0;transform:translate(-50%,-50%) scale(.95) rotate(-4deg)}}
.hud .note{position:absolute;left:50%;top:22%;transform:translateX(-50%) skewX(-8deg);background:var(--ink);color:var(--paper);font-weight:900;font-size:15px;padding:5px 14px;opacity:0;transition:opacity .2s;white-space:nowrap}
.hud .note.on{opacity:1}
.hud .ring{position:absolute;width:124px;height:124px;margin:-62px 0 0 -62px;border:3px solid rgba(244,236,216,.55);border-radius:50%;opacity:0;transition:opacity .12s}
.hud .knob{position:absolute;width:46px;height:46px;margin:-23px 0 0 -23px;border-radius:50%;background:var(--paper);border:3px solid var(--ink);box-shadow:3px 3px 0 var(--ink);opacity:0;transition:opacity .12s}
.hud .ring.on,.hud .knob.on{opacity:.9}
.hud .pad{position:absolute;right:calc(18px + env(safe-area-inset-right));width:112px;height:min(84px,calc(50vh - 70px));border:3px solid var(--ink);background:rgba(244,236,216,.82);box-shadow:4px 4px 0 var(--ink);transform:skewX(-8deg);display:flex;flex-direction:column;align-items:center;justify-content:center;font-weight:900;font-size:12px;line-height:1.15}
.hud .pad b{font:italic 900 30px var(--num)}
.hud .pad.up{bottom:calc(50% - 22px)}
.hud .pad.down{top:calc(50% + 34px);background:rgba(255,198,90,.86)}
.hud .pad.held{transform:skewX(-8deg) translate(3px,3px);box-shadow:1px 1px 0 var(--ink);background:var(--hot);color:#fff}
.hud.port .pad{display:none}
.hud .hint{position:absolute;left:50%;top:calc(96px + env(safe-area-inset-top));transform:translateX(-50%);background:rgba(26,20,32,.78);color:var(--paper);font-size:13px;font-weight:700;padding:6px 14px;border-radius:4px;opacity:0;transition:opacity .4s;white-space:nowrap;max-width:92vw;text-align:center}
.hud .hint.on{opacity:1}
@media (max-height:430px){.hud .lap{top:calc(58px + env(safe-area-inset-top))}.hud .pos .p{font-size:32px}.hud .big{font-size:90px}}
`;

const fmt = (t: number): string => {
  if (!(t > 0) || !Number.isFinite(t)) return '-:--.--';
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s < 10 ? '0' : ''}${s.toFixed(2)}`;
};
export const formatTime = fmt;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, parent: HTMLElement, html = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  e.className = cls;
  if (html) e.innerHTML = html;
  parent.appendChild(e);
  return e;
};

export class Hud {
  private readonly arc: HTMLCanvasElement;
  private arcAlpha = 0;
  readonly root: HTMLDivElement;
  onPause: (() => void) | null = null;
  onReset: (() => void) | null = null;

  private readonly posP: HTMLElement;
  private readonly posOf: HTMLElement;
  private readonly lapN: HTMLElement;
  private readonly timeNow: HTMLElement;
  private readonly timeBest: HTMLElement;
  private readonly timeLast: HTMLElement;
  private readonly gauge: HTMLCanvasElement;
  private readonly map: HTMLCanvasElement;
  private readonly tow: HTMLElement;
  private readonly towBar: HTMLElement;
  private readonly drift: HTMLElement;
  private readonly driftNum: HTMLElement;
  private readonly driftLbl: HTMLElement;
  private readonly big: HTMLElement;
  private readonly note: HTMLElement;
  private readonly hint: HTMLElement;
  private noteTimer = 0;
  private hintTimer = 0;
  private portrait = false;
  private gaugeW = 300;
  /** Height of the gauge cluster in CSS px (the camera frames the car above it). */
  gaugeH = 150;
  private dpr = 1;
  private mapPts: { x: number; z: number }[] = [];
  private mapBox = { x0: 0, z0: 0, scale: 1, ox: 0, oz: 0 };
  private mapBase: HTMLCanvasElement | null = null;
  private last = { pos: -1, of: -1, lap: -1, laps: -1, best: -1, lastLap: -1 };
  private frame = 0;

  constructor(parent: HTMLElement) {
    this.root = el('div', 'hud', parent);
    const pos = el('div', 'panel pos', this.root);
    this.posP = el('span', 'num p', pos, 'P1');
    this.posOf = el('span', 'num of', pos, '/6');
    const lap = el('div', 'lap', this.root, '<span>圈</span>');
    this.lapN = el('span', 'num', lap, '1/3');
    const time = el('div', 'panel time', this.root);
    this.timeNow = el('div', 'num now', time, '0:00.00');
    const sub = el('div', 'sub', time);
    this.timeBest = el('span', '', sub, '最快 <span class="num">-:--.--</span>');
    this.timeLast = el('span', '', sub, '');
    const pause = el('button', 'pause', this.root, 'II');
    pause.setAttribute('aria-label', '暂停');
    pause.addEventListener('pointerdown', (e) => e.stopPropagation());
    pause.addEventListener('click', () => this.onPause?.());
    const reset = el('button', 'reset', this.root, '复位');
    reset.setAttribute('aria-label', '把车拖回路上');
    reset.addEventListener('pointerdown', (e) => e.stopPropagation());
    reset.addEventListener('click', () => this.onReset?.());
    this.gauge = el('canvas', 'gauge', this.root);
    this.map = el('canvas', 'map', this.root);
    this.tow = el('div', 'panel tow', this.root, '<span>尾流</span><span class="bar"><i></i></span><span class="num pct">0%</span>');
    this.towBar = this.tow.querySelector('i') as HTMLElement;
    this.arc = document.createElement('canvas');
    this.arc.className = 'arc';
    this.root.appendChild(this.arc);
    this.drift = el('div', 'panel drift', this.root);
    this.driftLbl = el('div', 'lbl', this.drift, '漂移');
    this.driftNum = el('div', 'num', this.drift, '0');
    this.big = el('div', 'big', this.root);
    this.note = el('div', 'note', this.root);
    this.hint = el('div', 'hint', this.root);
    this.layout();
  }

  dispose(): void {
    this.root.remove();
  }

  setVisible(v: boolean): void {
    this.root.style.display = v ? '' : 'none';
  }

  layout(): void {
    const w = this.root.clientWidth || window.innerWidth;
    const h = this.root.clientHeight || window.innerHeight;
    this.portrait = h > w;
    this.root.classList.toggle('port', this.portrait);
    this.root.classList.toggle('land', !this.portrait);
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.gaugeW = this.portrait ? Math.min(240, Math.round(w * 0.56)) : Math.min(300, Math.round(Math.min(w * 0.3, h * 0.62)));
    this.gaugeH = Math.round(this.gaugeW * 0.5);
    this.gauge.width = Math.round(this.gaugeW * this.dpr);
    this.gauge.height = Math.round(this.gaugeH * this.dpr);
    this.gauge.style.width = `${this.gaugeW}px`;
    this.gauge.style.height = `${this.gaugeH}px`;
    const ms = this.portrait ? 104 : 132;
    this.map.width = Math.round(ms * this.dpr);
    this.map.height = Math.round(ms * this.dpr);
    this.mapBase = null;
  }

  setCourse(points: { x: number; z: number }[]): void {
    this.mapPts = points;
    this.mapBase = null;
  }

  /**
   * The angle arc under the car: where the tail is, where the sweet zone is, and how full the push is.
   * `f` is the slide angle as a share of the car's full angle (signed, + = nose left).
   */
  angle(f: number, lo: number, hi: number, charge: number, show: boolean): void {
    const c = this.arc;
    const want = show ? 1 : 0;
    this.arcAlpha += (want - this.arcAlpha) * 0.2;
    c.style.opacity = this.arcAlpha.toFixed(2);
    if (this.arcAlpha < 0.02) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = 230;
    const H = 74;
    if (c.width !== W * dpr) {
      c.width = W * dpr;
      c.height = H * dpr;
    }
    const g = c.getContext('2d');
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const cx = W / 2;
    const cy = -108;
    const R = 168;
    const span = 0.62;
    const at = (x: number): number => Math.PI / 2 + x * span;
    const arc = (a: number, b: number, col: string, w: number): void => {
      g.beginPath();
      g.arc(cx, cy, R, at(Math.min(a, b)), at(Math.max(a, b)));
      g.strokeStyle = col;
      g.lineWidth = w;
      g.lineCap = 'round';
      g.stroke();
    };
    // (Screen left is positive angle: the arc is drawn mirrored so the dot moves the way the tail swings.)
    arc(-1, 1, 'rgba(20,16,30,.55)', 9);
    arc(-1, 1, 'rgba(244,236,216,.9)', 4);
    const a = Math.abs(f);
    const inZone = a >= lo && a <= hi;
    const over = a > hi;
    const zone = inZone ? '#2bd3b3' : 'rgba(43,179,163,.55)';
    arc(lo, hi, zone, 7);
    arc(-lo, -hi, zone, 7);
    // Charge: fills the zone on the side being used.
    if (charge > 0.02 && a > 0.2) {
      const sgn = f > 0 ? -1 : 1;
      arc(sgn * lo, sgn * (lo + (hi - lo) * Math.min(1, charge)), '#ffc65a', 7);
    }
    const x = Math.max(-1.08, Math.min(1.08, -f));
    const px = cx + Math.cos(at(x)) * R;
    const py = cy + Math.sin(at(x)) * R;
    g.beginPath();
    g.arc(px, py, inZone ? 9 : 7, 0, Math.PI * 2);
    g.fillStyle = over ? '#ff5a36' : inZone ? '#2bd3b3' : '#f4ecd8';
    g.fill();
    g.lineWidth = 3;
    g.strokeStyle = '#14101e';
    g.stroke();
  }

  /** A gear went in: the gauge jumps. */
  gearPop(): void {
    const g = this.gauge;
    g.classList.remove('pop');
    void g.offsetWidth;
    g.classList.add('pop');
  }

  /** Big centre call-out. `zh` picks the Chinese face; `hold` keeps it up a little longer. */
  shout(text: string, zh = false, hold = false): void {
    const b = this.big;
    b.className = 'big';
    b.textContent = text;
    void b.offsetWidth;
    b.className = `big ${zh ? 'zh ' : ''}${hold ? 'hold' : 'show'}`;
  }

  say(text: string, seconds = 2.2): void {
    this.note.textContent = text;
    this.note.classList.add('on');
    this.noteTimer = seconds;
  }

  tip(text: string, seconds = 5): void {
    this.hint.textContent = text;
    this.hint.classList.add('on');
    this.hintTimer = seconds;
  }

  update(world: World, car: CarState, dt: number, _view: ControlsView, driftScore: number, driftLive: number): void {
    this.frame++;
    if (this.noteTimer > 0 && (this.noteTimer -= dt) <= 0) this.note.classList.remove('on');
    if (this.hintTimer > 0 && (this.hintTimer -= dt) <= 0) this.hint.classList.remove('on');
    const race = world.race;
    const e = race.entryByCar[car.id];
    const L = this.last;
    if (e) {
      const n = race.entries.length;
      if (e.position !== L.pos || n !== L.of) {
        this.posP.textContent = `P${e.position}`;
        this.posOf.textContent = `/${n}`;
        L.pos = e.position;
        L.of = n;
      }
      const lap = Math.min(race.totalLaps, Math.max(1, e.lapsCompleted + 1));
      if (lap !== L.lap || race.totalLaps !== L.laps) {
        this.lapN.textContent = `${lap}/${race.totalLaps}`;
        L.lap = lap;
        L.laps = race.totalLaps;
      }
      if (this.frame % 3 === 0) this.timeNow.textContent = fmt(race.phase === 'racing' || race.phase === 'green' || race.phase === 'finished' ? e.currentLapTime : 0);
      if (e.bestLap !== L.best) {
        this.timeBest.innerHTML = `最快 <span class="num">${fmt(e.bestLap)}</span>`;
        L.best = e.bestLap;
      }
      if (e.lastLap !== L.lastLap) {
        this.timeLast.innerHTML = e.lastLap > 0 ? `上圈 <span class="num">${fmt(e.lastLap)}</span>` : '';
        L.lastLap = e.lastLap;
      }
    }
    // Slipstream.
    const tow = car.aero.slipstream;
    this.tow.classList.toggle('on', tow > 0.03);
    if (tow > 0.03) {
      this.towBar.style.width = `${Math.min(100, (tow / 0.34) * 100).toFixed(0)}%`;
      (this.tow.lastElementChild as HTMLElement).textContent = `-${Math.round(tow * 100)}%`;
    }
    // Drift.
    const showDrift = driftLive > 0;
    this.drift.classList.toggle('on', showDrift);
    if (showDrift) {
      this.driftNum.textContent = `+${Math.round(driftLive)}`;
      this.driftLbl.textContent = `漂移 · 总分 ${Math.round(driftScore)}`;
    }
    this.drawGauge(car);
    if (this.frame % 2 === 0) this.drawMap(world, car);
  }

  private drawGauge(car: CarState): void {
    const g = this.gauge.getContext('2d');
    if (!g) return;
    const d = this.dpr;
    const W = this.gaugeW;
    const H = this.gaugeH;
    g.setTransform(d, 0, 0, d, 0, 0);
    g.clearRect(0, 0, W, H);
    const eng = car.engine;
    const spec = specOf(car.specId);
    const ink = '#1a1420';
    const paper = '#f4ecd8';
    const cx = W * 0.5;
    const cy = H * 0.98;
    const r = H * 0.9;
    const a0 = Math.PI * 1.08;
    const a1 = Math.PI * 1.92;
    const maxK = Math.ceil((eng.maxRpm + 400) / 1000);
    const ang = (rpm: number): number => a0 + (a1 - a0) * Math.min(1, rpm / (maxK * 1000));
    // Dial.
    g.beginPath();
    g.arc(cx, cy, r, Math.PI, Math.PI * 2);
    g.closePath();
    g.fillStyle = paper;
    g.fill();
    g.lineWidth = 3.5;
    g.strokeStyle = ink;
    g.stroke();
    // Red zone.
    g.beginPath();
    g.arc(cx, cy, r * 0.9, ang(eng.maxRpm - 500), a1);
    g.lineWidth = r * 0.11;
    g.strokeStyle = '#ff5a36';
    g.stroke();
    // Ticks and numbers.
    g.fillStyle = ink;
    g.strokeStyle = ink;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `italic 900 ${Math.round(r * 0.13)}px "DIN Condensed","Bahnschrift","Arial Narrow",Impact,sans-serif`;
    for (let k = 0; k <= maxK; k++) {
      const a = ang(k * 1000);
      const c = Math.cos(a);
      const s = Math.sin(a);
      g.lineWidth = 2.5;
      g.beginPath();
      g.moveTo(cx + c * r * 0.84, cy + s * r * 0.84);
      g.lineTo(cx + c * r * 0.96, cy + s * r * 0.96);
      g.stroke();
      g.fillText(String(k), cx + c * r * 0.72, cy + s * r * 0.72);
      if (k < maxK) {
        const am = ang(k * 1000 + 500);
        g.lineWidth = 1.4;
        g.beginPath();
        g.moveTo(cx + Math.cos(am) * r * 0.9, cy + Math.sin(am) * r * 0.9);
        g.lineTo(cx + Math.cos(am) * r * 0.96, cy + Math.sin(am) * r * 0.96);
        g.stroke();
      }
    }
    // Boost gauge for turbo engines: a short bar under the numbers on the left.
    if (spec.engine.turbo) {
      const bx = cx - r * 0.5;
      const by = cy - r * 0.2;
      const bw = r * 0.34;
      g.lineWidth = 2;
      g.strokeRect(bx, by, bw, r * 0.07);
      g.fillStyle = '#2aa7a0';
      g.fillRect(bx + 1, by + 1, (bw - 2) * Math.min(1, Math.max(0, eng.boost)), r * 0.07 - 2);
      g.fillStyle = ink;
      g.font = `900 ${Math.round(r * 0.085)}px "PingFang SC","Microsoft YaHei",sans-serif`;
      g.textAlign = 'left';
      g.fillText('增压', bx, by - r * 0.06);
    }
    // Needle.
    const an = ang(eng.rpm);
    g.strokeStyle = '#d8442a';
    g.lineWidth = 4.5;
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(cx + Math.cos(an) * r * 0.22, cy + Math.sin(an) * r * 0.22);
    g.lineTo(cx + Math.cos(an) * r * 0.93, cy + Math.sin(an) * r * 0.93);
    g.stroke();
    g.lineCap = 'butt';
    // Gear (its own tile, like a shift indicator) and speed.
    const bh = r * 0.42;
    const gw = bh * 0.86;
    const sw = r * 0.82;
    const gap = r * 0.035;
    const gx = cx - (gw + gap + sw) / 2;
    const by = cy - bh - 2;
    const pending = eng.targetGear < eng.gear && eng.targetGear > 0;
    const braking = eng.brake > 0.05 || eng.autoBrake;
    g.fillStyle = eng.limiter ? '#ff5a36' : pending ? '#ffc65a' : paper;
    g.fillRect(gx, by, gw, bh);
    g.lineWidth = 3;
    g.strokeStyle = ink;
    g.strokeRect(gx, by, gw, bh);
    g.textAlign = 'center';
    g.fillStyle = ink;
    g.font = `italic 900 ${Math.round(bh * 0.9)}px "DIN Condensed","Bahnschrift","Arial Narrow",Impact,sans-serif`;
    g.fillText(eng.gear > 0 ? String(eng.gear) : 'N', gx + gw * 0.5, by + bh * 0.56);
    if (pending) {
      g.font = `italic 900 ${Math.round(bh * 0.3)}px "DIN Condensed","Bahnschrift","Arial Narrow",Impact,sans-serif`;
      g.fillText(`▼${eng.targetGear}`, gx + gw * 0.5, by - bh * 0.16);
    }
    const sx = gx + gw + gap;
    g.fillStyle = ink;
    g.fillRect(sx, by, sw, bh);
    g.fillStyle = paper;
    g.font = `italic 900 ${Math.round(bh * 0.78)}px "DIN Condensed","Bahnschrift","Arial Narrow",Impact,sans-serif`;
    g.textAlign = 'right';
    const kmh = String(Math.round(car.speedAbs * 3.6 * LOOK.timeScale));
    if (kmh.length > 2) g.font = `italic 900 ${Math.round(bh * 0.66)}px "DIN Condensed","Bahnschrift","Arial Narrow",Impact,sans-serif`;
    g.fillText(kmh, sx + sw * 0.7, by + bh * 0.54);
    g.font = `900 ${Math.round(bh * 0.19)}px sans-serif`;
    g.textAlign = 'left';
    g.fillText('km/h', sx + sw * 0.69, by + bh * 0.74);
    // Lamps: brake (red) and handbrake (amber).
    const lamp = (x: number, on: boolean, colour: string, label: string): void => {
      g.beginPath();
      g.arc(x, cy - r * 0.6, r * 0.055, 0, Math.PI * 2);
      g.fillStyle = on ? colour : '#cfc6b2';
      g.fill();
      g.lineWidth = 2;
      g.strokeStyle = ink;
      g.stroke();
      g.fillStyle = ink;
      g.font = `900 ${Math.round(r * 0.075)}px "PingFang SC","Microsoft YaHei",sans-serif`;
      g.textAlign = 'center';
      g.fillText(label, x, cy - r * 0.47);
    };
    lamp(cx + r * 0.3, braking, '#ff3b30', '刹车');
    lamp(cx + r * 0.52, eng.handbrake, '#ffb020', '手刹');
  }

  private drawMap(world: World, player: CarState): void {
    const g = this.map.getContext('2d');
    if (!g || this.mapPts.length < 4) return;
    const size = this.map.width;
    if (!this.mapBase) {
      let x0 = 1e9;
      let x1 = -1e9;
      let z0 = 1e9;
      let z1 = -1e9;
      for (const p of this.mapPts) {
        x0 = Math.min(x0, p.x);
        x1 = Math.max(x1, p.x);
        z0 = Math.min(z0, p.z);
        z1 = Math.max(z1, p.z);
      }
      const pad = size * 0.12;
      const scale = (size - 2 * pad) / Math.max(x1 - x0, z1 - z0);
      this.mapBox = { x0, z0, scale, ox: (size - (x1 - x0) * scale) / 2, oz: (size - (z1 - z0) * scale) / 2 };
      const base = document.createElement('canvas');
      base.width = size;
      base.height = size;
      const b = base.getContext('2d') as CanvasRenderingContext2D;
      const path = (): void => {
        b.beginPath();
        this.mapPts.forEach((p, i) => {
          const [x, y] = this.mapXY(p.x, p.z);
          if (i === 0) b.moveTo(x, y);
          else b.lineTo(x, y);
        });
        b.closePath();
      };
      b.lineJoin = 'round';
      path();
      b.lineWidth = size * 0.085;
      b.strokeStyle = '#1a1420';
      b.stroke();
      path();
      b.lineWidth = size * 0.045;
      b.strokeStyle = '#f4ecd8';
      b.stroke();
      const [sx, sy] = this.mapXY(this.mapPts[0].x, this.mapPts[0].z);
      b.fillStyle = '#ff5a36';
      b.fillRect(sx - size * 0.03, sy - size * 0.03, size * 0.06, size * 0.06);
      this.mapBase = base;
    }
    g.clearRect(0, 0, size, size);
    g.drawImage(this.mapBase, 0, 0);
    for (const c of world.cars) {
      if (c.id === player.id) continue;
      const [x, y] = this.mapXY(c.position.x, c.position.z);
      g.beginPath();
      g.arc(x, y, size * 0.032, 0, Math.PI * 2);
      g.fillStyle = world.teamById[c.teamId]?.primaryColor ?? '#888';
      g.fill();
      g.lineWidth = size * 0.012;
      g.strokeStyle = '#1a1420';
      g.stroke();
    }
    const [px, py] = this.mapXY(player.position.x, player.position.z);
    g.beginPath();
    g.arc(px, py, size * 0.05, 0, Math.PI * 2);
    g.fillStyle = '#ffc65a';
    g.fill();
    g.lineWidth = size * 0.02;
    g.strokeStyle = '#1a1420';
    g.stroke();
  }

  private mapXY(x: number, z: number): [number, number] {
    const m = this.mapBox;
    return [m.ox + (x - m.x0) * m.scale, m.oz + (z - m.z0) * m.scale];
  }
}
