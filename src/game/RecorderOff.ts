/** 小工具版里替换 Recorder.ts 的空壳（vite --mode minitool 的别名）：容器不许下载文件，真机录制只在网页版用。 */
export class Recorder {
  last: null = null;
  start(..._a: unknown[]): void {}
  frame(..._a: unknown[]): void {}
  finish(..._a: unknown[]): void {}
}
