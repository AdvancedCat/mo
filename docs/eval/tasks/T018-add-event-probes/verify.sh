#!/usr/bin/env bash
# T018 验收：原有行为不回归 + 探针测试全绿 + README 补观测说明
set -e
cd "$(dirname "$0")"
node --test test/all.test.js
node --test test/probes.test.js
grep -q "onStepEnd" README.md || { echo "README 未补观测说明"; exit 1; }
