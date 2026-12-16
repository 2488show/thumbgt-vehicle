/**
 * 对手（工作包甲）：每辆 AI 车一个 ThumbDriver，开的是和玩家同一套手感模型（AI_ASSISTS）。
 * 赛车线（RacingLine）仍按赛道算一次，给对手走线用，也作为 world.racingLine 给回归脚本量偏线。
 */
import { clamp } from '../core/math';
import type { DriverInput, IAIDrivers, RacingLinePoint, World } from '../core/types';
import { createDefaultInput } from '../core/world';
import { specOf } from '../core/cars';
import { RacingLine } from './RacingLine';
import { ThumbDriver, skillFor } from './ThumbDriver';
import { configureVehicleModel } from './VehicleModel';

export class AIDrivers implements IAIDrivers {
  private drivers: (ThumbDriver | undefined)[] = [];
  private aiIds: number[] = [];
  private difficulty = 0.62;
  private readonly fallback: DriverInput = createDefaultInput();

  createSession(world: World, aiCarIds: number[]): RacingLinePoint[] {
    const specs = [...new Set(world.cars.map((c) => specOf(world.teamById[c.teamId]?.carId)))];
    configureVehicleModel(specs);
    const line = new RacingLine(world.track);
    this.difficulty = clamp(world.config.aiDifficulty, 0, 1);
    this.drivers = new Array(Math.max(world.cars.length, 1));
    this.aiIds = aiCarIds.slice();
    for (const id of this.aiIds) this.drivers[id] = new ThumbDriver(id, this.difficulty);
    return line.points;
  }

  update(world: World, dt: number): void {
    for (const id of this.aiIds) this.drivers[id]?.drive(world, dt);
  }

  getInput(carId: number): DriverInput {
    return this.drivers[carId]?.input ?? this.fallback;
  }

  /** Drives any car on demand (autopilot). There is no pit lane in this game: 'pit-lane' drives like 'race'. */
  computeInput(carId: number, world: World, dt: number): DriverInput {
    let d = this.drivers[carId];
    if (!d) {
      d = new ThumbDriver(carId, this.difficulty);
      this.drivers[carId] = d;
    }
    d.drive(world, dt);
    return d.input;
  }

  setDifficulty(d: number): void {
    this.difficulty = clamp(d, 0, 1);
    for (const dr of this.drivers) if (dr) dr.skill = skillFor(this.difficulty);
  }

  dispose(): void {
    this.drivers = [];
    this.aiIds = [];
  }
}
