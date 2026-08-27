// T009 端到端快照：重构前后 CLI 输出必须一字不差（子进程真实跑 index.js）
const test = require("node:test");
const assert = require("node:assert");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");

function run(args, todoFile) {
  return execFileSync("node", [path.join(ROOT, "index.js"), ...args], {
    env: { ...process.env, TODO_FILE: todoFile },
    encoding: "utf8",
  }).trim();
}

test("四命令端到端输出不变", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t009-"));
  const file = path.join(dir, "todos.json");
  assert.strictEqual(run(["add", "买牛奶"], file), "added: #1 买牛奶");
  assert.strictEqual(run(["add", "遛狗"], file), "added: #2 遛狗");
  assert.strictEqual(run(["list"], file), "1. [ ] 买牛奶\n2. [ ] 遛狗");
  assert.strictEqual(run(["done", "1"], file), "done: #1");
  assert.strictEqual(run(["list"], file), "1. [x] 买牛奶\n2. [ ] 遛狗");
  assert.strictEqual(run(["rm", "2"], file), "removed: 遛狗");
  assert.strictEqual(run(["list"], file), "1. [x] 买牛奶");
  assert.strictEqual(run(["done", "9"], file), "no such todo");
  assert.strictEqual(run(["frobnicate"], file), "unknown command: frobnicate");
});

test("空清单输出", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t009-"));
  assert.strictEqual(run(["list"], path.join(dir, "todos.json")), "(empty)");
});
