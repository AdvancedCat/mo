// 原有行为快照（tags 特性不得破坏这些）
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { addTask, completeTask } = require("../src/model.js");
const { byStatus, byText } = require("../src/filter.js");

test("model 原有行为", () => {
  let tasks = [];
  tasks = addTask(tasks, "买牛奶");
  tasks = addTask(tasks, "遛狗");
  assert.deepStrictEqual(tasks.map((t) => t.id), [1, 2]);
  assert.deepStrictEqual(tasks.map((t) => t.done), [false, false]);
  tasks = completeTask(tasks, 1);
  assert.deepStrictEqual(tasks.map((t) => t.done), [true, false]);
});

test("filter 原有行为", () => {
  const tasks = [
    { id: 1, text: "买牛奶", done: true },
    { id: 2, text: "遛狗", done: false },
  ];
  assert.deepStrictEqual(byStatus(tasks, false).map((t) => t.id), [2]);
  assert.deepStrictEqual(byText(tasks, "牛").map((t) => t.id), [1]);
});

test("CLI 原有命令输出（端到端）", () => {
  const { execFileSync } = require("node:child_process");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t013-"));
  const file = path.join(dir, "tasks.json");
  const run = (args) =>
    execFileSync("node", [path.join(__dirname, "..", "src", "cli-run.js"), ...args], {
      env: { ...process.env, TASKER_FILE: file },
      encoding: "utf8",
    }).trim();
  assert.strictEqual(run(["add", "买牛奶"]), "added: #1 买牛奶");
  assert.strictEqual(run(["list"]), "1. [ ] 买牛奶");
  assert.strictEqual(run(["done", "1"]), "done: #1");
  assert.strictEqual(run(["search", "牛"]), "1. [x] 买牛奶");
});
