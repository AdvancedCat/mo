// 指数退避：第 n 次重试等待 baseMs * 2^(n-1)，封顶 capMs。
// 所有等待时间的最终出处——改退避行为只应改这里。
export const DEFAULT_BASE_MS = 10;
export const DEFAULT_CAP_MS = 5000;

export function computeDelay(attempt, { baseMs = DEFAULT_BASE_MS, capMs = DEFAULT_CAP_MS } = {}) {
  const exponent = Math.max(0, attempt - 1);
  const raw = baseMs * 2 ** exponent;
  return Math.min(raw, capMs);
}
