/**
 * 打印一条赛段自动生成的路书（开发用）：
 *   npx vite build --ssr src/sim/pacenotes.ts --outDir .tmp/notes && node .tmp/notes/pacenotes.js rally-test
 */
import { COURSES } from '../core/courses';
import { TrackSpline } from '../core/track/TrackSpline';
import { buildPacenotes } from '../race/Pacenotes';

const id = (globalThis as { process?: { argv: string[] } }).process?.argv[2] ?? 'rally-test';
const def = COURSES.find((c) => c.id === id) ?? COURSES[0];
const track = new TrackSpline(def);
const notes = buildPacenotes(track);
console.log(`${def.name} ${track.length.toFixed(0)} m · ${notes.length} 条`);
for (const n of notes) console.log(`${n.s.toFixed(0).padStart(5)} m  ${n.icon} ${n.text}${n.warn ? '  !' : ''}`);
