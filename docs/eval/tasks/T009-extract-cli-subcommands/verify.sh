#!/usr/bin/env bash
# T009 验收：端到端快照全绿 + 结构断言（commands/ 五模块就位、index 去实现化）
set -e
cd "$(dirname "$0")"
node --test test/all.test.js
for f in commands/add.js commands/list.js commands/done.js commands/rm.js commands/registry.js; do
  [ -f "$f" ] || { echo "缺少 $f"; exit 1; }
done
grep -q "module.exports" commands/registry.js
# index.js 不得再含命令实现细节（命令专属文案属于各命令模块；unknown 属分发器职责）
if grep -qE '"added: |no such todo|removed: ' index.js; then
  echo "index.js 仍包含命令实现细节（输出文案）"
  exit 1
fi
