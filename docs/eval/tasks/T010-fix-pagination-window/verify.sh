#!/usr/bin/env bash
# T010 验收：全部测试通过（修复目标即让红转绿）
set -e
cd "$(dirname "$0")"
node --test test/all.test.js
