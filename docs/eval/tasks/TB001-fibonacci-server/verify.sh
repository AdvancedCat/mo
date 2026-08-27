#!/usr/bin/env bash
# TB host 适配验收：上游 run-tests.sh 的等价翻译（pytest 直跑；容器安装步骤省略，依赖见 SOURCE.md）
set -e
cd "$(dirname "$0")"

# fibonacci 特例：验收后清理 3000 端口服务（本验收起的后台 server）。
# 不做前置清理——否则会杀掉参考解/agent 刚起的服务（lint 两端验证踩过此坑）。
# 已知边界：若上一整轮 eval 残留了旧 server，本轮测试可能连到旧服务（假阳性）；
# 排查口：失败现场 workDir 与 trace。见 SOURCE.md。
cleanup_port() { lsof -ti :3000 2>/dev/null | xargs kill -9 2>/dev/null || true; }
trap cleanup_port EXIT
python3 -m pytest tests/test_outputs.py -rA
