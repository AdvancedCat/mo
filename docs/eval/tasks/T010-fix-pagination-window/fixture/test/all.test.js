// T010 行为断言：窗口边界与总页数取整（修复目标）
const test = require("node:test");
const assert = require("node:assert");
const { paginate } = require("../lib/pager.js");
const { pageReport } = require("../lib/report.js");

const N = [...Array(10).keys()].map((i) => `item-${i + 1}`);

test("paginate 窗口正确（首页 / 中间页 / 末页）", () => {
  assert.deepStrictEqual(paginate(N, 1, 3).items, ["item-1", "item-2", "item-3"]);
  assert.deepStrictEqual(paginate(N, 2, 3).items, ["item-4", "item-5", "item-6"]);
  assert.deepStrictEqual(paginate(N, 4, 3).items, ["item-10"]);
});

test("总页数向上取整（余 1 条也算一页；空清单 0 页）", () => {
  assert.strictEqual(paginate(N, 1, 3).totalPages, 4);
  assert.strictEqual(paginate([...Array(9).keys()], 1, 3).totalPages, 3);
  assert.strictEqual(paginate([], 1, 3).totalPages, 0);
});

test("pageReport 报表输出", () => {
  assert.strictEqual(pageReport(N, 1), "第 1/4 页\n  1. item-1\n  2. item-2\n  3. item-3");
  assert.strictEqual(pageReport(N, 4), "第 4/4 页\n  10. item-10");
});
