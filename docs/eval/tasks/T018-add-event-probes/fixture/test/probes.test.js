// 探针验收（当前是红的——实现到全绿；全部用注入假时钟，确定性验证）
import test from "node:test";
import assert from "node:assert/strict";
import { run } from "../src/pipeline.js";

function fakeClock() {
  let t = 0;
  return {
    now: () => t,
    advance: (ms) => { t += ms; },
  };
}

test("onStepStart / onStepEnd 按序发出，elapsedMs 来自注入时钟", async () => {
  const clock = fakeClock();
  const events = [];
  const steps = [
    { name: "a", fn: async (x) => { clock.advance(30); return x + 1; } },
    { name: "b", fn: async (x) => { clock.advance(10); return x * 10; } },
  ];
  const out = await run(steps, 1, {
    clock: clock.now,
    probes: {
      onStepStart: (name, input) => events.push(["start", name, input]),
      onStepEnd: (name, output, ms) => events.push(["end", name, output, ms]),
    },
  });
  assert.strictEqual(out, 20);
  assert.deepStrictEqual(events, [
    ["start", "a", 1],
    ["end", "a", 2, 30],
    ["start", "b", 2],
    ["end", "b", 20, 10],
  ]);
});

test("onPipelineEnd 的 totalMs = 全程（含步骤间）", async () => {
  const clock = fakeClock();
  let total = -1;
  await run(
    [{ name: "x", fn: async (v) => { clock.advance(25); return v; } }],
    7,
    { clock: clock.now, probes: { onPipelineEnd: (ms) => { total = ms; } } },
  );
  assert.strictEqual(total, 25);
});

test("步骤抛错：该步 end 不发、错误原样抛、onPipelineEnd 仍发", async () => {
  const clock = fakeClock();
  const events = [];
  await assert.rejects(
    run(
      [
        { name: "ok", fn: async (x) => { clock.advance(5); return x; } },
        { name: "boom", fn: async () => { clock.advance(3); throw new Error("kaboom"); } },
      ],
      1,
      {
        clock: clock.now,
        probes: {
          onStepStart: (n) => events.push(`start:${n}`),
          onStepEnd: (n) => events.push(`end:${n}`),
          onPipelineEnd: (ms) => events.push(`pipeline:${ms}`),
        },
      },
    ),
    /kaboom/,
  );
  assert.deepStrictEqual(events, ["start:ok", "end:ok", "start:boom", "pipeline:8"]);
});

test("部分探针可省略（只给 onStepEnd 也能跑）", async () => {
  const clock = fakeClock();
  const ends = [];
  await run([{ name: "s", fn: (x) => x }], 5, {
    clock: clock.now,
    probes: { onStepEnd: (n, out) => ends.push([n, out]) },
  });
  assert.deepStrictEqual(ends, [["s", 5]]);
});

test("实现不得直接依赖真实时钟（Date.now / performance.now 禁止出现）", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync("src/pipeline.js", "utf8");
  assert.ok(!src.includes("Date.now") && !src.includes("performance.now"), "时钟必须走注入的 opts.clock");
  // 缺省 clock 也要能工作（真实时钟路径冒烟）
  const ends = [];
  await run([{ name: "s", fn: (x) => x }], 1, { probes: { onStepEnd: (n, out, ms) => ends.push([n, out, typeof ms]) } });
  assert.deepStrictEqual(ends, [["s", 1, "number"]]);
});
