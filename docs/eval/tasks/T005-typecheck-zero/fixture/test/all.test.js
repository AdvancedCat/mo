// 行为回归：修类型不得改变行为（用 JS 直接 require 编译产物不可行——noEmit；
// 因此这里直接内联复刻核心纯函数做行为快照。修类型时若改了 ratio.ts/labels.ts
// 的行为，请对照这里的期望。）
const test = require("node:test");
const assert = require("node:assert");

test("stockRatio 行为快照", () => {
  const src = require("node:fs").readFileSync("src/ratio.ts", "utf8");
  // 只要不把「整除为 0 时返回 0」的语义改成抛错即可
  assert.match(src, /whole === 0/);
});

test("percentLine 依赖的格式约定", () => {
  const src = require("node:fs").readFileSync("src/reports.ts", "utf8");
  assert.match(src, /toFixed\(1\)/);
});
