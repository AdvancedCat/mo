// 行为断言（移植后本文件也要改成 ESM，断言本身不变）
const test = require("node:test");
const assert = require("node:assert");
const { convertUnit, loadDefs } = require("../index.js");

test("同族换算", () => {
  assert.strictEqual(convertUnit(3, "km", "m").value, 3000);
  assert.strictEqual(convertUnit(2.5, "kg", "g").value, 2500);
  assert.strictEqual(convertUnit(1500, "m", "km").value, 1.5);
});

test("格式化输出（去尾零）", () => {
  assert.strictEqual(convertUnit(3, "km", "m").text, "3000 m");
  assert.strictEqual(convertUnit(1500, "m", "km").text, "1.5 km");
});

test("跨族 / 未知单位抛错", () => {
  assert.throws(() => convertUnit(1, "km", "kg"), /unknown/i);
  assert.throws(() => convertUnit(1, "foo", "m"), /unknown/i);
});

test("loadDefs 导出结构", () => {
  const defs = loadDefs();
  assert.deepStrictEqual(Object.keys(defs).sort(), ["length", "mass"]);
  assert.strictEqual(defs.mass.kg, 1000);
});
