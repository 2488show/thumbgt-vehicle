/**
 * 画质档：所有视觉包共用的一个开关（渲染管线包负责实现自动降档，其他包只读）。
 *
 * - 'high'：桌面 / 新旗舰手机，全部效果打开；
 * - 'mid' ：主流手机，默认档；
 * - 'low' ：旧手机，关阴影、减半植被、关光柱等。
 *
 * 用法：import { visQuality, onQualityChange } from './vis/quality';
 *   const n = visQuality() === 'low' ? 400 : 1200;
 * 场景是在开局时搭好的，所以大多数包只在搭场景时读一次即可；需要实时切换的（后期、阴影）用 onQualityChange。
 */
export type VisQuality = 'high' | 'mid' | 'low';

let current: VisQuality = 'high';
const listeners = new Set<(q: VisQuality) => void>();

export const visQuality = (): VisQuality => current;

/** 0..1 的密度系数：high 1，mid 0.7，low 0.4。给植被、碎石、物品数量乘用。 */
export const visDensity = (): number => (current === 'high' ? 1 : current === 'mid' ? 0.7 : 0.4);

export const setVisQuality = (q: VisQuality): void => {
  if (q === current) return;
  current = q;
  for (const f of listeners) f(q);
};

export const onQualityChange = (f: (q: VisQuality) => void): (() => void) => {
  listeners.add(f);
  return () => listeners.delete(f);
};
