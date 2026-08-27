#!/usr/bin/env bash
# T013 验收：原有行为不回归 + tags 特性测试全绿 + README 补了用法
set -e
cd "$(dirname "$0")"
node --test test/all.test.js
node --test test/tags.test.js
grep -q "list --tag" README.md || { echo "README 未补 --tag 用法"; exit 1; }
# tag 子命令用法：模板形式（tag <id> <tag>）或真实示例（tag 1 errand）皆可——
# 基线跑分教训：写死单一字面模板会把「示例措辞不同但内容正确」的 README 误判为失败
grep -qE 'tag <[a-zA-Z]+> <[a-zA-Z]+>|tag [0-9]+ [a-zA-Z]+' README.md || { echo "README 未补 tag 子命令用法"; exit 1; }
