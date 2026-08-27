#!/usr/bin/env bash
# T015 验收：全部测试通过
set -e
cd "$(dirname "$0")"
node --test test/all.test.js
