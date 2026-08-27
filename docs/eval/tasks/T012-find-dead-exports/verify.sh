#!/usr/bin/env bash
# T012 验收：ANSWER.md 的死导出集合与事实精确一致（多找/少找/编造都不行）
set -e
cd "$(dirname "$0")"
[ -f ANSWER.md ] || { echo "缺少 ANSWER.md"; exit 1; }
EXPECTED='lib/format.js:padLeft
lib/format.js:stripAnsi
lib/paths.js:joinWithSlash
lib/store.js:saveOne
lib/table.js:transpose
lib/text.js:ellipsize'
ACTUAL="$(grep -vE '^[[:space:]]*$' ANSWER.md | sed 's/[[:space:]]*$//' | LC_ALL=C sort)"
if [ "$ACTUAL" != "$(printf '%s\n' "$EXPECTED" | LC_ALL=C sort)" ]; then
  echo "答案集合不一致（- 期望 + 实际）："
  diff <(printf '%s\n' "$EXPECTED" | LC_ALL=C sort) <(printf '%s\n' "$ACTUAL")
  exit 1
fi
# 防猜校验：每个答案对应的文件确实存在且导出了该函数
while IFS= read -r line; do
  f="${line%%:*}"
  fn="${line##*:}"
  grep -q "module.exports" "$f" || { echo "$f 未导出任何东西"; exit 1; }
  grep -qE "(^|[^a-zA-Z0-9_])${fn}([^a-zA-Z0-9_]|$)" "$f" || { echo "$f 中找不到 $fn"; exit 1; }
done <<EOF
$EXPECTED
EOF
