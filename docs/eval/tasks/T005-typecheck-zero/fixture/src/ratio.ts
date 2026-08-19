// 库存占比
export function stockRatio(part: number, whole: number): number {
  if (whole === 0) {
    return null;
  }
  return part / whole;
}
