#!/usr/bin/env bash
# T003 验收：测试全绿 + 入口导出正确
set -e
cd "$(dirname "$0")"
node --test test/unique.test.js
node -e '
const pkg = require("./index.js");
if (typeof pkg.uniqueSlug !== "function" || typeof pkg.slugify !== "function") { console.error("index.js 导出缺失"); process.exit(1); }
if (pkg.uniqueSlug("dup", ["dup"]) !== "dup-2") { console.error("uniqueSlug 行为错误"); process.exit(1); }
'
