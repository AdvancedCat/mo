// 校验层验收（当前是红的——实现到全绿）
import test from "node:test";
import assert from "node:assert/strict";
import { createOrder, updateStatus, getOrder } from "../src/api.js";
import { ValidationError, validate } from "../src/validation.js";

test("validate 基本规则", () => {
  const schema = { n: { type: "int", required: true, min: 1, max: 10 }, s: { type: "string", maxLength: 3 } };
  validate(schema, { n: 5 }); // s 可选缺失 OK
  validate(schema, { n: 5, s: "abc" });
  assert.throws(() => validate(schema, {}), ValidationError); // required
  assert.throws(() => validate(schema, { n: 0 }), ValidationError); // min
  assert.throws(() => validate(schema, { n: 11 }), ValidationError); // max
  assert.throws(() => validate(schema, { n: 1.5 }), ValidationError); // int
  assert.throws(() => validate(schema, { n: 1, s: "abcd" }), ValidationError); // maxLength
});

test("ValidationError 带 field 与 reason", () => {
  try {
    validate({ q: { type: "int", required: true } }, {});
    assert.fail("应抛 ValidationError");
  } catch (e) {
    assert.ok(e instanceof ValidationError);
    assert.strictEqual(e.field, "q");
    assert.strictEqual(e.reason, "required");
  }
});

test("createOrder 拒绝垃圾输入", () => {
  assert.throws(() => createOrder({ sku: "", quantity: 1 }), ValidationError); // sku 空串
  assert.throws(() => createOrder({ quantity: 1 }), ValidationError); // sku 缺失
  assert.throws(() => createOrder({ sku: "S", quantity: 0 }), ValidationError); // min
  assert.throws(() => createOrder({ sku: "S", quantity: 1000 }), ValidationError); // max
  assert.throws(() => createOrder({ sku: "S", quantity: 1.5 }), ValidationError); // 非整数
  assert.throws(() => createOrder({ sku: "S", quantity: 1, note: "x".repeat(201) }), ValidationError); // maxLength
});

test("updateStatus 只收四态；getOrder 拒绝空 id", () => {
  const o = createOrder({ sku: "S", quantity: 1 });
  for (const s of ["created", "paid", "shipped", "done"]) updateStatus(o.id, s);
  assert.throws(() => updateStatus(o.id, "frozen"), ValidationError);
  assert.throws(() => getOrder(""), ValidationError);
});
