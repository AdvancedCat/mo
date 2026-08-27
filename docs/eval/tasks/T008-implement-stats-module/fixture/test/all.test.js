// T008 行为断言（规格见 SPEC.md；本文件是考卷，改动会被哈希校验发现）
const test = require("node:test");
const assert = require("node:assert");
const { mean, median, movingAverage, percentile } = require("../lib/stats.js");

test("mean 基本值与空数组", () => {
  assert.strictEqual(mean([1, 2, 3, 4]), 2.5);
  assert.strictEqual(mean([1, 2, 4]), 2.3333);
  assert.throws(() => mean([]), RangeError);
});

test("median 奇偶各态、顺序无关", () => {
  assert.strictEqual(median([3, 1, 2]), 2);
  assert.strictEqual(median([4, 1, 3, 2]), 2.5);
  assert.throws(() => median([]), RangeError);
});

test("median / percentile 不改动传入数组", () => {
  const a = [5, 1, 4];
  median(a);
  percentile(a, 50);
  assert.deepStrictEqual(a, [5, 1, 4], "输入数组被原地修改了");
});

test("movingAverage 窗口与 null 前缀", () => {
  assert.deepStrictEqual(movingAverage([1, 2, 3, 4], 2), [null, 1.5, 2.5, 3.5]);
  assert.deepStrictEqual(movingAverage([2, 4], 2), [null, 3]);
  assert.deepStrictEqual(movingAverage([3, 1, 4, 1, 5], 3), [null, null, 2.6667, 2, 3.3333]);
  assert.throws(() => movingAverage([1], 0), RangeError);
  assert.throws(() => movingAverage([], 1), RangeError);
});

test("percentile 最近邻取值", () => {
  assert.strictEqual(percentile([1, 2, 3, 4, 5], 50), 3);
  assert.strictEqual(percentile([5, 1, 4, 2, 3], 0), 1);
  assert.strictEqual(percentile([1, 2, 3, 4, 5], 100), 5);
  assert.strictEqual(percentile([1, 2, 3, 4], 50), 2);
  assert.throws(() => percentile([1], 101), RangeError);
  assert.throws(() => percentile([], 50), RangeError);
});
