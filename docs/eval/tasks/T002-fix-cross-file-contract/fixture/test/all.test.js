const test = require("node:test");
const assert = require("node:assert");

const { cartTotal } = require("../lib/cart.js");
const { summary } = require("../lib/report.js");

const ITEMS = [
  { name: "apple", cents: 300 },
  { name: "bread", cents: 950 },
];

test("cartTotal 返回分为单位的数字", () => {
  assert.strictEqual(cartTotal(ITEMS), 1250);
  assert.strictEqual(cartTotal([]), 0);
});

test("summary 输出固定格式且不抛错", () => {
  assert.strictEqual(summary(ITEMS), "2 items, total 1250");
  assert.strictEqual(summary([]), "0 items, total 0");
});
