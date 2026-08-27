// 行为快照（注意：测试对函数的引用不构成「消费」——口径见任务描述）
const test = require("node:test");
const { ellipsize } = require("../lib/text.js");

test("ellipsize 行为（仅钉死行为，不代表它是活导出）", () => {
  if (ellipsize("abcdef", 4) !== "abc…") throw new Error("unexpected");
});
