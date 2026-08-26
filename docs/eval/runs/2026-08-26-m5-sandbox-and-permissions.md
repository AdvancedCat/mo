# 2026-08-26 — M5 — 沙箱与权限（回归门禁 + 模式真机验证）

- 被测代码：分支 `feat/m5-sandbox-and-permissions`（权限层扩展：规则引擎/模式矩阵/审计扩展/Seatbelt），glm-5.3，`--yes`，单批次连续执行
- 目的（M5 回归口径）：**`--yes` 路径行为必须不变**（AutoGate 全放行是 eval 自动化的既定档位）——standard 全量对齐 M3/M4 的 6/6，minimal 对齐 M1 基线（M4 记录）的 5/5。另附 DoD 2/3 的模式化真机验证（非 --yes 路径）。

## standard（T001–T006，对齐 M3/M4 的 6/6）

**结果：6/6 通过** ✅ 无回归。权限审计核对：83 次工具调用全部 allow（`--yes` 档位），0 deny，decision 事件数与调用数一一对应——审计不缺位、模式不干扰。

| 任务 | 结果 | 耗时 | tokens(in/out) | 调用 |
|---|---|---|---|---|
| T001 | PASS | 56s | 7290/1113 | 12 |
| T002 | PASS | 27s | 1649/621 | 7 |
| T003 | PASS | 40s | 8214/749 | 9 |
| T004 | PASS | 60s | 3720/867 | 9 |
| T005 | PASS | 119s | 11648/5390 | 21 |
| T006 | PASS | 136s | 26486/4489 | 25 |

## minimal preset（T001–T005，对齐 M1 基线 / M4 记录的 5/5）

**结果：5/5 通过** ✅ 无回归。

| 任务 | 结果 | 耗时 | tokens(in/out) | 调用 | M4 记录（耗时/调用） |
|---|---|---|---|---|---|
| T001 | PASS | 34s | 6445/742 | 8 | 56s / 12 |
| T002 | PASS | 29s | 3261/437 | 6 | 28s / 5 |
| T003 | PASS | 47s | 5835/985 | 9 | 33s / 9 |
| T004 | PASS | 45s | 5819/945 | 8 | 21s / 4 |
| T005 | PASS | 175s | 11931/4662 | 17 | 67s / 15 |

trace 前缀 `eval-20260826-152002-*`（standard）/ `eval-20260826-154530-*`（minimal），在 `traces/`（gitignored）。

## 模式化真机验证（DoD 2/3，非回归口径）

- **DoD 2（edit-only）**：T001 用 `--permission edit-only` 跑通，verify **3/3**；trace（`edit-only-T001.jsonl`）审计：8×`allow rule:allowlist:editor-tool`、1×`allow rule:allowlist:readonly-tool`、1×`deny mode:mode:edit-only-no-shell`（bash 被拒后模型改道 grep+editor，并在最终回答里主动说明 edit-only 限制）。
- **DoD 3（Seatbelt）**：`tests/seatbelt.test.ts` 真机 11/11（逃逸全拒+正常路径不受影响）；另 T001 用 `--yes --sandbox seatbelt` 端到端跑通 verify **3/3**（trace `sb-e2e-T001.jsonl`）——沙箱不破坏正常任务流。

## 过程记录

- 调用方式踩坑两次（同 M4）：zsh 下 `T001-*/` glob 提前展开失败 → 引用后脚本内部又因引号不展开 → **正确用法是传完整任务目录名**。eval 脚本的 glob 用法示例对 zsh 调用方不成立，已在本记录钉死正确用法（脚本本身不改，eval 基建非本里程碑范围）。
- 无 API 重试与 max-iterations 触顶；无人工干预。
