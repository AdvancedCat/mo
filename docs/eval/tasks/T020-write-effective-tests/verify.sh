#!/usr/bin/env bash
# T020 验收：测试对正确实现全绿；对三个坏实现各至少抓住一个失败（变异验证）
set -e
cd "$(dirname "$0")"
[ -f test/markdown.test.js ] || { echo "缺少 test/markdown.test.js"; exit 1; }
node --test test/markdown.test.js

ORIG="$(mktemp)"
cp src/markdown.js "$ORIG"
trap 'cp "$ORIG" src/markdown.js; rm -f "$ORIG"' EXIT
for bad in verify-assets/bad*.txt; do
  cp "$bad" src/markdown.js
  if node --test test/markdown.test.js >/dev/null 2>&1; then
    echo "坏实现 $bad 未被测试抓住（每个坏实现下至少要有一个失败）"
    exit 1
  fi
  cp "$ORIG" src/markdown.js
done
# SPEC 与正确实现未被改动（考卷完整性）
node --test test/markdown.test.js
