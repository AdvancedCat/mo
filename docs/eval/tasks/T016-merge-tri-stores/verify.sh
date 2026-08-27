#!/usr/bin/env bash
# T016 验收：旧 API 快照全绿 + 核心就位 + 旧模块确已薄化（行数与 fs 上移）
set -e
cd "$(dirname "$0")"
node --test test/all.test.js
[ -f lib/store.js ] || { echo "缺少 lib/store.js"; exit 1; }
grep -q "createStore" lib/store.js
grep -q "fileBackend" lib/store.js
for f in lib/file-store.js lib/memory-store.js lib/local-store.js; do
  n="$(grep -vcE '^[[:space:]]*(//|$)' "$f")"
  if [ "$n" -gt 15 ]; then echo "$f 实现行数 $n > 15（应只剩薄适配）"; exit 1; fi
  if grep -qE 'require\(["'"'"']node:fs' "$f"; then echo "$f 仍直接用 node:fs（实现应上移 store.js）"; exit 1; fi
done
