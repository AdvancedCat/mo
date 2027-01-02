# ADR-0011：回合终止、模型停止与子任务交付契约

- 状态：Accepted（PR #31–#34 合并生效，2027-01-02）
- 日期：2027-01-01

## 背景

在现有实现中，`runTurn`（`src/core/loop.ts`）只要收到不含 `tool_use` 块的 `assistant/message`，便直接落盘 `turn/end { reason: "completed" }` 并返回 `"completed"`，完全忽略该条消息的 `stopReason`；`SubagentTool`（`src/tools/agent.ts`）则先向主流写入 `subagent/end { reason, ... }`，再以 `summarizeSubLog()` 扫描出的最后一次非空 `text` 决定 `tool/result`。这导致四个已复现的契约撕裂（见 Issue #6 与 `docs/plan/milestones/m8-session-reliability.md`）：

1. **`max_tokens` 无正文状态矛盾**：模型耗尽输出预算（如 thinking 占满 `max_tokens`、`BlockAssembler` 丢弃 thinking 后 `content: []`）时，`subagent/end` 记录 `completed`，父层 `tool/result` 却返回 `isError: true`，且丢失 `max_tokens` 截断原因，与正常 `end_turn` 空回答无法区分。
2. **`max_tokens` 有部分正文被静默当成完全成功**：`reason === "completed"` 且存在截断残留文本时，`SubagentTool` 直接返回 `isError: undefined` 的成功结果，父模型与界面均无法识别答案不完整。
3. **异常终止泄漏旧过程文本**：`summarizeSubLog()` 逐条覆盖 `text`（包括带有 `tool_use` 的中间过程话术）；当子任务因 `error`、`aborted` 或 `max-iterations` 提前退出且尚未产出新的 `assistant/message` 时，上一轮的过程文本会被拼进 `Partial findings from the subagent` 回传父层，违反「禁止把旧过程文本充当最终答案」的边界。
4. **跨事件无法关联与主会话同类盲区**：`subagent/started` 与 `subagent/end` 缺少 `callId`，`ViewModel` 丢弃 `assistant/message.stopReason`，行式/TUI/恢复视图与 `Ctrl+O` 详情只能独立展示二值成功/失败；2026-12-29 fast eval 的 T005/T018 真实 trace 也证实主会话同样存在 `max_tokens` 截断后仍显示 `completed` 的展示盲区。

由于本改动涉及持久事件字段、子任务交付契约与核心循环边界（ADR-0003 / ADR-0005），按项目纪律先以本 ADR 冻结设计。

## 决策

### 1. 三层状态解耦（单一语义来源与清晰分层）

将「执行控制流终止」「模型末次停止原因」「最终交付是否可用」明确拆分为三层独立状态，**不修改既有的 `TurnEndReason` 枚举值**：

| 层次 | 类型 / 字段 | 枚举值 | 语义 |
|---|---|---|---|
| 执行终止 | `reason: TurnEndReason` | `completed \| max-iterations \| aborted \| error` | harness 循环为什么停止（控制流维度） |
| 模型停止 | `terminalStopReason?: StopReason` | `end_turn \| tool_use \| max_tokens \| stop_sequence` | 本次有效末次 `assistant/message` 的停止原因 |
| 实际交付 | `delivery?: DeliveryStatus` | `complete \| partial \| empty \| failed` | 是否产出可供父层/用户直接采信的最终答案 |

恢复合成的 `unknown` / `cancelled` 继续归 `ToolResultData.origin` 表达，不混入 `DeliveryStatus`。

- **纯领域分类留在内核（`src/core/delivery.ts`）**：仅依赖 `src/core/types.ts` 纯类型，零运行时副作用、零 UI 图标与展示文案，集中实现回合末次响应提取、交付分类与安全终态错误摘要，供 `SubagentTool` 与 `ViewModel` 共享（验证三律 3「同一语义只有一个实现」）。
- **UI 图标与文案留在渲染层（`src/render/delivery-format.ts`）**：遵守 ADR-0002，所有终端图标（`✓`/`⚠`/`✗`）与中文提示文案由渲染层统一维护；架构守卫（`scripts/check-arch-boundaries.mjs`）仅对 `render` 层白名单放行纯契约模块 `core/delivery.ts`（与 `permissions` 放行 `tools/path.ts` 同构）。

### 2. 最终答案判定边界（禁止旧过程文本）

从事件流提取最终交付答案时，严格遵循以下不变量：

1. **用量累计全流，答案只看末条**：`modelCalls` / `inputTokens` / `outputTokens` 仍累计子流全部已持久化 `assistant/message`；正文提取只检查最后一条 `assistant/message`，**绝不向前翻找更早的非空文本**。
2. **只有 `reason === "completed"` 且末条消息不含任何 `tool_use` 块**时，该消息才被视为有效最终响应；若 `reason` 为 `aborted` / `error` / `max-iterations`（或末条消息包含 `tool_use`），最终正文强制为空，`delivery = "failed"`，**禁止把之前带工具调用的过程话术拼进部分发现**（完整过程仍保存在独立子 trace 中供人工排查）。
3. 有效最终响应的正文由全部 `text` 块按 `\n` 拼接后 `trim()` 得到（兼容 `string` 与 `ContentBlock[]`）。
4. **区分模型截断与本地摘要裁剪**：模型达到输出上限由 `terminalStopReason === "max_tokens"` 表达；`SubagentTool` 16k 摘要上限裁剪独立记录为 `summaryTruncated?: boolean`，不将正常答案误判为模型输出上限。

### 3. 交付分类与父层回传判定表（冻结）

| `reason` | 末条 `assistant/message` | `delivery` | `terminalStopReason` | `tool/result.isError` | 父层回传内容形态 |
|---|---|---|---|---:|---|
| `completed` | 无 `tool_use`，`end_turn` / `stop_sequence`，非空正文 | `complete` | `end_turn` / `stop_sequence` | `false` | 最终摘要正文（超 16k 裁剪并设 `summaryTruncated: true`） |
| `completed` | 无 `tool_use`，`max_tokens`，非空正文 | `partial` | `max_tokens` | `true` | `[SUBAGENT_PARTIAL stop_reason=max_tokens]` 诊断头（明确要求勿盲目重跑、先核查副作用） + 截断正文 |
| `completed` | 无 `tool_use`，`max_tokens`，空正文 | `empty` | `max_tokens` | `true` | `[SUBAGENT_EMPTY stop_reason=max_tokens]` 输出上限空答诊断（先核查副作用，再收窄重派） |
| `completed` | 无 `tool_use`，`end_turn` / `stop_sequence`，空正文 | `empty` | `end_turn` / `stop_sequence` | `true` | `[SUBAGENT_EMPTY stop_reason=...]` 正常停止但无正文诊断（与截断明确区分） |
| `completed` | 无 `tool_use`，`stopReason === "tool_use"`（协议异常） | `failed` | `tool_use` | `true` | `[SUBAGENT_FAILED stop_reason=tool_use]` 协议异常诊断（模型声明工具调用但未产出合法工具块） |
| `completed` | 无任何 `assistant/message` 或末条仍含 `tool_use` | `failed` | 缺省 | `true` | `[SUBAGENT_FAILED reason=completed]` 异常无终态响应诊断 |
| `aborted` | 忽略旧过程文本 | `failed` | 缺省 | `true` | `[SUBAGENT_FAILED reason=aborted]` 已取消诊断（提示核查已执行副作用） |
| `error` | 忽略旧过程文本 | `failed` | 缺省 | `true` | `[SUBAGENT_FAILED reason=error]` 执行错误诊断（含子流最后一条安全错误摘要，不附过程文本） |
| `max-iterations` | 忽略旧过程文本 | `failed` | 缺省 | `true` | `[SUBAGENT_FAILED reason=max-iterations]` 迭代上限诊断（建议拆分或收窄任务） |

- 诊断头**必须置于正文最前端**：`ContextManager` 压缩摘要序列化工具结果仅取前 400 字符，前置诊断头保证截断/失败语义在压缩后不丢失。
- **不自动有界补答**：本期不做自动补答（重跑或收窄派发由父 Agent 决定，每次新派发拥有新 `callId` 并重新经过权限门禁），也不为补答自动重放任何子工具。
- **`SubagentTool` 异常兜底一致**：若 `runTurn` 抛出未捕获装配缺陷，`catch` 路径落盘的 `subagent/end` 同样携带 `callId` 与 `delivery: "failed"`，仅显式投影统计与枚举字段，严格遵守 ADR-0010 不把原文或未脱敏异常夹带进调度事件。
- **单次判定双写一致**：`SubagentTool.invoke()` 先调用统一分类器得到交付结论，再以同一份结论写入 `subagent/end` 并构造返回给父层的 `ToolOutput`。

### 4. 核心循环最小改动与事件 v1 加法兼容

- **核心循环保持极小（ADR-0005）**：`ToolInvokeContext`（`src/tools/types.ts`）仅新增可选字段 `callId?: string`；`src/core/loop.ts` 仅在调用 `tool.invoke(use.input, { signal, callId: use.id })` 时透传调用 ID，不引入任何子任务分支或补答循环。
- **事件 schema 保持 `EVENT_SCHEMA_VERSION = 1`（可选加法演进）**：
  - `SubagentStartedData` 新增可选 `callId?: string`。
  - `SubagentEndData` 新增可选 `callId?: string`、`terminalStopReason?: StopReason`、`delivery?: DeliveryStatus`、`summaryTruncated?: boolean`。
  - `ToolResultData` 保持现有字段不变（`callId`、`toolName`、`content`、`isError`、`durationMs`、`origin`）；`subagent/*` 继续不被 `deriveMessages()` 投影。
- **旧 trace 向后兼容**：
  - 旧 v1（含缺省 `v`）日志缺少 `delivery` / `callId` 时视为「未记录」，渲染层按旧格式展示，不根据事件邻接顺序强行猜测关联，也不自动打开子 trace 文件补推。
  - **严格保留既有中断恢复语义**：`resume.ts` 继续以最后一条 `assistant/message` 后的 `tool/started` 与 `tool/result` 对账。若进程在 `subagent/end` 已落盘、`tool/result` 未落盘的窗口被杀，恢复时仍合成 `origin: "unknown"`，绝不将 `subagent/end.delivery === "complete"` 当作父层已收到结果的证据。

### 5. 统一展示与主会话截断提示

- **ViewModel 统一关联**：`buildViewModel()`（`src/render/view-model.ts`）为 `ToolCallStatus` 增加 `"partial"`，按 `origin (unknown/cancelled) > 已关联 subagent/end.delivery > isError` 优先级计算 `ToolCallView.status`，并挂载结构化子任务交付元数据（`delivery`、`terminalStopReason`、`summaryTruncated`、`subagentReason`）。
- **双渲染器与详情页一致**：`CliRenderer`、`TuiRenderer`（实时流、恢复历史、`Ctrl+O` 详情页）及行式恢复横幅均消费同一 ViewModel 与 `src/render/delivery-format.ts` 格式化函数：
  - `subagent/end` 在存在 `delivery` 时直接展示交付结论、停止原因与下一步建议（不再在 `delivery !== "complete"` 时裸打 `completed`）；旧日志无 `delivery` 时保留原展示。
  - `partial` 展示为 `⚠`（部分结果，明确标明达到输出上限与下一步建议），与 `✓`（完整）、`✗`（失败/空答）、`?`（未知结果）清晰区分。
- **主会话截断展示（不改退出码与派生）**：`MessageView` 保留 `stopReason`，当主回合 `turn/end` 为 `completed` 且本回合最后一条 `assistant/message` 以 `max_tokens` 截断或无正文结束时，ViewModel 复用 `classifyTerminalAssistant` 派生主回合诊断提示供行式与 TUI 一致展示；`-p` 退出码与空 assistant 派生语义暂不变动（见独立 follow-up #27）。

## 备选方案

- **扩展 `TurnEndReason` 增加 `max-tokens` / `empty-answer`**：否决——会把控制流终止与内容可用性重新耦合，且同时改变 `-p` 退出码等主会话 CLI 契约，状态组合膨胀。
- **`delivery: "partial"` 设为 `isError: false`**：否决——Anthropic wire 协议仅有布尔 `is_error`，设为 `false` 难以阻止模型把半截报告当作完整结论；改为 `isError: true` 配合防盲目重跑提示与 UI 的 `⚠ partial` 展示，更安全。
- **本期在子任务内实现自动有界补答（bounded continuation）**：否决——thinking 耗尽 `max_tokens` 会留下 `content: []` 的 assistant 消息，续发请求可能触发上游 API 400，且缺乏真实子任务截断频率证据；延后至 #28 按数据决策。
- **升级 `EVENT_SCHEMA_VERSION` 至 v2**：否决——本次只增可选字段，未破坏任何既有字段含义或派生规则；沿用 `baseUrl` / `preset` / `credentialProtection` 的 v1 加法先例即可。

## 后果

- ✅ 子任务的执行原因、模型停止原因与实际交付状态彻底解耦，调度事件、父层 `tool/result`、行式、TUI、恢复视图与离线 `replay` 共享同一事实口径。
- ✅ 彻底封住「旧过程文本冒充部分答案」与「`max_tokens` 截断静默当成功」两类高风险漏洞。
- ✅ `src/core/loop.ts` 仅增 1 行透传，严格守住 ADR-0005 300 行警示线；`src/core/delivery.ts` 零 UI 耦合，守住 ADR-0002。
- ⚠️ `partial` 置 `isError: true` 在极端情况下可能促使父模型更倾向重派，依赖前缀指引与后续固定评估集持续观测。
- ⚠️ 历史旧 trace 未记录 `delivery` / `callId` 时只能如实标注旧记录/未知，无法追溯补齐历史截断信息。
- ⚠️ 关联发现的「不完整 SSE 导致残缺 `tool_use` 执行」「压缩摘要忽略 `stopReason` / 空 assistant 后续请求兼容 / `-p` 退出码」「子任务 `maxTokens` 透传与有界补答」拆入独立 Issue（#26、#27、#28）追踪，不混入本期范围。
