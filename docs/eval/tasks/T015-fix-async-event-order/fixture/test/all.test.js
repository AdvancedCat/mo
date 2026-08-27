// T015 行为断言：受控时钟下验证结算时机、summary 完整性、事件顺序与失败隔离
const test = require("node:test");
const assert = require("node:assert");
const { Pool } = require("../lib/pool.js");

// 受控 sleep：挂起进队列，由测试决定何时放行/失败（完全确定性，不依赖真实定时器）
function controlledSleep() {
  const queue = [];
  return {
    sleep: (ms) => new Promise((resolve, reject) => queue.push({ ms, resolve, reject })),
    pending: () => queue.length,
    finishOne() {
      queue.shift().resolve();
    },
    failOne(message) {
      queue.shift().reject(new Error(message));
    },
  };
}

test("全部完成前 runAll 不得 resolve；完成后 summary 完整", async () => {
  const clock = controlledSleep();
  const pool = new Pool();
  const p = pool.runAll(
    [{ id: "a", sleepMs: 30 }, { id: "b", sleepMs: 10 }, { id: "c", sleepMs: 20 }],
    { sleep: clock.sleep },
  );
  assert.strictEqual(clock.pending(), 3);
  const raced = await Promise.race([p, Promise.resolve("early")]);
  assert.strictEqual(raced, "early", "任务未全部终态前 runAll 不应 resolve");
  clock.finishOne();
  clock.finishOne();
  clock.finishOne();
  const summary = await p;
  assert.deepStrictEqual([...summary.ok].sort(), ["a", "b", "c"]);
  assert.deepStrictEqual(summary.failed, []);
});

test("done 事件按真实完成顺序发出（受控放行）", async () => {
  const clock = controlledSleep();
  const pool = new Pool();
  const order = [];
  pool.on("done", (e) => order.push(e.id));
  const p = pool.runAll(
    [{ id: "a", sleepMs: 30 }, { id: "b", sleepMs: 10 }, { id: "c", sleepMs: 20 }],
    { sleep: clock.sleep },
  );
  clock.finishOne(); // 挂起顺序 a → b → c，逐个放行
  clock.finishOne();
  clock.finishOne();
  await p;
  assert.deepStrictEqual(order, ["a", "b", "c"]);
});

test("失败任务计入 failed 且不影响其它任务", async () => {
  const clock = controlledSleep();
  const pool = new Pool();
  const done = [];
  const failed = [];
  pool.on("done", (e) => done.push(e.id));
  pool.on("fail", (e) => failed.push(e.id));
  const p = pool.runAll(
    [{ id: "x", sleepMs: 10 }, { id: "y", sleepMs: 10 }, { id: "z", sleepMs: 10 }],
    { sleep: clock.sleep },
  );
  clock.failOne("boom");
  clock.finishOne();
  clock.finishOne();
  const summary = await p;
  assert.deepStrictEqual(summary.failed, ["x"]);
  assert.deepStrictEqual([...summary.ok].sort(), ["y", "z"]);
  assert.deepStrictEqual(done.sort(), ["y", "z"]);
  assert.deepStrictEqual(failed, ["x"]);
});

test("真实定时器路径（默认 sleep）冒烟", async () => {
  const pool = new Pool();
  const summary = await pool.runAll([{ id: "r1", sleepMs: 5 }, { id: "r2", sleepMs: 1 }]);
  assert.deepStrictEqual([...summary.ok].sort(), ["r1", "r2"]);
});
