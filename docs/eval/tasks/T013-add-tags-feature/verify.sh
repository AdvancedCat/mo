#!/usr/bin/env bash
# T013 验收：原有行为不回归 + tags 特性测试全绿 + README 补了用法
set -e
cd "$(dirname "$0")"
node --test test/all.test.js
node --test test/tags.test.js
grep -q "list --tag" README.md || { echo "README 未补 --tag 用法"; exit 1; }
grep -q "tag <id> <tag>\|tag 1 urgent" README.md || { echo "README 未补 tag 子命令用法"; exit 1; }
