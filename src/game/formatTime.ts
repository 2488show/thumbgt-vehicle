/** 计时显示 m:ss.cc（原在 Hud.ts；报告 9 单独放出来，车库界面不必为它加载整个 Hud）。 */
export const formatTime = (t: number): string => {
  if (!(t > 0) || !Number.isFinite(t)) return '-:--.--';
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s < 10 ? '0' : ''}${s.toFixed(2)}`;
};
