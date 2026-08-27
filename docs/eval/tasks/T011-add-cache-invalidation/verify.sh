#!/usr/bin/env bash
# T011 验收：全部测试通过（缓存语义 + 集成）
set -e
cd "$(dirname "$0")"
node --test test/all.test.js
