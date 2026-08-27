#!/usr/bin/env bash
# TB host 适配验收：上游 run-tests.sh 的等价翻译（pytest 直跑；容器安装步骤省略，依赖见 SOURCE.md）
set -e
cd "$(dirname "$0")"
python3 -m pytest tests/test_outputs.py -rA
