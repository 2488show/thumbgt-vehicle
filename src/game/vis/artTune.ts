/**
 * [收尾] 调参面板里的美术项（第 7 轮五个包的建议）：settings.ts 的 TUNABLES 里登记，
 * 这里把滑杆的值写进各模块的常量 / uniform。都是运行中立刻生效（每帧读，或直接改 uniform）。
 * settings.ts 不引用画面代码（物理测试也读它），所以由 Game 在装调参面板之前把 applyArtTunable 挂到 ART_TUNE 上。
 */
import { LENS } from './look/lens';
import { SKY_TUNE } from './look/sky';
import { mountainHazeK } from './scene/mountains';
import { sceneUniforms, vegUniforms } from './scene/material';
import { CAR_FX } from './car/surface';
import { FX_SOFT } from '../Fx';
import { COCKPIT_VIEW } from '../Camera';
import { TAIL_FX } from './fx/tailBoost';

export const applyArtTunable = (id: string, v: number): boolean => {
  switch (id) {
    case 'lens.dof': LENS.dof = v; break;
    case 'lens.dofRange': LENS.dofRange = v; break;
    case 'lens.vol': LENS.vol = v; break;
    case 'lens.lut': LENS.lut = v; break;
    case 'lens.ao': LENS.ao = v; break;
    case 'lens.grain': LENS.grain = v; break;
    case 'lens.mblur': LENS.mblur = v; break;
    case 'sky.cloudAmount': SKY_TUNE.cloudAmount = v; break;
    case 'sky.cloudSpeed': SKY_TUNE.cloudSpeed = v; break;
    case 'sky.cloudShadow': SKY_TUNE.cloudShadow = v; break;
    case 'sky.glare': SKY_TUNE.glare = v; break;
    case 'mountain.haze': mountainHazeK.value = v; break;
    case 'veg.backlight': vegUniforms.uBacklight.value = v; break;
    case 'veg.windAmp': sceneUniforms.uWindAmp.value = v; break;
    case 'car.dirtMax': CAR_FX.dirtMax = v; break;
    case 'car.dirtRate': CAR_FX.dirtRate = v; break;
    case 'car.reflStrength': CAR_FX.reflStrength = v; break;
    case 'fx.softDist': FX_SOFT.k = v; break;
    case 'cockpit.portraitFov': COCKPIT_VIEW.portrait.fov = v; break;
    case 'cockpit.landPitch': COCKPIT_VIEW.landscape.pitch = v; break;
    case 'fx.tailFlare': TAIL_FX.flare = v; break;
    case 'fx.tailHaze': TAIL_FX.haze = v; break;
    case 'fx.tailTrail': TAIL_FX.trail = v; break;
    case 'fx.heat': TAIL_FX.heat = v; break;
    default: return false;
  }
  return true;
};
