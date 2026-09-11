# ADR-0004：不使用 agent 编排框架

- 状态：Accepted（M0 评审通过）
- 日期：2026-08-19

## 背景

mo 的核心目标是看清 harness 本体：tool calling 协议、上下文组装、错误恢复。LangChain / LlamaIndex / CrewAI 这类编排框架的抽象恰好覆盖了这些环节。

## 决策

不引入任何 agent 编排框架，直连模型 provider 的原生 API（含原生 tool calling）。

## 备选方案

- **用框架快速起步**：功能来得快。否决原因：框架的抽象会掩盖 tool calling 协议细节与上下文组装逻辑——恰是本项目要摸透的东西；业界主流实现（Claude Code、Codex CLI 等）也均直连模型 API，不依赖编排框架。
- **仅用轻量 SDK（如官方 SDK 的传输层）**：可接受，边界是"只借 HTTP/流式解析，不借编排抽象"。

## 后果

- ✅ 完全掌控每个环节，协议层知识扎实。
- ✅ harness 本体的每个环节都暴露在自有代码里，可对照、可实验。
- ⚠️ 一些轮子必须自己写（重试、流式解析、消息序列化）——这正是自研的意图所在：关键环节握在自己手里，不算代价。

## 评审记录（M0 · 2026-08-19）

对照验证，结论：**维持原决策，转 Accepted**。证据见 [docs/notes/m0-notes.md](../notes/m0-notes.md)。

- Anthropic《Building Effective Agents》几乎直接背书："start by using LLM APIs directly: many patterns can be implemented in a few lines of code"；最成功团队 "weren't using complex frameworks... building with simple, composable patterns"；框架抽象层 "obscure the underlying prompts and responses, making them harder to debug"。
- deepseek-harness 与 pi-mono 的 agent 循环语义均为手写，不经过编排框架；Claude Code、Codex CLI 同样直连模型 API。
- 需记录的辨析：dsh 建立在 Cordis（DI/插件框架）之上且运转良好。**被本 ADR 否决的是 agent 编排抽象**（接管循环与消息组装的框架），而非一切基础设施库；备选方案 2 的边界（只借传输层、不借编排抽象）同样适用于 DI/插件层——M4 若引入插件机制，届时另立 ADR 单独决策。
