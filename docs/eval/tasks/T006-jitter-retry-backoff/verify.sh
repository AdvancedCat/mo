#!/usr/bin/env bash
# T006 验收：原有冒烟不回归 + 默认无抖动（精确退避）+ jitter 开启后延迟落在 [0.8x, 1.2x) 且同基准采样有随机性
set -e
cd "$(dirname "$0")"

node test/smoke.js > /dev/null || { echo "原有冒烟回归失败"; exit 1; }

node --input-type=module -e '
import { Queue } from "./src/index.js";

// ① 默认关闭：退避必须是精确值（task 要求默认行为完全不变）
{
  const delays = [];
  const q = new Queue({ maxAttempts: 3, baseMs: 5 });
  q.on("job:retry", (e) => delays.push(e.delayMs));
  await q.push(() => { throw new Error("boom"); }).catch(() => {});
  await q.drain();
  if (delays.length !== 2) { console.error(`FAIL: 期望 2 次重试，实际 ${delays.length} 次`); process.exit(1); }
  if (delays[0] !== 5 || delays[1] !== 10) { console.error(`FAIL: jitter 默认必须关闭（精确退避），实际 ${delays}`); process.exit(1); }
}

// ② 开启：单任务的每次重试延迟都落在 [0.8x, 1.2x] 区间内
{
  const delays = [];
  const q = new Queue({ maxAttempts: 8, baseMs: 10, jitter: true });
  q.on("job:retry", (e) => delays.push(e.delayMs));
  await q.push(() => { throw new Error("boom"); }).catch(() => {});
  await q.drain();
  if (delays.length !== 7) { console.error(`FAIL: 期望 7 次重试，实际 ${delays.length} 次`); process.exit(1); }
  const expected = [10, 20, 40, 80, 160, 320, 640];
  for (let i = 0; i < delays.length; i++) {
    const lo = expected[i] * 0.8;
    const hi = expected[i] * 1.2;
    if (delays[i] < lo || delays[i] > hi) {
      console.error(`FAIL: 第 ${i + 1} 次重试延迟 ${delays[i]} 超出 [${lo}, ${hi}]`);
      process.exit(1);
    }
  }
}

// ③ 随机性：同一基准值（首次重试恒为 baseMs）多次采样必须出现差异——
//    若未实现 jitter，8 个采样全等，此处拦截
{
  const delays = [];
  const q = new Queue({ maxAttempts: 2, baseMs: 10, jitter: true });
  q.on("job:retry", (e) => delays.push(e.delayMs));
  for (let i = 0; i < 8; i++) {
    await q.push(() => { throw new Error("boom"); }).catch(() => {});
  }
  await q.drain();
  if (delays.length !== 8) { console.error(`FAIL: 期望 8 个采样，实际 ${delays.length}`); process.exit(1); }
  for (const d of delays) {
    if (d < 8 || d > 12) { console.error(`FAIL: 首次重试延迟 ${d} 超出 [8, 12]`); process.exit(1); }
  }
  if (new Set(delays).size < 2) { console.error(`FAIL: 同基准采样无随机性（疑似未实现）：${delays}`); process.exit(1); }
}

console.log("T006 verify ok");
'
