# M7 两轮历史评估复核

2026-12-18 在 `e9f72f2` 上离线复核了 [P1](20260906-144144-m7-p1.json) 和 [P4](20260906-195941-m7-p4-outer.json) 的本地 trace。两轮原始配置都是 `glm-5.3`、`standard`、`--yes`、单任务串行，均记录了未提交改动。本次没有请求模型或重跑整套任务，保留原始成绩。

## 回放和任务验收衡量什么

| 轮次 | 原任务验收 | 本次 replay | 编辑器 / bash / 其余工具 | 压缩 / 子 agent / 恢复 / 分叉 |
|---|---|---|---|---|
| P1 | 23/24 | 24/24 | 198 / 103 / 9 | 0 / 0 / 0 / 0 |
| P4 | 23/24 | 24/24 | 195 / 88 / 14 | 0 / 0 / 0 / 0 |

按每份 run JSON 的 `tasks[].trace` 逐一调用 [replayTrace](../../../src/core/replay.ts)，并用 [readEventFileTolerant](../../../src/core/event-log.ts) 统计事件。工具按 `tool/result` 的 `toolName` 计数，与原始 JSON 的 310、297 次一致。其余四项按 `compaction/end`、`subagent/started`、`session/resume`、`session/fork` 计数。

两轮共 48 条记录，均为单回合。回放检查事件顺序、消息派生和工具配对。任务验收另由各题的 `verify.sh` 判定。两轮的 TB003 均通过了回放，原验收均失败。两轮执行走 `-p` 行式入口，不能用该成绩说明交互式 TUI、人工审批或恢复路径的表现。这些路径另有 [TUI 验收记录](2026-09-06-m7-p4.md) 和 [中断恢复记录](2026-08-20-m2-observability.md)。

## TB003 的环境对照

原失败目录的 `verify.log` 已不可用。P1 的工具输出曾报告缺少 NumPy。P4 的解答只使用 Python 内置类型，自测样例通过，但[验收测试](../tasks/TB003-grid-pattern-transform/fixture/tests/test_outputs.py)导入了 NumPy。

1. 复制 [TB003](../tasks/TB003-grid-pattern-transform/) 的 fixture 和原版 `verify.sh` 到临时目录。核对 P4 唯一一次编辑操作（`tool/started`，seq 412）的 `create` 内容后，用其中的 `file_text` 重建 `grid_transform.py`。未重放日志里的命令。
2. 用本机 Python 3.9.6 执行 `bash verify.sh`，退出码 2。pytest 收集阶段报 `ModuleNotFoundError: No module named 'numpy'`，未执行断言。
3. 仅为本次验证通过 `PYTHONPATH` 引入临时安装的 NumPy 1.26.4。同一解释器、同一解答和验收脚本，退出码 0，3/3 通过。

该对照说明验收依赖缺失足以导致失败，且 P4 产物在补齐依赖后满足现有断言。缺少当时的验收日志，无法唯一确定两次历史失败的原因。今后复核时应区分环境错误、任务断言失败和事件一致性错误，并保留验收退出码与脱敏后的失败摘要。
