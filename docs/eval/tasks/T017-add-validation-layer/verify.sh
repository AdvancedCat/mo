#!/usr/bin/env bash
# T017 验收：合法行为不回归 + 校验测试全绿 + validation.js 就位
set -e
cd "$(dirname "$0")"
node --test test/all.test.js
node --test test/validation.test.js
[ -f src/validation.js ] || { echo "缺少 src/validation.js"; exit 1; }
grep -q "ValidationError" src/validation.js
grep -q "validate" src/api.js || { echo "api.js 未接入校验"; exit 1; }
