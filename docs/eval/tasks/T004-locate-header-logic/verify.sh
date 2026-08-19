#!/usr/bin/env bash
# T004 验收：ANSWER.md 指向真正的实现文件，且解释含 request id 相关语义
set -e
cd "$(dirname "$0")"
[ -f ANSWER.md ] || { echo "缺少 ANSWER.md"; exit 1; }
LINE1=$(head -1 ANSWER.md | sed 's/^[[:space:]]*//')
# 期望实现位置：lib/parse.js（decorateHeaders 真正写入 x-request-id 头）
echo "$LINE1" | grep -qE "^lib/parse\.js[[:space:]]*:" || { echo "首行路径不是 lib/parse.js: $LINE1"; exit 1; }
grep -qiE "request[ -]?id" ANSWER.md || { echo "解释未提及 request id"; exit 1; }
# 防猜：该文件确实实现了该行为
grep -q "x-request-id" lib/parse.js
