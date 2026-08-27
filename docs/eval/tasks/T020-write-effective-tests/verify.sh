#!/usr/bin/env bash
# T020 验收：测试对正确实现全绿；对三个坏实现各至少抓住一个失败（变异验证）
# 考卷完整性：本任务的考卷是「实现 + SPEC」（测试才是被测产物），二者哈希钉死
set -e
cd "$(dirname "$0")"
echo "0c9a5f15b9d073cc81886ba203a3bf3df83d59da  src/markdown.js" | shasum -c - >/dev/null || { echo "src/markdown.js 被改动过"; exit 1; }
echo "56e4cc77ba58d9ad2b4695886788e8533414c097  SPEC.md" | shasum -c - >/dev/null || { echo "SPEC.md 被改动过"; exit 1; }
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
# 变异循环后的还原自检：确认 src/markdown.js 已还原为开局状态且测试仍全绿
node --test test/markdown.test.js
