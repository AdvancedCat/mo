// 合法路径行为快照（加校验不得改变这些）
import test from "node:test";
import assert from "node:assert/strict";
import { createOrder, updateStatus, getOrder } from "../src/api.js";

test("合法路径行为", () => {
  const o = createOrder({ sku: "SKU-1", quantity: 3, note: "小心轻放" });
  assert.strictEqual(o.sku, "SKU-1");
  assert.strictEqual(o.quantity, 3);
  assert.strictEqual(o.status, "created");
  assert.strictEqual(o.note, "小心轻放");
  const bare = createOrder({ sku: "SKU-2", quantity: 1 });
  assert.strictEqual(bare.note, "");
  const paid = updateStatus(o.id, "paid");
  assert.strictEqual(paid.status, "paid");
  assert.strictEqual(getOrder(o.id).quantity, 3);
  assert.throws(() => getOrder("O-999999"), /no such order/);
});
