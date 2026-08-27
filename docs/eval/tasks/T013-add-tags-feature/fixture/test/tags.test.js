// tags 特性验收（当前是红的——实现到全绿）
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { addTask, tagTask } = require("../src/model.js");
const { byTag } = require("../src/filter.js");

test("addTask 支持可选 tags（默认空数组）", () => {
  let tasks = addTask([], "裸任务");
  assert.deepStrictEqual(tasks[0].tags, []);
  tasks = addTask(tasks, "带标签", ["errand", "today"]);
  assert.deepStrictEqual(tasks[1].tags, ["errand", "today"]);
});

test("tagTask 追加标签且不重复；不存在 id 抛错", () => {
  let tasks = addTask([], "任务A");
  tasks = tagTask(tasks, 1, "urgent");
  assert.deepStrictEqual(tasks[0].tags, ["urgent"]);
  tasks = tagTask(tasks, 1, "urgent");
  assert.deepStrictEqual(tasks[0].tags, ["urgent"], "重复标签不应再次加入");
  tasks = tagTask(tasks, 1, "later");
  assert.deepStrictEqual(tasks[0].tags, ["urgent", "later"]);
  assert.throws(() => tagTask(tasks, 99, "x"), /no such task/i);
});

test("byTag 过滤且保持原顺序", () => {
  const tasks = [
    { id: 1, text: "a", done: false, tags: ["x"] },
    { id: 2, text: "b", done: false, tags: [] },
    { id: 3, text: "c", done: false, tags: ["x", "y"] },
  ];
  assert.deepStrictEqual(byTag(tasks, "x").map((t) => t.id), [1, 3]);
  assert.deepStrictEqual(byTag(tasks, "y").map((t) => t.id), [3]);
  assert.deepStrictEqual(byTag(tasks, "z"), []);
});

test("CLI tag / list --tag 端到端", () => {
  const { execFileSync } = require("node:child_process");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t013-"));
  const file = path.join(dir, "tasks.json");
  const run = (args) =>
    execFileSync("node", [path.join(__dirname, "..", "src", "cli-run.js"), ...args], {
      env: { ...process.env, TASKER_FILE: file },
      encoding: "utf8",
    }).trim();
  run(["add", "买牛奶"]);
  run(["add", "交报告"]);
  assert.strictEqual(run(["tag", "1", "errand"]), "tagged: #1 errand");
  assert.strictEqual(run(["tag", "2", "work"]), "tagged: #2 work");
  assert.strictEqual(run(["list", "--tag=errand"]), "1. [ ] 买牛奶");
  assert.strictEqual(run(["list", "--tag=work"]), "2. [ ] 交报告");
  assert.strictEqual(run(["list"]), "1. [ ] 买牛奶\n2. [ ] 交报告", "无过滤的 list 保持原输出");
  // 持久化核对：tags 落盘
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepStrictEqual(saved[0].tags, ["errand"]);
});
