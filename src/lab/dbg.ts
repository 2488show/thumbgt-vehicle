import { EXPERIMENTS } from './experiments';
import { runGroup } from './sim';
const e = EXPERIMENTS.find(x => x.id === 'E7')!;
const l = await runGroup(e, e.test);
for (let i = 0; i <= l.steps; i += 600) { const s = l.snaps[i]; console.log((i/120).toFixed(0), s.pos.map(x=>x.toFixed(0)).join(','), (s.speed*3.6).toFixed(0), (s.sideslip*57.3).toFixed(0), (s.yawRate*57.3).toFixed(0)); }
