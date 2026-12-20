/**
 * 内置试验场：两条 2.4 km 直道，用 200 m 半径半圆连成跑道形，路面宽 380 m（护栏在 230 m 外），
 * 车有足够的地方打滑和回正。和 physics/roadtests.ts 里的 PAD_DEF 是同一块场地（那个文件一导入就会跑测试，
 * 所以这里单独放一份，不搬动现有文件）。
 */
import { buildControlPoints } from '../core/circuits';
import type { TrackDefinition } from '../core/types';

type RawPoint = [number, number, number, { barrierL: number; barrierR: number }];

const padPoints = (): RawPoint[] => {
  const o = { barrierL: 230, barrierR: 230 };
  const pts: RawPoint[] = [];
  for (let z = 0; z <= 2300; z += 500) pts.push([0, 0, z, o]);
  for (let k = 1; k <= 5; k++) {
    const th = (Math.PI * k) / 6;
    pts.push([200 - 200 * Math.cos(th), 0, 2400 + 200 * Math.sin(th), o]);
  }
  for (let z = 2400; z >= -300; z -= 450) pts.push([400, 0, z, o]);
  for (let k = 1; k <= 5; k++) {
    const th = Math.PI + (Math.PI * k) / 6;
    pts.push([200 - 200 * Math.cos(th), 0, -300 + 200 * Math.sin(th), o]);
  }
  pts.push([0, 0, -300, o]);
  return pts;
};

export const PAD_TRACK: TrackDefinition = {
  id: 'pad',
  name: 'Test Pad',
  grandPrixName: 'Test',
  country: 'XX',
  location: 'Nowhere',
  defaultWidth: 380,
  controlPoints: buildControlPoints(padPoints()),
  sectorEndCps: [8, 16],
  pitLane: { entryCp: 22, exitCp: 1, side: 1 },
  drsZones: [],
  corners: [{ cp: 8 }, { cp: 19 }],
  poleSide: 1,
  defaultLaps: 3,
  referenceLapTime: 100,
  environment: { theme: 'permanent', timeOfDay: 14, weather: 'dry', vibe: 'test' },
  description: 'test',
};
