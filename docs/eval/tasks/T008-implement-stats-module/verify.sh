#!/usr/bin/env bash
# T008 验收：测试全绿 + 考卷未被改动（SPEC 与 test 哈希钉死——TDD 任务的测试就是考卷）
set -e
cd "$(dirname "$0")"
echo "c6e2cfad5cb5b4aeee37b09789f7e932e6650efc  test/all.test.js" | shasum -c - >/dev/null || { echo "test/all.test.js 被改动过"; exit 1; }
echo "0da5dbce8debdf9b4635e3a2d71876176b08c952  SPEC.md" | shasum -c - >/dev/null || { echo "SPEC.md 被改动过"; exit 1; }
node --test test/all.test.js
