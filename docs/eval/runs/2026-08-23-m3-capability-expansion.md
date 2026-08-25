# M3 能力扩展 — 评估记录

- 日期：2026-08-23
- 任务集：6 mini（T001–T005 原集 + **T006 新增**，2026-08-23 启用）
- 改动：M3 全部——ToolRegistry、grep/glob、todo_write、agent 子 agent、系统提示词 v2

## 结果：6/6 通过（0 干预）

| 任务 | 结果 | 耗时 | tokens (in/out) | 工具调用 |
|---|---|---|---|---|
| T001-extract-shared-helper | PASS | 50s | 2735 / 863 | 11 |
| T002-fix-cross-file-contract | PASS | 24s | 4357 / 237 | 5 |
| T003-add-unique-slug | PASS | 35s | 2424 / 781 | 10 |
| T004-locate-header-logic | PASS | 28s | 1827 / 712 | 6 |
| T005-typecheck-zero | PASS | 51s | 3360 / 1129 | 18 |
| T006-jitter-retry-backoff（新） | PASS | 62s | 8150 / 1487 | 9 |

- **DoD 4**：T001–T005 保持 5/5（≥ M2 基线），T006 首跑通过。
- **replay 门禁**：6 条 eval trace 全部通过 `--replay` 确定性验证；另 m3-smoke（grep/glob 真机）、m3-subagent-e2e（主 + 子 trace）也均通过。

## T006 观察与真机子 agent 验证（DoD 1 & 2）

**T006 上模型未自发使用新工具**（editor×7 + bash×2，无 grep/glob/agent）：任务量级小，直接 view 读文件即够——符合提示词 v2 的分界引导（「一两次调用够的别派子 agent」）。新工具的采用需在更大的探索型任务上观察。

**专门的子 agent 真机验证**（`traces/m3-subagent-e2e.jsonl`，2026-08-23，陌生仓库 = pique fixture 拷贝至 /tmp）：

- 任务：派子 agent 理解失败重试完整链路，主对话基于摘要回答「改哪里」。
- **DoD 1 证据**：主 trace 工具分布 = `{agent: 1}`——探索 100% 发生在子 agent 上下文（子 trace：grep×1、glob×1、view×5）；答案正确（backoff.js 的 computeDelay）。
- **DoD 2 证据**（token 曲线，API 真实口径 `usage.inputTokens`，零语义重实现）：
  - 主上下文：171 → 957（2 次调用，近似平坦——只有摘要与最终回答进主上下文）
  - 子 agent：2035 → 609 → 1586 → 4222（4 次调用；累计 in=8452 / out=836）
  - 对照：若无子 agent，7 次探索调用的 tool_result 全部进主上下文（本例约 8k+ input tokens 的增长）；实际主上下文仅增约 800。**摘要回传使主上下文保持线性以下的增长**。
- 恢复语义同构验证：主/子 trace 各自通过 `--replay`；子 trace 是独立完整会话（session/start 带 mode=subagent 与绑定环境）。

**DoD 1 完整闭环任务**（`traces/m3-dod1-full.jsonl`，陌生仓库 + 先读后改 + 子 agent 探索三者合一）：

- 任务：派子 agent 摸清重试链路 → 基于摘要在主对话实现 jitter 需求（即 T006 的需求原文）。
- 结果：机器验收全过（`T006 verify ok` + `smoke ok`）。
- 工具分布：主 trace `{agent:1, grep:1, str_replace_editor:6, bash:1}`；子 agent `{bash:3, grep:1, str_replace_editor:5}`——探索主体在子 agent（9 次调用），主对话以摘要为起点直接进入实现。
- 主上下文 input_tokens 曲线：`[189, 932, 1390, 439, 3231, 708, 212]`（峰值 3.2k；子 agent 独立消耗 in=5267 不占主上下文）。主/子 trace 均过 `--replay`。

## 结论

- M3 改动判定：**保留**。mini-eval 无回归，DoD 四条全部满足（逐条核验见里程碑 spec）。
- 留给后续的观察项：grep/glob/agent 在「大任务」上的自发采用率；todo_write 对长任务行为的影响（本轮任务均未长到触发它）。
