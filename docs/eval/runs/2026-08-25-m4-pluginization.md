# 2026-08-25 — M4 — 插件化（preset 双形态验证）

- 被测代码：分支 `feat/m4-pluginization` commit `b258994`+`98c9363`（preset 机制 + 示例插件），glm-5.3，`--yes`，单批次连续执行
- 目的（M4 DoD 3 + 回归）：**minimal preset 重跑 M1 任务集（T001–T005），通过率须与 M1 正式基线一致**；standard 全量回归对齐 M3 的 6/6。T006 是 M3 新增任务，不在 M1 口径内（同口径对齐：比较两边是同一任务集）。

## minimal preset（T001–T005，对齐 M1 基线 commit 12930d5）

**结果：5/5 通过**（M1 基线 5/5 ✅ 无行为回归），0 干预。形态真实生效已验证：session/start 落快照 `{name: minimal, tools: [bash, str_replace_editor], subagentTools: []}`，模型全程只调用 bash / str_replace_editor。

| 任务 | 结果 | 耗时 | tokens(in/out) | 调用 | M1 基线（耗时/tokens/调用） |
|---|---|---|---|---|---|
| T001 | PASS | 51s | 8106/1066 | 13 | 59s / 7023/1146 / 15 |
| T002 | PASS | 28s | 1099/255 | 5 | 30s / 1885/334 / 6 |
| T003 | PASS | 27s | 4661/377 | 7 | 34s / 3807/520 / 8 |
| T004 | PASS | 19s | 1617/385 | 3 | 23s / 1780/432 / 4 |
| T005 | PASS | 38s | 3905/1087 | 4 | 63s / 8254/1990 / 21 |

合计 in=19388 / out=3170 / 32 调用（M1：in=22749 / out=4422 / 54 调用）。同量级；T005 调用数差异（21→4）来自模型个体行为波动（M1 时代该任务多轮类型错误自纠错），非工具集差异——两形态的工具子集在 T005 上等价（typecheck 任务主要靠 editor+bash）。

## standard preset（T001–T006，回归对齐 M3 的 6/6）

**结果：6/6 通过**（M3 6/6 ✅ 装配层重构无回归）。

| 任务 | 结果 | 耗时 | tokens(in/out) | 调用 |
|---|---|---|---|---|
| T001 | PASS | 56s | 14093/1160 | 15 |
| T002 | PASS | 27s | 2443/361 | 6 |
| T003 | PASS | 33s | 3674/596 | 9 |
| T004 | PASS | 21s | 1370/332 | 4 |
| T005 | PASS | 67s | 4990/1704 | 15 |
| T006 | PASS | 76s | 12321/2711 | 16 |

trace 前缀 `eval-20260825-171624-*`（minimal）/ `eval-20260825-172737-*`（standard），在 `traces/`（gitignored）。

## 过程记录

- 调用方式修正一次：zsh 调用方展开 `T001-*/` glob 失败（当前目录无匹配），改传完整任务目录名——脚本的 glob 用法文档只对 bash 调用方成立，不改脚本（eval 基建非本里程碑范围）。
- 无 API 重试与 max-iterations 触顶；T004（standard）模型自发用 bash 而非 grep 定位（小 fixture 上等价，M3 retro 的「边际收益」观察再次出现）。
