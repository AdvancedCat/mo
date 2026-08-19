# ADR-0003：事件日志是唯一事实来源

- 状态：Accepted（M0 评审通过）
- 日期：2026-08-19

## 背景

一个 agent 会话里会产生大量需要事后追问的信息：模型为什么这么做、上下文里到底注入了什么、哪次工具调用返回了什么、压缩时丢掉了什么。事件溯源（event sourcing）是回答这些问题的成熟工程模式：**一切运行记录进一条 append-only 事件流**，系统提示词、推理、工具调用与结果、子 agent 调度、每次上下文注入全部入流，resume / fork / replay / 审计都基于同一条流实现。

## 决策

1. 持久状态只有一种：**append-only 的事件日志**（Event Log）。
2. 发给模型的消息序列是事件流的**派生物**（derive），不是独立存储。
3. 会话恢复（resume）、分叉（fork）、回放（replay）、评估归档、调试，全部基于同一条事件流实现。
4. 内存中不持有任何不可从事件流重建的状态。

## 备选方案

- **直接持久化消息数组快照**：实现最简单。否决原因：无法 replay（丢了"何时注入了什么"的因果）、无法审计 compaction 丢掉的内容、派生逻辑不可逆。
- **结构化日志（console 级别）做旁路记录**：否决原因：旁路与真实状态必然漂移，"两条事实"等于没有事实。

## 后果

- ✅ resume/fork/replay/eval 全部共享一条地基，M2 的所有能力都是事件流之上的派生函数。
- ✅ 任何一次失败会话都可精确回放定位，调试体验质变。
- ⚠️ 事件 schema 需要前瞻设计（版本化、不可变），M2 有一次性设计成本。
- ⚠️ 每次派生上下文有计算成本（可缓存，但缓存也必须可从流重建）。

## 评审记录（M0 · 2026-08-19）

对照业界开源实现逐条验证，结论：**维持原决策，转 Accepted**。证据见 [docs/notes/harness-session-log.md](../notes/harness-session-log.md)。

- deepseek-harness（`packages/core/session/`）：与本决策完全同构——一切运行记录（含原始流式 chunk）进 append-only JSONL 事件流，信封 `{type, seq, time, data}` 单调连续；`deriveMessages()` 从流投影出模型可见历史；compaction 用 `surfaceOp: replace` 表达（日志保留、投影替换）；fork 在 turn 边界截断成新 seed。
- pi-mono（`session-manager.ts`）：append-only JSONL，模型可见历史由 `buildContextEntries` 投影派生，compaction 是投影截断而非日志改写。
- 两个先例都不采用「消息数组快照」路线——快照丢因果、无法审计 compaction 丢掉的内容，与本 ADR 备选方案 1 的否决理由一致。

落地修正（不影响决策本身）：

1. **粒度**：dsh 连原始流式 chunk 都逐块落盘（token 级 replay），pi 只落 message 级。mo M1 从 message 级起步，chunk 级与 M2 的流式恢复绑定再评估。
2. **结构**：dsh 线性 seq 流，pi 树形（id/parentId）日志。分支（fork/多路探索）是硬需求时树形免费；mo M1–M2 用线性流 + pi 式「fork 拷贝前缀到新文件」，不预先上树。
3. **信封从 M1 就带 seq 与派生关系**（sourceEventSeqs 类字段）——成本极低，事后补不回来。
