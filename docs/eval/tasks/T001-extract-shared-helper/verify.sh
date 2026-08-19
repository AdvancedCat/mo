#!/usr/bin/env bash
# T001 验收：重构后测试全绿，且对外 API 保持
set -e
cd "$(dirname "$0")"
node --test test/all.test.js
node -e '
const prices = require("./lib/prices.js");
const invoice = require("./lib/invoice.js");
if (typeof prices.priceLine !== "function") { console.error("prices.priceLine 缺失"); process.exit(1); }
if (typeof invoice.invoiceTotal !== "function") { console.error("invoice.invoiceTotal 缺失"); process.exit(1); }
'
