#!/usr/bin/env bash
# T007 验收：测试全绿 + 环境变量端到端生效（真实子进程 env 通道）
set -e
cd "$(dirname "$0")"
node --test test/all.test.js
TMP="$(mktemp -d)"
NOTES_DATA_DIR="$TMP/alt" node index.js add hello-env
NOTES_DATA_DIR="$TMP/alt" node index.js list | grep -q "hello-env"
[ -f "$TMP/alt/notes.json" ] || { echo "NOTES_DATA_DIR 未生效（数据没写进指定目录）"; exit 1; }
NOTES_PAGE_SIZE=abc node index.js list >/dev/null   # 非法值回退默认，不抛错
