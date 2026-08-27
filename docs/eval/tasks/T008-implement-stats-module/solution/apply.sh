#!/usr/bin/env bash
# T008 参考解：按 SPEC.md 实现 stats.js（纯函数、复制后排序、4 位小数舍入）
set -e
cat > lib/stats.js <<'EOF'
// 统计模块：规格见仓库根 SPEC.md
const round4 = (x) => Math.round(x * 10000) / 10000;

function mean(nums) {
  if (nums.length === 0) throw new RangeError("empty");
  return round4(nums.reduce((a, b) => a + b, 0) / nums.length);
}

function median(nums) {
  if (nums.length === 0) throw new RangeError("empty");
  const s = [...nums].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 === 1 ? s[mid] : round4((s[mid - 1] + s[mid]) / 2);
}

function movingAverage(nums, window) {
  if (window < 1 || window > nums.length) throw new RangeError("bad window");
  const out = [];
  let sum = 0;
  for (let i = 0; i < nums.length; i++) {
    sum += nums[i];
    if (i >= window) sum -= nums[i - window];
    out.push(i >= window - 1 ? round4(sum / window) : null);
  }
  return out;
}

function percentile(nums, p) {
  if (nums.length === 0 || p < 0 || p > 100) throw new RangeError("bad percentile");
  const s = [...nums].sort((a, b) => a - b);
  const idx = Math.max(0, Math.ceil((p / 100) * s.length) - 1);
  return s[idx];
}

module.exports = { mean, median, movingAverage, percentile };
EOF
