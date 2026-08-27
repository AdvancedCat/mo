// v1 文件加载快照（升级兼容层不得改变这些字段值）
import test from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.js";

test("v1 文件加载（字段级快照）", () => {
  const c = loadConfig("data/config.v1.json");
  assert.strictEqual(c.theme, "dark");
  assert.strictEqual(c.fontSize, 14);
  assert.strictEqual(c.showLineNumbers, true);
});
