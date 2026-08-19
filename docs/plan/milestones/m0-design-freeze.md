# M0 — 设计冻结

- 状态：进行中
- 预估周期：~1 周
- 前置依赖：无

## 目标

在写任何 agent 代码之前：冻结架构不变量，建立对 minimal agent loop 的完整心智模型。**"先想清楚再动手"的制度化。**

## In Scope

- [ ] 精读 1–2 个业界开源 harness 源码（清单见 [reading-list](../../notes/reading-list.md)），重点：minimal loop、session log、事件设计，产出笔记至 `docs/notes/`
- [ ] 阅读 Claude Code 泄漏的系统提示词与工具定义整理仓库，逐句记录值得学的工程决策
- [ ] 阅读 Anthropic《Building Effective Agents》
- [ ] 评审 ADR-0003 ~ 0007：逐条对照业界开源实现验证取舍，全部转为 Accepted
- [ ] 画出 minimal loop 的完整数据流图（含 tool calling 的消息结构与流式事件）
- [ ] （可选）搭建 TS 工具链骨架：package.json / tsconfig / vitest / lint

## Not in Scope

- ❌ 任何 agent 功能代码（loop、工具、provider 一律不写）
- ❌ 插件系统设计细节（M4 的事，现在只保 ADR-0006 的接口缝）

## DoD

1. `docs/adr/` 中 0003–0007 全部 Accepted，每条都经过与业界开源实现的对照验证；
2. 能**不查资料**在白板上画出 minimal loop 数据流，说清每一跳的数据形状；
3. `docs/notes/` 下有业界 harness 源码阅读笔记与 Claude Code 提示词笔记。

## 学习目标

- tool calling 协议的消息结构（assistant message / tool_call / tool result 的准确形状）
- 持久 shell 与 str_replace_editor 这两个工具的设计取舍（为什么是这两个）
- 业界实现如何用最小机制表达"一个完整 agent"

## Retro

（完成后填写：学到了什么 / 哪些预期与实际不符 / 对后续里程碑的修正）
