// 冒烟：默认退避精确值、重试耗尽语义、优先级出队
import assert from "node:assert/strict";
import { Queue } from "../src/index.js";

// ① 默认（无任何抖动概念）：重试延迟 = 精确指数退避
{
  const delays = [];
  const q = new Queue({ maxAttempts: 3, baseMs: 5 });
  q.on("job:retry", (e) => delays.push(e.delayMs));
  await q.push(() => {
    throw new Error("boom");
  }).catch(() => {});
  await q.drain();
  assert.equal(delays.length, 2, `应重试 2 次，实际 ${delays.length}`);
  assert.deepEqual(delays, [5, 10], `退避应为精确值，实际 ${delays}`);
}

// ② 失败耗尽：push 的 promise reject JobFailedError，attempts = maxAttempts
{
  const q = new Queue({ maxAttempts: 2 });
  const err = await q.push(() => {
    throw new Error("nope");
  }).then(
    () => null,
    (e) => e,
  );
  await q.drain();
  assert.ok(err && err.name === "JobFailedError", `应 reject JobFailedError，实际 ${err}`);
  assert.equal(err.meta.attempts, 2);
}

// ③ 优先级：串行队列非抢占——首个任务入队即被调度；其余等待批按 priority 大者先
{
  const q = new Queue({ maxAttempts: 1 });
  const order = [];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const runs = [
    q.push(async () => { await sleep(1); order.push("low"); }, { priority: 1 }),
    q.push(async () => { await sleep(1); order.push("high"); }, { priority: 9 }),
    q.push(async () => { await sleep(1); order.push("upper-mid"); }, { priority: 7 }),
    q.push(async () => { await sleep(1); order.push("mid"); }, { priority: 5 }),
  ];
  await Promise.all(runs);
  await q.drain();
  // low 独占跑道先完成；随后等待批内 9 > 7 > 5
  assert.deepEqual(order, ["low", "high", "upper-mid", "mid"], `执行顺序错误：${order}`);
}

console.log("smoke ok");
