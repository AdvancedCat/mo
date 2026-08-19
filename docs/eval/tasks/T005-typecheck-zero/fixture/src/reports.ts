// 报表
import { stockRatio } from "./ratio.js";

export function percentLine(part: number, whole: number): string {
  const ratio = stockRatio(part, whole);
  const percentText: number = (ratio * 100).toFixed(1);
  return `占比 ${percentText}%`;
}
