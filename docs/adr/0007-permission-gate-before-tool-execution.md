# ADR-0007：每个工具执行前必过权限层

- 状态：Accepted（M0 评审通过）
- 日期：2026-08-19

## 背景

CodeAgent 的工具（bash、文件写入）都有真实副作用。行业实践（Claude Code 的权限模式、Codex CLI 的沙箱分级）都把权限作为独立的一层，而不是散落在各工具里的临时判断。安全机制的事后补丁成本极高：一旦工具代码里出现绕过通道，后续每个新工具都是新的漏洞面。

## 决策

1. 所有工具执行必须经过唯一的权限门禁通道（Permission Gate），**从 M1 第一行代码开始强制**。
2. M1 的实现可以最简：交互式是/否确认（渲染层承担提问，内核只发权限请求事件）。
3. 权限决策本身作为事件写入事件日志（审计即 traceability 的一部分）。
4. M5 在同一通道上扩展权限模式（ask / auto / edit-only）与命令白名单，不改通道位置。

## 备选方案

- **先裸奔，M5 再统一补**：否决原因：满地补丁，且"补"的过程会破坏 ADR-0005 的核心循环稳定性。
- **每个工具自带确认逻辑**：否决原因：确认策略无法全局切换，审计事件格式不统一。

## 后果

- ✅ 权限策略演进只动一处；审计事件天然进日志。
- ✅ M5 的沙箱工作有稳定的落点，不用迁移。
- ⚠️ M1 有少量前置抽象成本（一个请求/响应式的权限事件协议）。

## 评审记录（M0 · 2026-08-19）

对照验证，结论：**维持原决策，转 Accepted**，并吸收两点实现细节。证据见 [docs/notes/harness-minimal-loop.md](../notes/harness-minimal-loop.md)、[claude-code-prompt-notes.md](../notes/claude-code-prompt-notes.md)。

- deepseek-harness：权限在工具执行管线内的唯一 waterfall，决策三态 `{allow} / {deny, reason} / {ask, reason}`；审批服务可插拔，**无服务时降级为 deny（fail-closed）**；deny 文案面向模型（`the user rejected tool "X"`）。
- pi-mono：内核只提供 `beforeToolCall` 钩子，人类审批作为官方示例扩展（permission-gate.ts）挂在钩子上，无 UI 时默认 block——同样 fail-closed。
- Claude Code：权限模式与确认交互在 harness 层实现，系统提示词只写行为边界（git 安全协议等），不存在「提示词自律」路线——印证「独立的一层」。
- 吸收细节：① 缺审批通道时降级 deny 而非放行（fail-closed）；② 权限拒绝要作为 `is_error` 的 tool_result 回喂模型（模型可见、可改道），同时入日志审计——比单纯挡掉更符合「错误消息即接口文档」。
