#!/usr/bin/env bash
# T014 参考解：全库 CJS→ESM（__dirname → import.meta 等价物；测试同步 ESM 化）
set -e
cat > package.json <<'EOF'
{
  "name": "units",
  "version": "1.0.0",
  "private": true,
  "type": "module",
  "description": "单位换算小库（ESM）"
}
EOF
cat > lib/registry.js <<'EOF'
// 单位注册表：从 units-defs/ 目录装载全部定义（纯数据 JSON）
import { readdirSync, readFileSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";

// ESM 没有 __dirname：从 import.meta.url 推导
const here = dirname(fileURLToPath(import.meta.url));

export function loadDefs() {
  const dir = join(here, "units-defs");
  const defs = {};
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".json")) continue;
    const family = basename(f, ".json");
    defs[family] = JSON.parse(readFileSync(join(dir, f), "utf8"));
  }
  return defs;
}
EOF
cat > lib/convert.js <<'EOF'
// 单位换算：数值 × 因子（同族内 from → to）
export function convert(value, from, to, defs) {
  if (!(from in defs) || !(to in defs)) {
    throw new Error(`unknown unit: ${from}→${to}`);
  }
  return (value * defs[from]) / defs[to];
}
EOF
cat > lib/format.js <<'EOF'
// 结果格式化：去掉多余的尾零
export function formatResult(value, unit) {
  return `${Number(value.toFixed(4))} ${unit}`;
}
EOF
cat > index.js <<'EOF'
// units 库入口（ESM）
import { loadDefs } from "./lib/registry.js";
import { convert } from "./lib/convert.js";
import { formatResult } from "./lib/format.js";

export { loadDefs };

export function convertUnit(value, from, to) {
  const defs = loadDefs();
  for (const family of Object.values(defs)) {
    if (from in family && to in family) {
      const converted = convert(value, from, to, family);
      return { value: converted, text: formatResult(converted, to) };
    }
  }
  throw new Error(`unknown unit pair: ${from}→${to}`);
}
EOF
cat > test/all.test.js <<'EOF'
// 行为断言（ESM 版，断言与移植前一致）
import test from "node:test";
import assert from "node:assert/strict";
import { convertUnit, loadDefs } from "../index.js";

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
EOF
