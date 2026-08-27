// 原有行为快照（加探针不得改变）
import test from "node:test";
import assert from "node:assert/strict";
import { run } from "../src/pipeline.js";

test("串行执行与传值", async () => {
  const out = await run(
    [
      { name: "trim", fn: (s) => s.trim() },
      { name: "upper", fn: (s) => s.toUpperCase() },
    ],
    "  hello  ",
  );
  assert.strictEqual(out, "HELLO");
});

test("空步骤表直接返回输入", async () => {
  assert.strictEqual(await run([], 42), 42);
});

test("步骤抛错原样上抛", async () => {
  await assert.rejects(
    run(
      [
        { name: "ok", fn: (x) => x },
        { name: "boom", fn: () => { throw new Error("boom"); } },
      ],
      1,
    ),
    /boom/,
  );
});
