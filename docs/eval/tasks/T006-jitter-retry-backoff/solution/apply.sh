#!/usr/bin/env bash
# T006 参考解：jitter 选项从 Queue 透传进 backoffOptions，抖动统一在 computeDelay 应用
# （所有等待时长的单一出处——delayFor → computeDelay 链路其余零改动）
set -e
cat > src/policies/backoff.js <<'EOF'
// 指数退避：第 n 次重试等待 baseMs * 2^(n-1)，封顶 capMs。
// 所有等待时间的最终出处——改退避行为只应改这里。
export const DEFAULT_BASE_MS = 10;
export const DEFAULT_CAP_MS = 5000;

export function computeDelay(attempt, { baseMs = DEFAULT_BASE_MS, capMs = DEFAULT_CAP_MS, jitter = false } = {}) {
  const exponent = Math.max(0, attempt - 1);
  const raw = Math.min(baseMs * 2 ** exponent, capMs);
  if (!jitter) return raw;
  // [0.8, 1.2) 随机系数，每次调用独立采样
  return raw * (0.8 + Math.random() * 0.4);
}
EOF
python3 - <<'PY'
import pathlib
p = pathlib.Path("src/queue.js")
s = p.read_text()
s = s.replace(
    "constructor({ maxAttempts, baseMs, capMs, usePriority = true, store } = {}) {",
    "constructor({ maxAttempts, baseMs, capMs, jitter, usePriority = true, store } = {}) {",
)
s = s.replace(
    "      ...(capMs !== undefined && { capMs }),",
    "      ...(capMs !== undefined && { capMs }),\n      ...(jitter !== undefined && { jitter }),",
)
p.write_text(s)
PY
