export interface LabInput { steer: number; throttle: number; brake: number; handbrake?: number } // steer -1..1，+ 为向左
export interface WheelSnap { pos: [number, number, number]; load: number; fx: number; fy: number; slip: number; contact: boolean; locked: boolean } // 力单位 N，fx 纵向 fy 侧向（轮胎坐标）
export interface CarSnap { t: number; pos: [number, number, number]; quat: [number, number, number, number]; vel: [number, number, number]; speed: number; yawRate: number; sideslip: number; latG: number; lonG: number; wheels: WheelSnap[] }
export interface LabRunner { readonly name: string; reset(start: { pos: [number, number, number]; yaw: number; speed: number }): void; step(input: LabInput, dt: number): void; snap(): CarSnap; dispose(): void }
