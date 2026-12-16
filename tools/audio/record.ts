/**
 * Records what the sound would read from the player's car on a real run: the headless race (real physics, the AI
 * driving the player's car) on the rally test loop 秋林砂石 (blind crest, whoops, washboard, a kicker), one SoundFrame
 * every 1/60 s, as the game's Sound.update would see it. The physics is untouched: VehiclePhysics.step is wrapped
 * here, after the fact.
 *
 *   npx vite build --ssr tools/audio/record.ts --outDir .tmp/audio-rec && node .tmp/audio-rec/record.js [car=jifeng] [seconds=150]
 *   → .tmp/audio/rec-<car>.json   (then: node tools/audio/render.mjs --rec <car>)
 */
import fs from 'node:fs';
import path from 'node:path';
import { VehiclePhysics } from '../../src/physics/VehiclePhysics';
import { runRace } from '../../src/sim/race';
import { frameOf, type SoundFrame } from '../../src/game/Sound';
import { DRIVERS, TEAM_BY_ID } from '../../src/core/teams';
import type { World } from '../../src/core/types';

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.split('=') as [string, string]));
const carId = args.car ?? 'jifeng';
const seconds = Number(args.seconds ?? 150);
const frames: SoundFrame[] = [];
const where: { t: number; s: number; air: boolean }[] = [];
let steps = 0;
const orig = VehiclePhysics.prototype.step;
VehiclePhysics.prototype.step = function (this: VehiclePhysics, world: World, dt: number): void {
  orig.call(this, world, dt);
  // The physics runs at 120 Hz; the game draws (and the sound reads) at about 60.
  if (steps++ % 2 === 0) {
    const me = world.cars[world.playerCarId];
    frames.push(frameOf(me));
    where.push({ t: world.time, s: Math.round(me.track.s), air: me.chassis.airborne });
  }
};
const driver = DRIVERS.find((d) => TEAM_BY_ID[d.teamId].carId === carId) ?? DRIVERS[0];
runRace({ circuitId: 'rally-test', laps: 1, player: 'ai', playerDriverId: driver.id, aiCount: 0, difficulty: 0.9, sessionType: 'practice', maxSeconds: seconds });
const out = path.resolve('.tmp/audio');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, `rec-${carId}.json`), JSON.stringify({ car: carId, fps: 60, frames, where }));
console.log(`recorded ${frames.length} frames (${(frames.length / 60).toFixed(1)} s) of ${carId} → ${path.join(out, `rec-${carId}.json`)}`);
