const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { priceLine, formatCents: fromPrices } = require("../lib/prices.js");
const { invoiceTotal, formatCents: fromInvoice } = require("../lib/invoice.js");
const { formatCents: fromFormat } = require("../lib/format.js");

test("formatCents 行为正确（负数、个位分、进位）", () => {
  assert.strictEqual(fromFormat(1250), "12.50");
  assert.strictEqual(fromFormat(5), "0.05");
  assert.strictEqual(fromFormat(-305), "-3.05");
  // 三处导出必须等价
  assert.strictEqual(fromPrices(1250), fromFormat(1250));
  assert.strictEqual(fromInvoice(1250), fromFormat(1250));
});

test("priceLine / invoiceTotal 行为不变", () => {
  assert.strictEqual(priceLine({ name: "咖啡", cents: 1500 }), "咖啡: 15.00");
  assert.strictEqual(invoiceTotal([{ cents: 100 }, { cents: 250 }]), "3.50");
});

test("重构结构：prices.js 与 invoice.js 不再各自实现 formatCents", () => {
  const root = path.join(__dirname, "..");
  for (const file of ["lib/prices.js", "lib/invoice.js"]) {
    const src = fs.readFileSync(path.join(root, file), "utf8");
    assert.ok(!src.includes("function formatCents"), `${file} 仍包含 formatCents 的本地实现`);
    assert.ok(src.includes('require("./format.js")') || src.includes("require('./format.js')"), `${file} 未从 lib/format.js 引入`);
  }
});
