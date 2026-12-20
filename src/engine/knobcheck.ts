/**
 * 旋钮自检（开发用，游戏不导入）：
 *   npx vite build --ssr src/engine/knobcheck.ts --outDir .tmp/kc && node .tmp/kc/knobcheck.js
 * 1. 辅助强度 assist = 1 / 0.5 / 0：拇指模式下直道起步 + 摆动转向 + 大转向，逐步检查读数全部有限（不报错、不 NaN）。
 * 2. 差速器 viscous / open / locked：后驱疾风 30 km/h 滚动中向左 0.2 舵、0.55 油门，看内外后轮转速和 6 秒后的车速（低速弯出弯给油）。
 */
import { PHYSICS_DT } from '../core/constants';
import { PEDALS, THUMB, createReadout, createWorld, holdCar, placeCar, readCar, setAssist, setDiffType, setInput, stepWorld, type DiffType } from './index';

const finite = (r: ReturnType<typeof createReadout>): boolean => {
  const all = [...r.position, ...r.quaternion, ...r.velocity, r.speed, ...r.localAccel, ...r.angularVelocity, ...r.load, ...r.fx, ...r.fy, ...r.slipRatio, ...r.slipAngle, ...r.slip, ...r.wheelSpin];
  return all.every((x) => Number.isFinite(x));
};

console.log('=== 辅助强度：拇指模式，起步 3 s → 摆动转向 8 s → 满舵 3 s（读数全部有限？）===');
for (const car of ['jifeng', 'xuexian']) {
  for (const a of [1, 0.5, 0]) {
    const w = createWorld({ cars: [car], assists: THUMB });
    setAssist(w, 0, a);
    placeCar(w, 0, -250);
    const r = createReadout();
    let bad = 0;
    let vmax = 0;
    let yawMax = 0;
    for (let k = 0; k < 14 * 120; k++) {
      const t = k / 120;
      setInput(w, 0, { throttle: 1, steer: t < 3 ? 0 : t < 11 ? 0.6 * Math.sin(t * 1.5) : 1 });
      stepWorld(w, PHYSICS_DT);
      readCar(w, 0, r);
      if (!finite(r)) bad++;
      vmax = Math.max(vmax, r.speed);
      yawMax = Math.max(yawMax, Math.abs(r.angularVelocity[1]));
    }
    console.log(`${car} assist=${a}: 非有限读数 ${bad} 步，最高 ${(vmax * 3.6).toFixed(0)} km/h，最大横摆角速度 ${yawMax.toFixed(2)} rad/s，末速 ${(r.speed * 3.6).toFixed(0)} km/h`);
  }
}

for (const [steer, thr] of [[0.2, 0.55], [0.35, 0.9]]) {
console.log(`=== 差速器：疾风（后驱）滚动中向左 ${steer} 舵、${thr} 油门 4 s（左转：内侧 = 左后，外侧 = 右后）轮转速 ===`);
for (const type of ['viscous', 'open', 'locked'] as DiffType[]) {
  const w = createWorld({ cars: ['jifeng'], assists: PEDALS });
  setDiffType(w, 0, type, type);
  placeCar(w, 0, -250);
  holdCar(w, 0, true);
  for (let k = 0; k < 180; k++) {
    setInput(w, 0, { throttle: 0.5 });
    stepWorld(w);
  }
  holdCar(w, 0, false);
  // 先直行轻油门滚到约 30 km/h，再向左打舵给大油门（低速弯出弯给油）。
  for (let k = 0; k < 4 * 120; k++) {
    setInput(w, 0, { throttle: w.cars[0].speed < 8 ? 0.8 : 0.2, steer: 0 });
    stepWorld(w);
  }
  const v0 = w.cars[0].speed;
  const r = createReadout();
  let bad = 0;
  let maxDiff = 0;
  let sumIn = 0;
  let sumOut = 0;
  let n = 0;
  for (let k = 0; k < 4 * 120; k++) {
    setInput(w, 0, { throttle: thr, steer });
    stepWorld(w);
    readCar(w, 0, r);
    if (!finite(r)) bad++;
    maxDiff = Math.max(maxDiff, Math.abs(r.wheelSpin[2] - r.wheelSpin[3]));
    if (k >= 60) {
      sumIn += r.wheelSpin[2];
      sumOut += r.wheelSpin[3];
      n++;
    }
  }
  console.log(`${type}: 非有限 ${bad}，右后(外) 平均 ${(sumOut / n).toFixed(1)} rad/s，左后(内) 平均 ${(sumIn / n).toFixed(1)} rad/s，最大轮速差 ${maxDiff.toFixed(1)} rad/s，起点 ${(v0 * 3.6).toFixed(0)} → 4 s 后 ${(r.speed * 3.6).toFixed(1)} km/h，横摆角速度 ${r.angularVelocity[1].toFixed(2)} rad/s`);
}
}
