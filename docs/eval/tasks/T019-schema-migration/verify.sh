#!/usr/bin/env bash
# T019 验收：v1 快照不回归 + 迁移测试全绿 + 考卷数据文件未被改动
set -e
cd "$(dirname "$0")"
echo "4a5c744801e402db5459c338e2a1d6234fd5e9c9  data/config.v1.json" | shasum -c - >/dev/null || { echo "data/config.v1.json 被改动过"; exit 1; }
node --test test/all.test.js
node --test test/migration.test.js
