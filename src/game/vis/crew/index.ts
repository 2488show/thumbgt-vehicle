/**
 * ② 人 包的出口。
 *
 * - `seatedCrewKit(key, opts)`：车外看到的车手和领航员（CarMesh 的 person 调它）。
 *   用法见 CarMesh.ts 里的 person：每个人调一次 `kit.add(x, driver)`，crew 网格建好后 `kit.bind(mesh)`。
 *   两人约 4.2k 三角形，与车内饰共用 CarMesh 的 crew 网格（一次绘制），动作用变形目标。
 * - `CockpitArms`：车内视角的双臂和手套（CockpitRig 调它），见 arms.ts。
 * - `buildStandingFigure(opts)`：站着的低面数工作人员 / 观众，给物品包放在起终点、跳台旁，见 standing.ts。
 */
export { seatedCrewKit, SeatedCrewKit, crewPalette, type SeatedCrewOpts, type CrewFrame } from './seated';
