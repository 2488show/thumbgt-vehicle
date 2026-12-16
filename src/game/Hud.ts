/**
 * Race HUD, drawn like a comic page: paper panels with ink borders, slanted numbers, a rev counter in the middle.
 * DOM for text, two small canvases for the gauge cluster and the course map.
 */
import { BOOST_VISIBLE } from '../core/constants';
import { LOOK, SCHEME_TIP, saveSettings, touchScheme, type Settings, type TouchScheme } from './settings';
import { specOf } from '../core/cars';
import { CONTROL_PRESETS } from '../core/controls';
import { ARC, PILOT } from '../physics/CarSim';
import { askShare } from '../physics/Feel';
import type { CarState, World } from '../core/types';
import type { TrackSpline } from '../core/track/TrackSpline';
import { upcoming, type Pacenote } from '../race/Pacenotes';
import { MEDAL_NAME, type StageTargets } from '../race/targets';
import type { ControlsView } from './Controls';
import { HAPTIC, buzz, type Buzz } from './haptic';
import { events } from '../core/events';

const clamp = (x: number, a: number, b: number): number => Math.min(b, Math.max(a, x));

/** The thumb → angle curve lives in the feel model (physics/Feel.ts, askShare); the guide and the recorder use that one. */
export { askShare };

/** Inverse of askShare: the thumb share that asks for `share` of the full angle (1 if out of reach). */
const thumbFor = (share: number, full: number): number => {
  if (askShare(1, full) <= share) return 1;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const m = (lo + hi) / 2;
    if (askShare(m, full) < share) lo = m;
    else hi = m;
  }
  return (lo + hi) / 2;
};

/** The car's full slide angle (rad), the way the feel model works it out. */
const fullAngle = (car: CarState): number => Math.max(ARC.steerAngle + 0.05, (CONTROL_PRESETS.thumb.driftMax ?? 0.7) * (specOf(car.specId).slide ?? 1));

/** [界声] engine.driftCharge (0..1 of a full charge) in cells: one full slide fills one cell. */
const CELL_PER_CHARGE = 1;
/** [界声] First race with the stored charge: how it works. */
const BOOST_TIP = '漂移攒能量（最多 3 格）· 开进加速带自动放';

export const HUD_CSS = /* css */ `
.hud{position:absolute;inset:0;pointer-events:none;color:var(--ink);font-family:var(--zh);user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;overflow:hidden}
.hud .panel{position:absolute;background:var(--paper);border:3px solid var(--ink);box-shadow:4px 4px 0 var(--ink);transform:skewX(-8deg);padding:4px 12px 4px 10px}
.hud .panel>*{transform:skewX(8deg)}
.hud .num{font-family:var(--num);font-style:italic;font-weight:900;letter-spacing:-.02em;line-height:1}
.hud .pos{top:calc(10px + env(safe-area-inset-top));left:calc(14px + env(safe-area-inset-left));display:flex;align-items:baseline;gap:6px;background:var(--sun)}
.hud .pos .p{font-size:40px}
.hud .pos .of{font-size:18px;opacity:.75}
.hud .lap{position:absolute;top:calc(68px + env(safe-area-inset-top));left:calc(16px + env(safe-area-inset-left));font-size:12px;font-weight:900;display:flex;gap:6px;align-items:baseline;background:var(--ink);color:var(--paper);padding:3px 10px 3px 8px;transform:skewX(-8deg)}
.hud .lap .num{font-size:19px}
.hud.solo .pos{display:none}
.hud.solo .lap{top:calc(12px + env(safe-area-inset-top))}
.hud .time{top:calc(10px + env(safe-area-inset-top));right:calc(64px + env(safe-area-inset-right));text-align:right;min-width:118px}
.hud .time .now{font-size:26px}
.hud .time .sub{font-size:11.5px;font-weight:800;display:flex;justify-content:space-between;gap:8px;opacity:.9;white-space:nowrap}
.hud .time .sub .num{font-size:14px}
.hud .time .dl{display:none}
.hud .time .dl.on{display:flex}
.hud .time .dl .up{color:#c0301a}
.hud .time .dl .dn{color:#16806f}
.hud .pause{position:absolute;top:calc(10px + env(safe-area-inset-top));right:calc(12px + env(safe-area-inset-right));width:42px;height:42px;pointer-events:auto;background:var(--paper);border:3px solid var(--ink);box-shadow:3px 3px 0 var(--ink);border-radius:50%;font:900 15px var(--num);color:var(--ink);padding:0;cursor:pointer}
.hud .pause:active{transform:translate(2px,2px);box-shadow:1px 1px 0 var(--ink)}
.hud .camBtn{position:absolute;top:calc(58px + env(safe-area-inset-top));right:calc(12px + env(safe-area-inset-right));width:42px;height:26px;pointer-events:auto;background:var(--paper);border:2.5px solid var(--ink);box-shadow:2px 2px 0 var(--ink);border-radius:6px;font:900 11px var(--zh);color:var(--ink);padding:0;cursor:pointer}
.hud .camBtn:active{transform:translate(1px,1px);box-shadow:1px 1px 0 var(--ink)}
.hud .reset{position:absolute;left:calc(14px + env(safe-area-inset-left));top:calc(104px + env(safe-area-inset-top));width:56px;height:56px;pointer-events:auto;touch-action:none;-webkit-touch-callout:none;background:conic-gradient(var(--hot) calc(var(--p,0)*1turn),var(--sun) 0);border:3px solid var(--ink);box-shadow:3px 3px 0 var(--ink);border-radius:50%;font:900 11px/1.15 var(--zh);color:var(--ink);padding:0;cursor:pointer}
.hud .reset span{display:block;font-size:9px;opacity:.75}
.hud.solo .reset{top:calc(52px + env(safe-area-inset-top))}
.hud.port .time{right:calc(66px + env(safe-area-inset-right));min-width:112px}
.hud.port .time .now{font-size:22px}
.hud canvas.gauge{position:absolute;left:50%;bottom:calc(8px + env(safe-area-inset-bottom));transform:translateX(-50%);transform-origin:50% 100%}
.hud canvas.gauge.pop{animation:gpop .22s ease-out}
.hud canvas.gauge.shake{animation:gshake .26s linear}
@keyframes gpop{0%{transform:translateX(-50%) scale(1.12) translateY(4px)}100%{transform:translateX(-50%) scale(1)}}
@keyframes gshake{0%{transform:translateX(-50%) translateY(6px) rotate(-1.5deg)}25%{transform:translateX(calc(-50% + 5px)) rotate(1.4deg)}50%{transform:translateX(calc(-50% - 4px)) rotate(-1deg)}75%{transform:translateX(calc(-50% + 2px))}100%{transform:translateX(-50%)}}
.hud canvas.map{position:absolute}
.hud.land canvas.map{left:calc(12px + env(safe-area-inset-left));bottom:calc(10px + env(safe-area-inset-bottom));width:132px;height:132px}
.hud.port canvas.map{right:calc(10px + env(safe-area-inset-right));top:calc(84px + env(safe-area-inset-top));width:100px;height:100px}
.hud canvas.chassis{position:absolute;left:calc(6px + env(safe-area-inset-left));bottom:calc(10px + env(safe-area-inset-bottom));width:64px;height:96px;opacity:.92}
.hud.land canvas.chassis{left:calc(152px + env(safe-area-inset-left))}
.hud canvas.chassis.off{display:none}
.hud .pace{position:absolute;left:50%;top:calc(98px + env(safe-area-inset-top));transform:translateX(-50%);display:flex;align-items:center;gap:6px;opacity:0;transition:opacity .15s;white-space:nowrap}
.hud .pace.on{opacity:1}
.hud .pace .n{background:var(--paper);border:2.5px solid var(--ink);border-radius:14px;padding:2px 11px 2px 9px;font-weight:900;font-size:16px;box-shadow:2px 2px 0 var(--ink);display:flex;align-items:center;gap:5px}
.hud .pace .n i{font-style:normal;font-size:15px}
.hud .pace .n.warn{background:var(--sun)}
.hud .pace .n.ice{background:#cfefff}
.hud .pace .n.dim{opacity:.7;font-size:13.5px}
.hud .pace .j{font-size:11px;font-weight:900;opacity:.8}
.hud .split{position:absolute;left:50%;top:30%;transform:translateX(-50%) skewX(-8deg);background:var(--ink);color:var(--paper);padding:4px 14px;font-weight:900;font-size:14px;display:flex;gap:10px;align-items:baseline;opacity:0;transition:opacity .25s;white-space:nowrap}
.hud .split.on{opacity:1}
.hud .split .num{font-size:20px}
.hud .split .dn{color:#5fe0b8}
.hud .split .up{color:#ff8a70}
.hud .time .tg .gold{color:#a77800}
.hud .time .tg .silver{color:#6d7380}
.hud .time .tg .bronze{color:#9a5a22}
.hud.cock canvas.gauge,.hud.cock .arc{display:none}
.hud .arc{position:absolute;left:50%;bottom:calc(150px + env(safe-area-inset-bottom));width:230px;height:74px;transform:translateX(-50%);opacity:0;pointer-events:none}
.hud .drift{left:50%;top:calc(136px + env(safe-area-inset-top));transform:translateX(-50%) skewX(-8deg) rotate(-2deg);background:var(--hot);color:#fff;border-color:var(--ink);opacity:0;transition:opacity .2s;text-align:center;white-space:nowrap}
.hud .drift.on{opacity:1}
.hud .drift.bank{background:var(--teal)}
.hud .drift.lost{background:#6b6177}
.hud .drift.lost .num{text-decoration:line-through}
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
.hud .hint{position:absolute;left:50%;top:calc(22% + 42px + env(safe-area-inset-top));transform:translateX(-50%);background:rgba(26,20,32,.8);color:var(--paper);font-size:13px;font-weight:700;line-height:1.45;padding:6px 14px;border-radius:4px;opacity:0;transition:opacity .4s;width:max-content;max-width:min(300px,80vw);text-align:center}
.hud .hint.on{opacity:1}
.hud canvas.thumb{position:absolute;left:0;top:0;opacity:0;transition:opacity .15s;will-change:transform}
.hud canvas.thumb.on{opacity:.62}
.hud .edge{position:absolute;inset:0;opacity:0;box-shadow:inset 0 0 0 var(--w,10px) var(--c,#fff)}
.hud .edge.go{animation:eflash var(--t,.2s) ease-out}
@keyframes eflash{0%{opacity:var(--o,.85)}100%{opacity:0}}
.hud.land .pace{top:calc(12px + env(safe-area-inset-top))}
.hud.land .drift{top:calc(60px + env(safe-area-inset-top))}
@media (max-height:430px){.hud .lap{top:calc(58px + env(safe-area-inset-top))}.hud .pos .p{font-size:32px}.hud .big{font-size:90px}.hud .reset{width:50px;height:50px}}
/* [界] 点按操作：左下、右下是 ◀ ▶ 按钮（Controls.ts），把地图和底盘小仪表让开 */
.hud.tap.port canvas.chassis{bottom:calc(122px + env(safe-area-inset-bottom));left:calc(8px + env(safe-area-inset-left))}
.hud.tap.land canvas.map{bottom:auto;top:calc(118px + env(safe-area-inset-top));width:118px;height:118px}
.hud.tap.land canvas.chassis{left:calc(142px + env(safe-area-inset-left))}
/* [界] 自动刹车 / 自动倒车：速度表上方一条小字，玩家看得懂“这是车手在减速” */
.hud .auto{position:absolute;left:50%;bottom:calc(var(--gh,110px) + 16px + env(safe-area-inset-bottom));transform:translateX(-50%) skewX(-8deg);display:flex;align-items:center;gap:5px;background:var(--paper);color:var(--ink);border:2.5px solid var(--ink);box-shadow:2px 2px 0 var(--ink);font-weight:900;font-size:12.5px;padding:2px 10px 2px 8px;white-space:nowrap;opacity:0;transition:opacity .12s}
.hud .auto>*{transform:skewX(8deg)}
.hud .auto i{font-style:normal;display:inline-block;width:15px;height:15px;line-height:15px;text-align:center;border-radius:50%;background:#ff3b30;color:#fff;font-size:10px}
.hud .auto.on{opacity:1}
.hud .auto.back{background:var(--sun)}
.hud .auto.back i{background:var(--ink);color:var(--sun);animation:aspin 1s linear infinite}
@keyframes aspin{to{transform:rotate(-360deg)}}
.hud.cock .auto{bottom:calc(34% + env(safe-area-inset-bottom))}
/* [界] 第一次用点按：两个按钮上方各一个小气泡 */
.hud .padtip{position:absolute;bottom:calc(116px + env(safe-area-inset-bottom));background:var(--ink);color:var(--paper);font-weight:900;font-size:12px;padding:3px 9px;border-radius:12px;white-space:nowrap;opacity:0;transition:opacity .3s;pointer-events:none}
.hud .padtip::after{content:'';position:absolute;top:100%;border:6px solid transparent;border-top-color:var(--ink)}
.hud .padtip.l{left:calc(14px + env(safe-area-inset-left))}.hud .padtip.l::after{left:30px}
.hud .padtip.r{right:calc(14px + env(safe-area-inset-right))}.hud .padtip.r::after{right:30px}
.hud.land .padtip{bottom:calc(128px + env(safe-area-inset-bottom))}.hud.land .padtip.l{left:calc(30px + env(safe-area-inset-left))}.hud.land .padtip.r{right:calc(30px + env(safe-area-inset-right))}
.hud .padtip.on{opacity:1;animation:pbob 1s ease-in-out infinite alternate}
@keyframes pbob{to{transform:translateY(-4px)}}
/* [界声] 攒能槽：三格，漂移时往下一格里“灌”（青色斜纹流动），存满发光；竖屏在速度表上方，横屏在速度表右边，车内视角在底部中间 */
.hud .bst{position:absolute;left:50%;bottom:calc(var(--gh,110px) + 2px + env(safe-area-inset-bottom));transform:translateX(-50%);display:flex;align-items:center;gap:5px;opacity:0;transition:opacity .25s}
.hud .bst.on{opacity:1}
.hud .bst .k{position:absolute;right:100%;top:50%;margin-right:9px;font:900 11.5px/1 var(--zh);background:var(--ink);color:var(--paper);padding:3px 7px 3px 6px;transform:translateY(-50%) skewX(-14deg);white-space:nowrap;box-shadow:2px 2px 0 rgba(26,20,32,.35);transition:opacity .2s}
.hud .bst.ahead .k{opacity:0}
.hud .bst .k>span{display:inline-block;transform:skewX(14deg)}
.hud .bst .c{position:relative;width:40px;height:15px;background:rgba(244,236,216,.9);border:2.5px solid var(--ink);box-shadow:2px 2px 0 var(--ink);transform:skewX(-20deg);overflow:hidden}
.hud .bst .c i{position:absolute;top:0;bottom:0;left:0;width:0}
.hud .bst .c .f{background:linear-gradient(180deg,#fff1b8 0,var(--sun) 40%,#ff9a2e 100%)}
.hud .bst .c .p{background:repeating-linear-gradient(-60deg,#2bd3b3 0 4px,#8ff5e2 4px 8px);background-size:18px 100%;animation:bpour .45s linear infinite;box-shadow:inset -2px 0 0 #fff}
@keyframes bpour{to{background-position:18px 0}}
.hud .bst .c.pop{animation:bcell .35s ease-out}
@keyframes bcell{0%{transform:skewX(-20deg) scale(1.35);background:#fff}100%{transform:skewX(-20deg) scale(1)}}
.hud .bst.full .c{border-color:#1a1420;animation:bglow .8s ease-in-out infinite alternate}
@keyframes bglow{0%{box-shadow:2px 2px 0 var(--ink),0 0 4px 1px rgba(255,198,90,.6)}100%{box-shadow:2px 2px 0 var(--ink),0 0 12px 5px rgba(255,170,60,.95)}}
.hud .bst.full .k{background:var(--hot);color:#fff}
.hud .bst.fire .c{animation:bfire .5s ease-out}
@keyframes bfire{0%{background:#fff;transform:skewX(-20deg) translateY(-3px) scale(1.2)}100%{transform:skewX(-20deg)}}
.hud .bst.teach{animation:bteach .7s ease-in-out infinite alternate}
@keyframes bteach{to{filter:drop-shadow(0 0 6px #fff)}}
.hud .bst .ah{position:absolute;right:100%;margin-right:9px;top:50%;transform:translateY(-50%) skewX(-10deg);background:var(--teal);color:#fff;border:2px solid var(--ink);box-shadow:2px 2px 0 var(--ink);font:900 11px/1 var(--zh);padding:3px 7px;white-space:nowrap;opacity:0;transition:opacity .2s}
.hud .bst .ah.on{opacity:1}
.hud .bst .ah.near{animation:bnear .3s steps(2) infinite}
@keyframes bnear{50%{background:var(--sun);color:var(--ink)}}
.hud.port .auto{bottom:calc(var(--gh,110px) + 30px + env(safe-area-inset-bottom))}
.hud.land .bst{left:calc(50% + var(--gw,240px) / 2 + 16px);bottom:calc(16px + env(safe-area-inset-bottom));transform:none}
.hud.land .bst .k{right:auto;left:-4px;top:auto;bottom:100%;margin:0 0 7px;transform:skewX(-14deg)}
.hud.land .bst .ah{right:auto;left:48px;top:auto;bottom:100%;margin:0 0 7px;transform:skewX(-10deg)}
.hud.land .bst.ahead .k{opacity:1}
.hud.cock .bst,.hud.cock.land .bst{left:50%;bottom:calc(16px + env(safe-area-inset-bottom));transform:translateX(-50%)}
.hud.cock.tap.port .bst{bottom:calc(122px + env(safe-area-inset-bottom))}
.hud.cock .bst .k,.hud.cock.land .bst .k{left:auto;right:100%;top:50%;bottom:auto;margin:0 9px 0 0;transform:translateY(-50%) skewX(-14deg)}
.hud.cock .bst .ah,.hud.cock.land .bst .ah{left:50%;right:auto;top:auto;bottom:100%;margin:0 0 8px;transform:translateX(-50%) skewX(-10deg)}
.hud.cock .bst.ahead .k{opacity:1}
/* [界声] 放能大字（集中线背景）和落地弹字 */
.hud .bz{position:absolute;left:50%;top:31%;transform:translate(-50%,-50%);pointer-events:none;opacity:0;white-space:nowrap;text-align:center;z-index:1}
.hud .bz::before{content:'';position:absolute;left:50%;top:50%;width:440px;height:300px;margin:-150px 0 0 -220px;background:repeating-conic-gradient(from 3deg,rgba(255,255,255,0) 0 6deg,rgba(255,244,214,.75) 6deg 8deg);-webkit-mask:radial-gradient(closest-side,transparent 30%,#000 52%,transparent 100%);mask:radial-gradient(closest-side,transparent 30%,#000 52%,transparent 100%);z-index:-1}
.hud .bz b{display:block;font:900 48px/1.05 var(--zh);color:var(--sun);-webkit-text-stroke:4px var(--ink);paint-order:stroke fill;text-shadow:5px 5px 0 var(--ink);transform:skewX(-10deg)}
.hud .bz small{display:inline-block;margin-top:6px;font:900 13px/1 var(--zh);background:var(--ink);color:var(--sun);padding:3px 10px;transform:skewX(-10deg)}
.hud .bz.l2 b{color:#ff8a3d;font-size:46px}
.hud .bz.l3 b{color:#fff;font-size:44px;text-shadow:5px 5px 0 var(--hot),9px 9px 0 var(--ink)}
.hud .bz.l3 small{background:var(--hot);color:#fff}
.hud .bz.go{animation:bzPop 1.15s cubic-bezier(.2,1.5,.4,1) both}
.hud .bz.l3.go{animation:bzPop 1.4s cubic-bezier(.2,1.5,.4,1) both,bzShake .09s linear 3 .12s}
@keyframes bzPop{0%{opacity:0;transform:translate(-50%,-50%) scale(2.4) rotate(-6deg)}14%{opacity:1;transform:translate(-50%,-50%) scale(1) rotate(-3deg)}78%{opacity:1;transform:translate(-50%,-50%) scale(1.04) rotate(-3deg)}100%{opacity:0;transform:translate(-50%,-62%) scale(1.1) rotate(-3deg)}}
@keyframes bzShake{50%{margin-left:4px}}
.hud .ld{position:absolute;left:50%;top:44%;transform:translate(-50%,-50%);pointer-events:none;opacity:0;white-space:nowrap;text-align:center}
.hud .ld b{display:block;font:900 34px/1.05 var(--zh);color:var(--paper);-webkit-text-stroke:3px var(--ink);paint-order:stroke fill;text-shadow:4px 4px 0 var(--ink);transform:skewX(-10deg)}
.hud .ld small{display:inline-block;margin-top:4px;font:900 12.5px/1 var(--zh);background:var(--ink);color:var(--paper);padding:3px 9px;transform:skewX(-10deg)}
.hud .ld small .num{font-size:15px}
.hud .ld.perfect b{color:#2bd3b3;font-size:40px}
.hud .ld.perfect small{background:#2bd3b3;color:var(--ink);border:2px solid var(--ink)}
.hud .ld.rough b{color:#ff7a5c}
.hud .ld.go{animation:ldPop 1.05s cubic-bezier(.2,1.6,.4,1) both}
.hud .ld.rough.go{animation:ldDrop .95s cubic-bezier(.3,1.4,.5,1) both}
@keyframes ldPop{0%{opacity:0;transform:translate(-50%,-50%) scale(.4)}16%{opacity:1;transform:translate(-50%,-50%) scale(1.08)}28%{transform:translate(-50%,-50%) scale(1)}80%{opacity:1}100%{opacity:0;transform:translate(-50%,-58%)}}
@keyframes ldDrop{0%{opacity:0;transform:translate(-50%,-120%)}18%{opacity:1;transform:translate(-50%,-40%) scaleY(.82)}30%{transform:translate(-50%,-50%) scaleY(1)}80%{opacity:1}100%{opacity:0}}
.hud.land .bz{top:28%}.hud.land .ld{top:42%}.hud.land .bz b{font-size:44px}
.hud .rush{position:absolute;inset:0;opacity:0;pointer-events:none;background:radial-gradient(ellipse at 50% 60%,transparent 48%,rgba(255,198,90,.28) 78%,rgba(255,150,50,.55) 100%),repeating-conic-gradient(from 0deg at 50% 60%,rgba(255,255,255,0) 0 5deg,rgba(255,248,225,.5) 5deg 6deg);-webkit-mask:radial-gradient(ellipse at 50% 60%,transparent 52%,#000 90%);mask:radial-gradient(ellipse at 50% 60%,transparent 52%,#000 90%)}
.hud .rush.go{animation:rush var(--t,.8s) ease-out both}
@keyframes rush{0%{opacity:0;transform:scale(1.08)}12%{opacity:1}100%{opacity:0;transform:scale(1)}}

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
  private arcKey = '';
  readonly root: HTMLDivElement;
  onPause: (() => void) | null = null;
  onReset: (() => void) | null = null;
  onCamera: (() => void) | null = null;

  private readonly posP: HTMLElement;
  private readonly posOf: HTMLElement;
  private readonly lapN: HTMLElement;
  private readonly timeNow: HTMLElement;
  private readonly timeBest: HTMLElement;
  private readonly timeLast: HTMLElement;
  private readonly gauge: HTMLCanvasElement;
  private readonly map: HTMLCanvasElement;
  private readonly chassis: HTMLCanvasElement;
  private readonly thumb: HTMLCanvasElement;
  private readonly edge: HTMLElement;
  private readonly pace: HTMLElement;
  private readonly splitEl: HTMLElement;
  private splitTimer = 0;
  private paceKey = '';
  private readonly paceNow: Pacenote[] = [];
  private notes: Pacenote[] = [];
  private track: TrackSpline | null = null;
  private targets: StageTargets | null = null;
  private cockpit = false;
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
  private last = { pos: -1, of: -1, lap: -1, laps: -1, pb: -2, lastLap: -1 };
  private lastDelta = '';
  // Endless road: distance driven this run and the longest before it (km).
  private endless = false;
  private bestKm = 0;
  private endlessKm = 0;
  private shownEndless = '';
  private lastKm = '';
  private frame = 0;
  /** Gauge face drawn once per car and size; only the needle, lamps and numbers are drawn each frame. */
  private dial: HTMLCanvasElement | null = null;
  private dialKey = '';
  private gaugeKey = '';
  // Personal best of this car on this course, before and during this race (s; 0 = none yet).
  private pb = 0;
  // Drift readout: what is written now (so text is only touched on a change) and the "banked" display.
  private driftShown = '';
  private bankTimer = 0;
  private bankText = '';
  private bankLost = false;
  // Gear changes are read from the car, not from the sound.
  private lastGear = -1;
  // Settings that change what is drawn.
  private showChassis = true;
  private showThumb = true;
  // Chassis gauge: travel scale that grows at once and shrinks slowly, and the smoothed weight ball.
  private travelSpan = 0.05;
  private ball = { x: 0, y: 0 };
  private thumbKey = '';
  private full = 0.72;
  private steerAsk = 0;
  private resetHold = 0;
  private resetTimer = 0;
  // [界] Control scheme, automatic-driver status line, settings (for the first-run tips).
  private mode: TouchScheme | '' = '';
  private settings: Settings | null = null;
  private readonly autoEl: HTMLElement;
  private autoKey = '';
  private autoHold = 0;
  private readonly padTips: HTMLElement[];
  private padTipTimer = 0;
  // [界声] Stored drift charge (three cells), the boost strip ahead, the release and landing call-outs.
  private readonly bst: HTMLElement;
  private readonly bstKey: HTMLElement;
  private readonly cells: { c: HTMLElement; f: HTMLElement; p: HTMLElement }[] = [];
  private readonly ahead: HTMLElement;
  private readonly bz: HTMLElement;
  private readonly ld: HTMLElement;
  private readonly rush: HTMLElement;
  /** Shown level (cells): follows the store, drains visibly after a release. */
  private store = 0;
  private storeKey = '';
  private aheadKey = '';
  private bstOn = false;
  /** Seconds since the last release / landing call-out (the game's own push words are held back meanwhile). */
  private sinceCall = 9;
  /** The player's car id (events are for every car). */
  private me = -1;
  private teachBoost = 0;

  constructor(parent: HTMLElement) {
    this.root = el('div', 'hud', parent);
    const pos = el('div', 'panel pos', this.root);
    this.posP = el('span', 'num p', pos, 'P1');
    this.posOf = el('span', 'num of', pos, '/6');
    const lap = el('div', 'lap', this.root, '<span>圈</span>');
    this.lapN = el('span', 'num', lap, '1/3');
    const time = el('div', 'panel time', this.root);
    this.timeNow = el('div', 'num now', time, '0:00.00');
    this.timeBest = el('div', 'sub', time, '');
    this.timeLast = el('div', 'sub dl', time, '');
    const pause = el('button', 'pause', this.root, 'II');
    pause.setAttribute('aria-label', '暂停');
    pause.addEventListener('pointerdown', (e) => e.stopPropagation());
    pause.addEventListener('click', () => this.onPause?.());
    const camBtn = el('button', 'camBtn', this.root, '视角');
    camBtn.setAttribute('aria-label', '切换视角');
    camBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
    camBtn.addEventListener('click', () => this.onCamera?.());
    // Reset is a long press (0.6 s, the ring fills): a brush of the thumb in a race must not throw a lap away.
    const reset = el('button', 'reset', this.root, '复位<span>长按</span>');
    reset.setAttribute('aria-label', '长按把车拖回路上');
    const cancel = (): void => {
      clearTimeout(this.resetTimer);
      cancelAnimationFrame(this.resetHold);
      this.resetHold = 0;
      reset.style.setProperty('--p', '0');
    };
    reset.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      e.preventDefault();
      cancel();
      const t0 = performance.now();
      const tick = (): void => {
        reset.style.setProperty('--p', Math.min(1, (performance.now() - t0) / 600).toFixed(3));
        this.resetHold = requestAnimationFrame(tick);
      };
      tick();
      this.resetTimer = window.setTimeout(() => {
        cancel();
        buzz('boost');
        this.onReset?.();
      }, 600);
    });
    for (const type of ['pointerup', 'pointercancel', 'pointerleave']) reset.addEventListener(type, cancel);
    reset.addEventListener('contextmenu', (e) => e.preventDefault());
    this.gauge = el('canvas', 'gauge', this.root);
    this.map = el('canvas', 'map', this.root);
    this.chassis = el('canvas', 'chassis', this.root);
    this.pace = el('div', 'pace', this.root);
    this.splitEl = el('div', 'split', this.root);
    this.arc = document.createElement('canvas');
    this.arc.className = 'arc';
    this.root.appendChild(this.arc);
    this.thumb = el('canvas', 'thumb', this.root);
    this.drift = el('div', 'panel drift', this.root);
    this.driftLbl = el('div', 'lbl', this.drift, '漂移');
    this.driftNum = el('div', 'num', this.drift, '0');
    this.big = el('div', 'big', this.root);
    this.note = el('div', 'note', this.root);
    this.hint = el('div', 'hint', this.root);
    this.autoEl = el('div', 'auto', this.root);
    this.padTips = [el('div', 'padtip l', this.root, '按住 · 向左甩'), el('div', 'padtip r', this.root, '向右甩 · 按住')];
    this.bst = el('div', 'bst', this.root);
    this.bstKey = el('div', 'k', this.bst, '<span>能量</span>');
    for (let i = 0; i < 3; i++) {
      const c = el('div', 'c', this.bst);
      this.cells.push({ c, f: el('i', 'f', c), p: el('i', 'p', c) });
    }
    this.ahead = el('div', 'ah', this.bst);
    this.bz = el('div', 'bz', this.root);
    this.ld = el('div', 'ld', this.root);
    this.rush = el('div', 'rush', this.root);
    this.edge = el('div', 'edge', this.root);
    HAPTIC.onFlash = (kind, k) => this.flash(kind, k);
    // [界声] The Hud lives as long as the game: one subscription each, filtered to the player's car.
    this.offs.push(
      events.on('car:boost-zone', ({ carId, charge }) => {
        if (carId === this.me) this.boostZone(charge);
      }),
      events.on('car:landing', ({ carId, airtime, quality, boost }) => {
        if (carId === this.me) this.landing(airtime, quality, boost);
      }),
    );
    this.layout();
  }

  private offs: (() => void)[] = [];

  dispose(): void {
    for (const off of this.offs) off();
    this.offs = [];
    this.root.remove();
  }

  setVisible(v: boolean): void {
    this.root.style.display = v ? '' : 'none';
  }

  /** What the settings switch on or off here (and on the buzz). */
  prefs(s: Settings): void {
    this.settings = s;
    this.showChassis = s.chassis;
    this.showThumb = s.thumbGuide;
    this.chassis.classList.toggle('off', !s.chassis);
    HAPTIC.vibrate = s.vibrate;
    HAPTIC.flash = s.flash;
  }

  /**
   * A new stage: the personal best of this car on this course (0 = never run), the medal times, the pacenotes and
   * a clean slate.
   */
  begin(pb: number, solo: boolean, stage?: { targets: StageTargets | null; notes: Pacenote[]; track: TrackSpline; endless?: { bestKm: number } }): void {
    this.pb = pb > 0 ? pb : 0;
    this.endless = !!stage?.endless;
    this.bestKm = stage?.endless?.bestKm ?? 0;
    this.endlessKm = 0;
    this.shownEndless = '';
    this.targets = stage?.targets ?? null;
    this.notes = stage?.notes ?? [];
    this.track = stage?.track ?? null;
    this.paceKey = '';
    this.pace.classList.remove('on');
    this.splitEl.classList.remove('on');
    this.splitTimer = 0;
    this.last = { pos: -1, of: -1, lap: -1, laps: -1, pb: -2, lastLap: -1 };
    this.lastGear = -1;
    this.bankTimer = 0;
    this.driftShown = '';
    this.root.classList.toggle('solo', solo);
    this.timeLast.classList.remove('on');
    this.lastDelta = '';
    this.gaugeKey = '';
    this.arcKey = '';
    this.autoKey = '';
    this.autoHold = 0;
    this.autoEl.classList.remove('on');
    this.padTipTimer = 0;
    for (const t of this.padTips) t.classList.remove('on');
    this.me = -1;
    this.store = 0;
    this.storeKey = '';
    this.aheadKey = '';
    this.bstOn = false;
    this.sinceCall = 9;
    this.teachBoost = 0;
    this.bst.className = 'bst';
    this.ahead.className = 'ah';
    this.bz.className = 'bz';
    this.ld.className = 'ld';
    this.rush.className = 'rush';
    this.teach(touchScheme());
  }

  /** [界] The first run with a control scheme: one line on how it works (once per scheme, remembered). */
  private teach(mode: TouchScheme): void {
    const s = this.settings;
    if (!s || !Array.isArray(s.taught) || s.taught.includes(mode)) return;
    s.taught.push(mode);
    saveSettings(s);
    this.tip(SCHEME_TIP[mode], 8);
    if (mode === 'tap') this.padTipTimer = 8;
  }

  layout(): void {
    const w = this.root.clientWidth || window.innerWidth;
    const h = this.root.clientHeight || window.innerHeight;
    this.portrait = h > w;
    this.root.classList.toggle('port', this.portrait);
    this.root.classList.toggle('land', !this.portrait);
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    // (The tap pads sit in the bottom corners: the portrait gauge gives them room.)
    const tap = touchScheme() === 'tap';
    this.gaugeW = this.portrait ? Math.min(tap ? 220 : 240, Math.round(w * (tap ? 0.5 : 0.56))) : Math.min(300, Math.round(Math.min(w * 0.3, h * 0.62)));
    this.gaugeH = Math.round(this.gaugeW * 0.5);
    this.root.style.setProperty('--gh', `${this.gaugeH + 8}px`);
    this.root.style.setProperty('--gw', `${this.gaugeW}px`);
    this.gauge.width = Math.round(this.gaugeW * this.dpr);
    this.gauge.height = Math.round(this.gaugeH * this.dpr);
    this.gauge.style.width = `${this.gaugeW}px`;
    this.gauge.style.height = `${this.gaugeH}px`;
    const ms = this.portrait ? 100 : 132;
    this.map.width = Math.round(ms * this.dpr);
    this.map.height = Math.round(ms * this.dpr);
    this.chassis.width = Math.round(64 * this.dpr);
    this.chassis.height = Math.round(96 * this.dpr);
    this.mapBase = null;
    this.dial = null;
    this.gaugeKey = '';
    this.arcKey = '';
    this.thumbKey = '';
  }

  setCourse(points: { x: number; z: number }[]): void {
    this.mapPts = points;
    this.mapBase = null;
  }

  /**
   * The angle arc under the car: where the slide is, where the sweet zone is, and how full the push is.
   * `f` is the slide angle as a share of the car's full angle (signed, + = nose left of the direction of travel).
   *
   * Direction (B7): the dot sits on the side the thumb pulls. A left pull swings the nose left (and the tail right);
   * the old arc showed the tail, so the dot ran against the thumb and a beginner read it as "wrong way". Now the arc
   * reads as an echo of the thumb: pull left, the dot goes left, as far as the car has actually got. A small hollow
   * mark shows what the thumb is asking for, so "asked" and "got" sit on the same scale.
   */
  angle(f: number, lo: number, hi: number, charge: number, show: boolean): void {
    const c = this.arc;
    const want = show ? 1 : 0;
    const was = this.arcAlpha;
    this.arcAlpha += (want - this.arcAlpha) * 0.2;
    if (Math.abs(this.arcAlpha - want) < 0.01) this.arcAlpha = want;
    if (this.arcAlpha !== was) c.style.opacity = this.arcAlpha.toFixed(2);
    if (this.arcAlpha < 0.02) return;
    const ask = this.steerAsk;
    // Redraw only when something visible has moved (about a third of a degree).
    const key = `${Math.round(f * 160)}|${Math.round(ask * 80)}|${Math.round(charge * 40)}|${lo}|${hi}`;
    if (key === this.arcKey) return;
    this.arcKey = key;
    const dpr = this.dpr;
    // [界] Portrait: a bowl under the car. Landscape (P1-4): the car sits right on the rev counter, so the arc becomes
    // a dome hugging the top of the dial, concentric with it, instead of a band across the car.
    const dome = !this.portrait;
    const pad = 12;
    const R = dome ? Math.round(this.gaugeH * 0.9 + 13) : 168;
    const span = dome ? 0.8 : 0.62;
    const W = dome ? Math.round(2 * R * Math.sin(span) + 2 * pad) : 230;
    const H = dome ? Math.round(R * (1 - Math.cos(span)) + 2 * pad) : 74;
    if (c.width !== W * dpr || c.height !== H * dpr) {
      c.width = W * dpr;
      c.height = H * dpr;
      c.style.width = `${W}px`;
      c.style.height = `${H}px`;
      // (The dial's centre is ~1% of its height above the bottom of the gauge, which stands 8 px off the screen edge.)
      c.style.bottom = dome ? `calc(${Math.round(8 + this.gaugeH * 0.02 + R * Math.cos(span) - pad)}px + env(safe-area-inset-bottom))` : '';
    }
    const g = c.getContext('2d');
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const cx = W / 2;
    const cy = dome ? pad + R : -108;
    // x > 0 is screen left (bowl: clockwise from straight down; dome: anticlockwise from straight up).
    const at = (x: number): number => (dome ? -Math.PI / 2 - x * span : Math.PI / 2 + x * span);
    const arc = (a: number, b: number, col: string, w: number): void => {
      g.beginPath();
      g.arc(cx, cy, R, Math.min(at(a), at(b)), Math.max(at(a), at(b)));
      g.strokeStyle = col;
      g.lineWidth = w;
      g.lineCap = 'round';
      g.stroke();
    };
    arc(-1, 1, 'rgba(20,16,30,.55)', 9);
    arc(-1, 1, 'rgba(244,236,216,.9)', 4);
    const a = Math.abs(f);
    const inZone = a >= lo && a <= hi;
    const over = a > hi;
    const zone = inZone ? '#2bd3b3' : 'rgba(43,179,163,.55)';
    arc(lo, hi, zone, 7);
    arc(-lo, -hi, zone, 7);
    const sgn = f >= 0 ? 1 : -1;
    // Charge: fills the zone on the side being used.
    if (charge > 0.02 && a > 0.2) arc(sgn * lo, sgn * (lo + (hi - lo) * Math.min(1, charge)), '#ffc65a', 7);
    const dot = (x: number): [number, number] => [cx + Math.cos(at(x)) * R, cy + Math.sin(at(x)) * R];
    // What the thumb asks for: a hollow ring.
    if (Math.abs(ask) > 0.02) {
      const [qx, qy] = dot(clamp(ask, -1.08, 1.08));
      g.beginPath();
      g.arc(qx, qy, 6, 0, Math.PI * 2);
      g.lineWidth = 2.5;
      g.strokeStyle = 'rgba(244,236,216,.95)';
      g.stroke();
    }
    const [px, py] = dot(clamp(f, -1.08, 1.08));
    g.beginPath();
    g.arc(px, py, inZone ? 9 : 7, 0, Math.PI * 2);
    g.fillStyle = over ? '#ff5a36' : inZone ? '#2bd3b3' : '#f4ecd8';
    g.fill();
    g.lineWidth = 3;
    g.strokeStyle = '#14101e';
    g.stroke();
  }

  /** A gear went in: the gauge jumps (a downshift shakes it). */
  gearPop(down = false): void {
    const g = this.gauge;
    g.classList.remove('pop', 'shake');
    void g.offsetWidth;
    g.classList.add(down ? 'shake' : 'pop');
  }

  /** The visual stand-in for a buzz: a short flash at the screen edge; heavier events also jolt the gauge. */
  private flash(kind: Buzz, k: number): void {
    const look: Record<Buzz, [string, number, number, number]> = {
      // colour, edge width (px), peak opacity, length (s)
      shiftUp: ['#f4ecd8', 6, 0.55, 0.14],
      shiftDown: ['#ffc65a', 12, 0.8, 0.22],
      wall: ['#ff3b30', 10 + 10 * Math.min(1, k), 0.85, 0.3],
      perfect: ['#2bd3b3', 16, 0.9, 0.4],
      boost: ['#ffc65a', 8, 0.6, 0.2],
      test: ['#2bd3b3', 14, 0.9, 0.35],
    };
    const [c, w, o, t] = look[kind];
    const e = this.edge;
    e.classList.remove('go');
    e.style.setProperty('--c', c);
    e.style.setProperty('--w', `${w}px`);
    e.style.setProperty('--o', String(o));
    e.style.setProperty('--t', `${t}s`);
    void e.offsetWidth;
    e.classList.add('go');
    if (kind === 'wall') this.gearPop(true);
  }

  /** A split line passed: its time from the start and the gap to the reference run (NaN without one). */
  split(index: number, count: number, time: number, delta: number): void {
    const last = index === count - 1;
    const d = Number.isFinite(delta) ? `<span class="num ${delta < 0 ? 'dn' : 'up'}">${delta < 0 ? '−' : '+'}${Math.abs(delta).toFixed(2)}</span>` : '';
    this.splitEl.innerHTML = `<span>${last ? '终点' : `分段 ${index + 1}`}</span><span class="num">${fmt(time)}</span>${d}`;
    this.splitEl.classList.add('on');
    this.splitTimer = last ? 3.5 : 2.6;
  }

  /**
   * First-person cockpit: the in-car LED strip and gear readout take over from the 2D rev counter and the angle
   * arc, so those are hidden; the timer, pacenotes, thumb guide and (optional) chassis gauge stay.
   */
  setCockpitMode(on: boolean): void {
    this.cockpit = on;
    this.root.classList.toggle('cock', on);
  }

  get isCockpit(): boolean {
    return this.cockpit;
  }

  /** Endless road: the distance driven this run (km), set by the game each frame. */
  setEndlessKm(km: number): void {
    this.endlessKm = km;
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
    // [界声] The game names the push as it fires (完美!! / 漂亮! / 不错); a boost strip or a landing push already has
    // its own call-out, so the word would be a second one on top.
    if (this.sinceCall < 1 && (text === '完美!!' || text === '漂亮!' || text === '不错')) return;
    this.note.textContent = text;
    this.note.classList.add('on');
    this.noteTimer = seconds;
  }

  tip(text: string, seconds = 5): void {
    // [界] The game's first-race line is about dragging; with the pads chosen it says how the pads work instead.
    if (text.startsWith('按住屏幕任意处') && touchScheme() === 'tap') text = SCHEME_TIP.tap;
    this.hint.textContent = text;
    this.hint.classList.add('on');
    this.hintTimer = seconds;
  }

  /** A drift chain ended: its points go into the total (or are lost, on a crash or off the road). Shown either way. */
  bank(points: number, lost = false): void {
    if (!(points > 0.5)) return;
    this.bankTimer = 1.1;
    this.bankLost = lost;
    this.bankText = `${lost ? '' : '+'}${Math.round(points)}`;
    this.driftShown = '';
  }

  update(world: World, car: CarState, dt: number, view: ControlsView, driftScore: number, driftLive: number): void {
    this.frame++;
    if (this.noteTimer > 0 && (this.noteTimer -= dt) <= 0) this.note.classList.remove('on');
    if (this.hintTimer > 0 && (this.hintTimer -= dt) <= 0) this.hint.classList.remove('on');
    if (this.padTipTimer > 0) {
      // Gone after 8 s, or once a pad has been used for a moment, or if the scheme was switched back.
      if (view.mode !== 'tap' || (view.held && view.heldFor > 0.4)) this.padTipTimer = 0;
      this.padTipTimer -= dt;
      const on = this.padTipTimer > 0;
      for (const t of this.padTips) t.classList.toggle('on', on);
    }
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
      const stage = race.totalLaps === 1 && this.track;
      if (this.endless) {
        // Endless road: the distance driven, the time on the road, the longest so far.
        const km = this.endlessKm.toFixed(1);
        const best = Math.max(this.bestKm, this.endlessKm).toFixed(1);
        const key = `${km}|${best}`;
        if (key !== this.shownEndless) {
          this.shownEndless = key;
          this.lapN.textContent = km;
          (this.lapN.previousElementSibling as HTMLElement).textContent = '里程 km';
          this.timeBest.innerHTML = `<span>最远</span><span class="num">${best} km</span>`;
        }
        if (this.frame % 3 === 0) this.timeNow.textContent = fmt(race.phase === 'racing' || race.phase === 'green' ? race.time : 0);
      } else if (stage) {
        // A stage: how far along it, not which lap.
        const km = `${(Math.min(e.runDistance, this.track!.length) / 1000).toFixed(1)}/${(this.track!.length / 1000).toFixed(1)}`;
        if (km !== this.lastKm) {
          this.lapN.textContent = km;
          (this.lapN.previousElementSibling as HTMLElement).textContent = '赛段 km';
          this.lastKm = km;
        }
      } else {
        const lap = Math.min(race.totalLaps, Math.max(1, e.lapsCompleted + 1));
        if (lap !== L.lap || race.totalLaps !== L.laps) {
          this.lapN.textContent = `${lap}/${race.totalLaps}`;
          (this.lapN.previousElementSibling as HTMLElement).textContent = '圈';
          L.lap = lap;
          L.laps = race.totalLaps;
        }
      }
      const running = !this.endless && (race.phase === 'racing' || race.phase === 'green' || race.phase === 'finished');
      if (!this.endless && this.frame % 3 === 0) this.timeNow.textContent = fmt(running && e.status === 'racing' ? e.currentLapTime : e.status === 'finished' ? e.finishTime : 0);
      // Live gap to the best run at this point of the stage (only once there is a best run to race).
      if (this.frame % 6 === 0) {
        const d = e.status === 'racing' && running ? e.liveDelta : NaN;
        const txt = Number.isFinite(d) ? `${d < 0 ? '−' : '+'}${Math.abs(d).toFixed(2)}` : '';
        if (txt !== this.lastDelta) {
          this.lastDelta = txt;
          this.timeLast.innerHTML = txt ? `<span>比最好</span><span class="num ${d < 0 ? 'dn' : 'up'}">${txt}</span>` : '';
          this.timeLast.classList.toggle('on', !!txt);
        }
      }
      if (e.lastLap !== L.lastLap) {
        if (e.lastLap > 0 && (!(this.pb > 0) || e.lastLap < this.pb)) this.pb = e.lastLap;
        L.lastLap = e.lastLap;
      }
      if (!this.endless && this.pb !== L.pb) {
        // The next medal still to win (or the best time, once gold is in hand).
        const t = this.targets;
        let tg = '';
        if (t) {
          const want = !(this.pb > 0) || this.pb > t.bronze ? 'bronze' : this.pb > t.silver ? 'silver' : this.pb > t.gold ? 'gold' : '';
          if (want) tg = `<span class="${want}">${MEDAL_NAME[want]}</span><span class="num">${fmt(t[want])}</span>`;
        }
        this.timeBest.innerHTML = tg || `<span>最好</span><span class="num">${this.pb > 0 ? fmt(this.pb) : '首次'}</span>`;
        this.timeBest.classList.add('tg');
        L.pb = this.pb;
      }
    }
    if (this.splitTimer > 0 && (this.splitTimer -= dt) <= 0) this.splitEl.classList.remove('on');
    // Pacenotes: the next call (and the one straight after it), a little ahead of the car.
    if (this.track && this.notes.length && this.frame % 4 === 0) {
      const live = e && e.status === 'racing' && race.phase !== 'formation' && race.phase !== 'lights';
      const now = live ? upcoming(this.notes, this.track, car.track.s, car.speedAbs, this.paceNow) : [];
      const key = now.map((n) => n.s).join(',');
      if (key !== this.paceKey) {
        this.paceKey = key;
        this.pace.innerHTML = now
          .map((n, i) => `${i ? '<span class="j">接</span>' : ''}<span class="n${n.warn ? (n.text === '冰' ? ' ice' : ' warn') : ''}${i ? ' dim' : ''}"><i>${n.icon}</i>${n.text}</span>`)
          .join('');
        this.pace.classList.toggle('on', now.length > 0);
      }
    }
    // Drift: the live chain, or for a moment after it ends, what it was worth. Text only on a change.
    if (this.bankTimer > 0) this.bankTimer -= dt;
    const banking = this.bankTimer > 0 && !(driftLive > 0);
    const showDrift = driftLive > 0 || banking;
    let shown = '';
    if (driftLive > 0) shown = `L|+${Math.round(driftLive)}|${Math.round(driftScore)}`;
    else if (banking) shown = `B|${this.bankText}|${Math.round(driftScore)}|${this.bankLost}`;
    if (shown !== this.driftShown) {
      this.driftShown = shown;
      this.drift.classList.toggle('on', showDrift);
      this.drift.classList.toggle('bank', banking && !this.bankLost);
      this.drift.classList.toggle('lost', banking && this.bankLost);
      if (driftLive > 0) {
        this.driftNum.textContent = `+${Math.round(driftLive)}`;
        this.driftLbl.textContent = `漂移 · 总分 ${Math.round(driftScore)}`;
      } else if (banking) {
        this.driftNum.textContent = this.bankText;
        this.driftLbl.textContent = this.bankLost ? '撞了 · 这段作废' : `入账 · 总分 ${Math.round(driftScore)}`;
      }
    }
    // Gear changes, read from the car: upshift light, downshift heavy.
    const gear = car.engine.gear;
    if (gear !== this.lastGear) {
      if (this.lastGear > 0 && gear > 0) {
        const down = gear < this.lastGear;
        this.gearPop(down);
        buzz(down ? 'shiftDown' : 'shiftUp');
      }
      this.lastGear = gear;
    }
    this.full = fullAngle(car);
    this.steerAsk = Math.sign(view.drag) * askShare(Math.abs(view.drag), this.full);
    // [界] The control scheme can change in the pause menu: move what sits in the pads' corners, say how they work.
    if (view.mode !== this.mode) {
      this.mode = view.mode;
      this.root.classList.toggle('tap', view.mode === 'tap');
      this.layout();
      if (this.frame > 1) this.teach(view.mode);
    }
    // The stretches of the thumb's travel (steering, sweet zone) for this car: the pads ramp into and draw them.
    const z = view.zone;
    z[0] = thumbFor(ARC.steerAngle / this.full, this.full);
    z[1] = thumbFor(ARC.sweetLo, this.full);
    z[2] = thumbFor(ARC.sweetHi, this.full);
    this.drawAuto(car, dt);
    this.me = world.playerCarId;
    this.drawBoost(world, car, dt);
    this.drawGauge(car);
    if (this.frame % 2 === 0) this.drawMap(world, car);
    if (this.showChassis && this.frame % 2 === 1) this.drawChassis(car);
    this.drawThumb(view);
  }

  /**
   * The thumb guide: a faint bar above the thumb. Its middle is where the thumb landed; the light stretch is
   * "steering only", the teal stretches are the sweet zone of the slide, the knob is where the thumb is now.
   * Stretches come from the feel model's own curve (askShare), so they move when its numbers move.
   */
  private drawThumb(view: ControlsView): void {
    const c = this.thumb;
    const on = this.showThumb && view.held && view.mode === 'swipe';
    c.classList.toggle('on', on);
    if (!on) return;
    // [界] One main guide: the angle arc under the car. This bar is there while the thumb finds its place, then
    // fades back to a trace (a beginner's first touches keep it a little longer).
    const learning = !!this.settings && this.settings.taught.length <= 1 && this.frame < 60 * 40;
    const hold = learning ? 3 : 1.3;
    const op = view.heldFor < hold ? 0.62 : Math.max(0.14, 0.62 - (view.heldFor - hold) * 0.8);
    const ops = op.toFixed(2);
    if (c.style.opacity !== ops) c.style.opacity = ops;
    const px = view.px;
    const d = clamp((view.x - view.x0) / px, -1, 1);
    const steerEnd = thumbFor(ARC.steerAngle / this.full, this.full);
    const sLo = thumbFor(ARC.sweetLo, this.full);
    const sHi = thumbFor(ARC.sweetHi, this.full);
    const W = Math.round(px * 2 + 28);
    const H = 40;
    const top = Math.max(70, view.y - 78);
    c.style.transform = `translate(${Math.round(view.x0 - W / 2)}px,${Math.round(top)}px)`;
    const key = `${W}|${Math.round(d * 100)}|${steerEnd.toFixed(3)}|${sLo.toFixed(3)}|${sHi.toFixed(3)}`;
    if (key === this.thumbKey) return;
    this.thumbKey = key;
    const dpr = this.dpr;
    if (c.width !== W * dpr) {
      c.width = W * dpr;
      c.height = H * dpr;
      c.style.width = `${W}px`;
      c.style.height = `${H}px`;
    }
    const g = c.getContext('2d');
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const cx = W / 2;
    const y = 26;
    const seg = (a: number, b: number, col: string, w: number): void => {
      g.beginPath();
      g.moveTo(cx + a * px, y);
      g.lineTo(cx + b * px, y);
      g.strokeStyle = col;
      g.lineWidth = w;
      g.lineCap = 'round';
      g.stroke();
    };
    seg(-1, 1, 'rgba(20,16,30,.6)', 9);
    seg(-1, 1, 'rgba(244,236,216,.35)', 4);
    seg(-steerEnd, steerEnd, 'rgba(244,236,216,.95)', 4);
    seg(sLo, sHi, '#2bd3b3', 6);
    seg(-sHi, -sLo, '#2bd3b3', 6);
    // Where the thumb landed.
    g.fillStyle = '#f4ecd8';
    g.fillRect(cx - 1.5, y - 9, 3, 18);
    g.font = '800 10px "PingFang SC","Microsoft YaHei",sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
    g.lineWidth = 3;
    g.strokeStyle = 'rgba(20,16,30,.85)';
    const label = (t: string, x: number): void => {
      g.strokeText(t, x, 11);
      g.fillText(t, x, 11);
    };
    g.fillStyle = '#f4ecd8';
    label('转向', cx + steerEnd * px * 0.55);
    label('转向', cx - steerEnd * px * 0.55);
    g.fillStyle = '#7ff0da';
    label('甜区', cx + ((sLo + sHi) / 2) * px);
    label('甜区', cx - ((sLo + sHi) / 2) * px);
    const a = Math.abs(d);
    g.beginPath();
    g.arc(cx + d * px, y, 7, 0, Math.PI * 2);
    g.fillStyle = a > sHi + 0.01 ? '#ff5a36' : a >= sLo ? '#2bd3b3' : a > steerEnd ? '#ffc65a' : '#f4ecd8';
    g.fill();
    g.lineWidth = 2.5;
    g.strokeStyle = '#14101e';
    g.stroke();
  }

  /**
   * [界声] The three cells of stored drift charge (engine.boostStore, 0..3, from the physics; nothing is shown when the
   * field is missing). The charge of the slide in progress (engine.driftCharge, 0..1 = one cell) pours into the next
   * cell as moving teal stripes; a cell that fills pops; all three full glow. With charge stored and a boost strip
   * within 120 m ahead, a tag says how far.
   */
  private drawBoost(world: World, car: CarState, dt: number): void {
    this.sinceCall += dt;
    const eng = car.engine as CarState['engine'] & { boostStore?: number };
    const has = typeof eng.boostStore === 'number';
    const race = world.race.phase;
    const on = BOOST_VISIBLE && has && race !== 'formation';
    if (on !== this.bstOn) {
      this.bstOn = on;
      this.bst.classList.toggle('on', on);
    }
    if (!has) return;
    const want = clamp(eng.boostStore ?? 0, 0, 3);
    // Up: quickly (a few frames); down: drains at 6 cells/s so a release is seen emptying.
    if (want > this.store) this.store = Math.min(want, this.store + Math.max(0.02, (want - this.store) * Math.min(1, dt * 14)));
    else this.store = Math.max(want, this.store - dt * 6);
    const pour = Math.min(3 - this.store, clamp(eng.driftCharge ?? 0, 0, 1) * CELL_PER_CHARGE);
    const key = `${Math.round(this.store * 60)}|${Math.round(pour * 60)}`;
    if (key !== this.storeKey) {
      const was = this.storeKey ? Number(this.storeKey.split('|')[0]) / 60 : 0;
      this.storeKey = key;
      for (let i = 0; i < 3; i++) {
        const { c, f, p } = this.cells[i];
        const fill = clamp(this.store - i, 0, 1);
        const wet = clamp(this.store + pour - i, 0, 1) - fill;
        f.style.width = `${(fill * 100).toFixed(1)}%`;
        p.style.left = `${(fill * 100).toFixed(1)}%`;
        p.style.width = `${(wet * 100).toFixed(1)}%`;
        // A cell just filled up.
        if (was < i + 0.97 && this.store >= i + 0.97 && want >= this.store - 0.01) {
          c.classList.remove('pop');
          void c.offsetWidth;
          c.classList.add('pop');
        }
      }
      const full = this.store >= 2.97;
      if (full !== this.bst.classList.contains('full')) {
        this.bst.classList.toggle('full', full);
        (this.bstKey.firstElementChild as HTMLElement).textContent = full ? '满能!' : '能量';
      }
    }
    // The first time the cells are seen: one line on how they work (after the control tip, if that is still up).
    const s = this.settings;
    if (BOOST_VISIBLE && s && !s.taughtBoost && race === 'racing' && this.hintTimer <= 0) {
      s.taughtBoost = true;
      saveSettings(s);
      this.tip(BOOST_TIP, 7);
      this.teachBoost = 7;
      this.bst.classList.add('teach');
    }
    if (this.teachBoost > 0 && (this.teachBoost -= dt) <= 0) this.bst.classList.remove('teach');
    // The next boost strip ahead, when there is something to let go on it.
    let txt = '';
    let near = false;
    const zones = world.track.boostZones;
    if (BOOST_VISIBLE && want > 0.05 && zones && zones.length && this.frame % 3 === 0) {
      const L = world.track.length;
      const s0 = car.track.s;
      let best = Infinity;
      for (const z of zones) {
        const d = (((z.s0 - s0) % L) + L) % L;
        if (d < best) best = d;
      }
      if (best < 120) {
        txt = `前方加速带 ${Math.max(1, Math.round(best / 5) * 5)} m`;
        near = best < 35;
      }
    } else if (this.frame % 3 !== 0) return;
    const ak = `${txt}|${near}`;
    if (ak !== this.aheadKey) {
      this.aheadKey = ak;
      if (txt) this.ahead.textContent = txt;
      this.ahead.classList.toggle('on', !!txt);
      this.ahead.classList.toggle('near', near);
      this.bst.classList.toggle('ahead', !!txt);
    }
  }

  /** [界声] The stored charge went off on a boost strip: big words by how many cells, the cells empty, the edges rush. */
  boostZone(charge: number): void {
    if (!(charge > 0.05)) return;
    const n = charge >= 2.9 ? 3 : charge >= 1.9 ? 2 : 1;
    const word = n === 3 ? '三倍加速!!!' : n === 2 ? '双倍加速!!' : '加速!';
    this.sinceCall = 0;
    this.bz.className = 'bz';
    this.bz.innerHTML = `<b>${word}</b><small>能量 ×${charge >= 2.9 ? 3 : charge.toFixed(1).replace(/\.0$/, '')} 释放</small>`;
    void this.bz.offsetWidth;
    this.bz.className = `bz l${n} go`;
    this.bst.classList.remove('fire');
    void this.bst.offsetWidth;
    this.bst.classList.add('fire');
    buzz(n === 3 ? 'perfect' : 'boost', n / 3);
    if (HAPTIC.flash) {
      const r = this.rush;
      r.classList.remove('go');
      r.style.setProperty('--t', `${(0.55 + 0.3 * n).toFixed(2)}s`);
      void r.offsetWidth;
      r.classList.add('go');
    }
  }

  /** [界声] Back on the ground after a jump: how it went, and for how long the car flew. Little hops say nothing. */
  landing(airtime: number, quality: 'perfect' | 'ok' | 'rough', boost: boolean): void {
    if (airtime < (quality === 'ok' ? 0.35 : 0.2)) return;
    const word = quality === 'perfect' ? '完美落地!' : quality === 'rough' ? '重重落地' : '落地';
    this.sinceCall = 0;
    this.ld.className = 'ld';
    this.ld.innerHTML = `<b>${word}</b><small>腾空 <span class="num">${airtime.toFixed(1)}</span> s${quality === 'perfect' && boost ? ' · 加速' : ''}</small>`;
    void this.ld.offsetWidth;
    this.ld.className = `ld ${quality} go`;
    if (quality === 'perfect') buzz('perfect');
    else if (quality === 'rough') buzz('wall', clamp(airtime / 1.2, 0.3, 1));
  }

  /**
   * [界] What the automatic driver is doing that the player might take for a fault: braking for the corner ahead
   * (car.engine.autoBrake), or backing off a barrier by itself (car.engine.backing, from the physics; a reverse
   * gear stands in where that field is missing). Shown at least half a second, so it does not flicker.
   */
  private drawAuto(car: CarState, dt: number): void {
    const eng = car.engine as CarState['engine'] & { backing?: boolean };
    const backing = typeof eng.backing === 'boolean' ? eng.backing : eng.gear < 0;
    const want = backing ? 'back' : eng.autoBrake && car.speedAbs > 3 ? 'brake' : '';
    let show = this.autoKey;
    if (want) {
      show = want;
      this.autoHold = want === 'back' ? 0.8 : 0.5;
    } else if ((this.autoHold -= dt) <= 0) show = '';
    if (show === this.autoKey) return;
    this.autoKey = show;
    if (!show) {
      this.autoEl.classList.remove('on');
      return;
    }
    this.autoEl.className = `auto on${show === 'back' ? ' back' : ''}`;
    this.autoEl.innerHTML = show === 'back' ? '<span><i>⟲</i> 自动倒车脱困中…</span>' : '<span><i>▼</i> 入弯自动减速</span>';
  }

  /**
   * The chassis gauge (seen from above, nose up): a bar beside each wheel for its suspension travel (up from the
   * middle = compressed), a dot on each wheel coloured by its load (grey hollow = in the air, cream = its share
   * at rest, red = twice that), and a ball for where the weight is pressing (from the four loads).
   */
  private drawChassis(car: CarState): void {
    const g = this.chassis.getContext('2d');
    if (!g) return;
    const d = this.dpr;
    const W = 64;
    const H = 96;
    g.setTransform(d, 0, 0, d, 0, 0);
    g.clearRect(0, 0, W, H);
    const spec = specOf(car.specId);
    const ws = car.wheels;
    let total = 0;
    let maxT = 0;
    for (const w of ws) {
      total += w.contact ? w.load : 0;
      maxT = Math.max(maxT, Math.abs(w.suspensionTravel));
    }
    this.travelSpan = Math.max(0.05, maxT * 1.1, this.travelSpan * 0.995);
    const share = (spec.mass + spec.fuel) * 9.81;
    // Body.
    const bx = 18;
    const by = 12;
    const bw = 28;
    const bh = 72;
    g.fillStyle = 'rgba(26,20,32,.72)';
    g.strokeStyle = '#f4ecd8';
    g.lineWidth = 2;
    g.beginPath();
    g.roundRect(bx, by, bw, bh, 7);
    g.fill();
    g.stroke();
    g.fillStyle = 'rgba(244,236,216,.35)';
    g.fillRect(bx + 6, by + 14, bw - 12, 9);
    // Wheels FL FR RL RR: left of the car is screen left.
    const spots: [number, number][] = [
      [bx, by + 14],
      [bx + bw, by + 14],
      [bx, by + bh - 14],
      [bx + bw, by + bh - 14],
    ];
    for (let i = 0; i < 4; i++) {
      const w = ws[i];
      if (!w) continue;
      const [x, y] = spots[i];
      const left = i % 2 === 0;
      // Travel bar, outside the wheel.
      const tx = left ? x - 15 : x + 11;
      const half = 13;
      g.fillStyle = 'rgba(26,20,32,.7)';
      g.fillRect(tx, y - half, 4, half * 2);
      const v = clamp(w.suspensionTravel / this.travelSpan, -1, 1);
      g.fillStyle = v > 0 ? '#ffc65a' : '#7ff0da';
      if (v > 0) g.fillRect(tx, y - v * half, 4, v * half);
      else g.fillRect(tx, y, 4, -v * half);
      g.fillStyle = '#f4ecd8';
      g.fillRect(tx - 1, y - 0.5, 6, 1);
      // Tyre dot by load.
      const r = 6;
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      if (!w.contact || w.load <= 1) {
        g.fillStyle = 'rgba(26,20,32,.9)';
        g.fill();
        g.lineWidth = 1.5;
        g.strokeStyle = '#8a8296';
        g.stroke();
      } else {
        const k = clamp(w.load / (share / 4) - 1, -1, 1);
        g.fillStyle = k >= 0 ? `rgb(${244 + (255 - 244) * k | 0},${236 - (236 - 74) * k | 0},${216 - (216 - 44) * k | 0})` : `rgb(${244 + (90 - 244) * -k | 0},${236 + (120 - 236) * -k | 0},${216 + (150 - 216) * -k | 0})`;
        g.fill();
        g.lineWidth = 1.5;
        g.strokeStyle = '#14101e';
        g.stroke();
      }
    }
    // Weight ball: lateral from left − right loads, fore-aft from the front share against its value at rest.
    let tx = 0;
    let ty = 0;
    if (total > share * 0.2 && ws.length >= 4) {
      const l = (ws[0].contact ? ws[0].load : 0) + (ws[2].contact ? ws[2].load : 0);
      const f = (ws[0].contact ? ws[0].load : 0) + (ws[1].contact ? ws[1].load : 0);
      tx = clamp(-((2 * l) / total - 1) / 0.5, -1, 1);
      ty = clamp(-(f / total - spec.frontWeight) / 0.2, -1, 1);
    }
    this.ball.x += (tx - this.ball.x) * 0.3;
    this.ball.y += (ty - this.ball.y) * 0.3;
    const cx = bx + bw / 2 + this.ball.x * (bw / 2 - 4);
    const cy = by + bh / 2 + this.ball.y * (bh / 2 - 8);
    g.beginPath();
    g.arc(cx, cy, 5, 0, Math.PI * 2);
    g.fillStyle = '#ff5a36';
    g.fill();
    g.lineWidth = 2;
    g.strokeStyle = '#14101e';
    g.stroke();
  }

  /** The face of the rev counter for this car at this size: drawn once, then copied each frame. */
  private dialFor(car: CarState, maxK: number, ang: (rpm: number) => number, cx: number, cy: number, r: number): HTMLCanvasElement {
    const spec = specOf(car.specId);
    const key = `${car.specId}|${this.gaugeW}|${this.dpr}|${maxK}|${car.engine.maxRpm}`;
    if (this.dial && this.dialKey === key) return this.dial;
    const c = this.dial ?? document.createElement('canvas');
    c.width = this.gauge.width;
    c.height = this.gauge.height;
    const g = c.getContext('2d') as CanvasRenderingContext2D;
    const d = this.dpr;
    g.setTransform(d, 0, 0, d, 0, 0);
    g.clearRect(0, 0, this.gaugeW, this.gaugeH);
    const eng = car.engine;
    const ink = '#1a1420';
    const paper = '#f4ecd8';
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
    g.arc(cx, cy, r * 0.9, ang(eng.maxRpm - 500), Math.PI * 1.92);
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
      const co = Math.cos(a);
      const si = Math.sin(a);
      g.lineWidth = 2.5;
      g.beginPath();
      g.moveTo(cx + co * r * 0.84, cy + si * r * 0.84);
      g.lineTo(cx + co * r * 0.96, cy + si * r * 0.96);
      g.stroke();
      g.fillText(String(k), cx + co * r * 0.72, cy + si * r * 0.72);
      if (k < maxK) {
        const am = ang(k * 1000 + 500);
        g.lineWidth = 1.4;
        g.beginPath();
        g.moveTo(cx + Math.cos(am) * r * 0.9, cy + Math.sin(am) * r * 0.9);
        g.lineTo(cx + Math.cos(am) * r * 0.96, cy + Math.sin(am) * r * 0.96);
        g.stroke();
      }
    }
    if (spec.engine.turbo) {
      const bx = cx - r * 0.5;
      const by = cy - r * 0.2;
      g.lineWidth = 2;
      g.strokeRect(bx, by, r * 0.34, r * 0.07);
      g.fillStyle = ink;
      g.font = `900 ${Math.round(r * 0.085)}px "PingFang SC","Microsoft YaHei",sans-serif`;
      g.textAlign = 'left';
      g.fillText('增压', bx, by - r * 0.06);
    }
    this.dial = c;
    this.dialKey = key;
    return c;
  }

  private drawGauge(car: CarState): void {
    const eng = car.engine;
    const braking = eng.brake > 0.05 || eng.autoBrake;
    const pending = eng.targetGear < eng.gear && eng.targetGear > 0;
    const kmhN = Math.round(car.speedAbs * 3.6 * LOOK.timeScale);
    // Nothing visible changed (needle within ~0.2°, same gear, speed, lamps): keep last frame's picture.
    const key = `${Math.round(eng.rpm / 12)}|${eng.gear}|${eng.targetGear}|${kmhN}|${braking}|${eng.handbrake}|${eng.limiter}|${Math.round((eng.boost ?? 0) * 40)}`;
    if (key === this.gaugeKey) return;
    this.gaugeKey = key;
    const g = this.gauge.getContext('2d');
    if (!g) return;
    const d = this.dpr;
    const W = this.gaugeW;
    const H = this.gaugeH;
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
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.gauge.width, this.gauge.height);
    g.drawImage(this.dialFor(car, maxK, ang, cx, cy, r), 0, 0);
    g.setTransform(d, 0, 0, d, 0, 0);
    if (spec.engine.turbo) {
      const bx = cx - r * 0.5;
      const by = cy - r * 0.2;
      g.fillStyle = '#2aa7a0';
      g.fillRect(bx + 1, by + 1, (r * 0.34 - 2) * Math.min(1, Math.max(0, eng.boost)), r * 0.07 - 2);
    }
    // Lamps (B3): small pills in the middle of the face, clear of the numbers, drawn under the needle.
    const lamp = (x: number, on: boolean, colour: string, label: string): void => {
      const w = r * 0.25;
      const h = r * 0.115;
      const y = cy - r * 0.535;
      g.beginPath();
      g.roundRect(x - w / 2, y - h / 2, w, h, h / 2);
      g.fillStyle = on ? colour : 'rgba(26,20,32,.12)';
      g.fill();
      g.lineWidth = 1.5;
      g.strokeStyle = on ? ink : 'rgba(26,20,32,.35)';
      g.stroke();
      g.fillStyle = on ? ink : 'rgba(26,20,32,.45)';
      g.font = `900 ${Math.max(8, Math.round(r * 0.075))}px "PingFang SC","Microsoft YaHei",sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(label, x, y + 0.5);
    };
    lamp(cx - r * 0.15, braking, '#ff3b30', '刹车');
    lamp(cx + r * 0.15, eng.handbrake, '#ffb020', '手刹');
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
    g.textBaseline = 'middle';
    g.fillStyle = eng.limiter ? '#ff5a36' : pending ? '#ffc65a' : paper;
    g.fillRect(gx, by, gw, bh);
    g.lineWidth = 3;
    g.strokeStyle = ink;
    g.strokeRect(gx, by, gw, bh);
    g.textAlign = 'center';
    g.fillStyle = ink;
    g.font = `italic 900 ${Math.round(bh * 0.9)}px "DIN Condensed","Bahnschrift","Arial Narrow",Impact,sans-serif`;
    g.fillText(eng.gear > 0 ? String(eng.gear) : eng.gear < 0 ? 'R' : 'N', gx + gw * 0.5, by + bh * 0.56);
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
    const kmh = String(kmhN);
    if (kmh.length > 2) g.font = `italic 900 ${Math.round(bh * 0.66)}px "DIN Condensed","Bahnschrift","Arial Narrow",Impact,sans-serif`;
    g.fillText(kmh, sx + sw * 0.7, by + bh * 0.54);
    g.font = `900 ${Math.round(bh * 0.19)}px sans-serif`;
    g.textAlign = 'left';
    g.fillText('km/h', sx + sw * 0.69, by + bh * 0.74);
  }

  private drawMap(world: World, player: CarState): void {
    const g = this.map.getContext('2d');
    if (!g || this.mapPts.length < 4) return;
    const size = this.map.width;
    if (world.trackDef.longRoad) {
      // A long road: a heading-up radar of the next few hundred metres (the whole 19 km course would be a scribble).
      // Heading-up centered GPS radar (±480m window) so upcoming hairpins on 19km stages are crystal clear!
      const half = size * 0.5;
      const r = size * 0.44;
      const radRange = 480;
      const scale = r / radRange;
      const track = world.track;
      const L = track.length;
      const carS = player.track.s;
      const q = player.quaternion;
      const yaw = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x));
      // Car forward (+Z rotated by yaw) -> screen UP (-Y), car RIGHT (-left) -> screen RIGHT (+X)
      const fwdX = Math.sin(yaw);
      const fwdZ = Math.cos(yaw);
      const rgtX = -fwdZ;
      const rgtZ = fwdX;
      const toRadar = (wx: number, wz: number): [number, number] => {
        const dx = wx - player.position.x;
        const dz = wz - player.position.z;
        return [half + (dx * rgtX + dz * rgtZ) * scale, half - (dx * fwdX + dz * fwdZ) * scale];
      };
      g.clearRect(0, 0, size, size);
      g.save();
      g.beginPath();
      g.arc(half, half, r, 0, Math.PI * 2);
      g.fillStyle = 'rgba(20,16,30,.58)';
      g.fill();
      g.lineWidth = size * 0.032;
      g.strokeStyle = '#1a1420';
      g.stroke();
      g.clip();
      const stepM = 18;
      // Background road ribbon (-220m .. +620m along route)
      const drawArc = (sFrom: number, sTo: number, col: string, lw: number): void => {
        g.beginPath();
        for (let d = sFrom; d <= sTo; d += stepM) {
          const p = track.sample(((carS + d) % L + L) % L).position;
          const [rx, ry] = toRadar(p.x, p.z);
          if (d === sFrom) g.moveTo(rx, ry);
          else g.lineTo(rx, ry);
        }
        g.lineCap = 'round';
        g.lineJoin = 'round';
        g.strokeStyle = col;
        g.lineWidth = lw;
        g.stroke();
      };
      drawArc(-220, 620, '#1a1420', size * 0.095);
      drawArc(-220, 620, '#f4ecd8', size * 0.052);
      drawArc(0, 420, '#2bd3b3', size * 0.048);
      for (const c of world.cars) {
        if (c.id === player.id) continue;
        const [rx, ry] = toRadar(c.position.x, c.position.z);
        g.beginPath();
        g.arc(rx, ry, size * 0.035, 0, Math.PI * 2);
        g.fillStyle = world.teamById[c.teamId]?.primaryColor ?? '#888';
        g.fill();
      }
      // Center player triangle pointing up
      g.beginPath();
      g.moveTo(half, half - size * 0.075);
      g.lineTo(half - size * 0.055, half + size * 0.055);
      g.lineTo(half + size * 0.055, half + size * 0.055);
      g.closePath();
      g.fillStyle = '#ffc65a';
      g.fill();
      g.lineWidth = size * 0.02;
      g.strokeStyle = '#1a1420';
      g.stroke();
      g.restore();
      return;
    }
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
