#!/usr/bin/env bash
# T005 验收：tsc 零错误 + 未用 any 糊弄 + 行为测试通过
set -e
cd "$(dirname "$0")"
npx -y -p typescript@5.6 tsc --noEmit -p .
if grep -rnE ':\s*any\b|as any' src/ ; then
  echo "检测到 any 的使用（禁止用 any 消类型错误）"
  exit 1
fi
node --test test/all.test.js
