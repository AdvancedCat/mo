# ADR-0001：使用 TypeScript 作为实现语言

- 状态：Accepted
- 日期：2026-08-19

## 背景

mo 以业界 CodeAgent 的工程实践为首要参照，语言选型直接决定**能直接对照阅读哪些源码**：

| 参考实现 | 语言 |
|---|---|
| Claude Code | TypeScript |
| Codex CLI | Rust |
| 各家 Agent SDK 参考实现 | 多为 Python |

## 决策

使用 TypeScript + Node.js（LTS ≥ 22），ESM 模块体系。

## 备选方案

- **Python**：AI 生态最厚、Agent SDK 参考实现最多、原型迭代最快。否决原因：业界主流 harness 的可对照源码多为 TypeScript，而源码对照正是本项目的核心工作方式。
- **Rust**：Codex CLI 同栈，系统层沙箱（Landlock/seccomp）实践最深入。否决原因：开发速度慢 2–3 倍，重心会偏向语言本身而非 harness 工程。

## 后果

- ✅ Claude Code 等业界主流 harness 的源码可直接对照阅读。
- ✅ 与行业主流生态同栈，社区方案可平移。
- ⚠️ 需要一次性搭好 TS 工具链（tsx / vitest 等），接受启动成本。
- ⚠️ 运行时性能不作为首要考量——CLI 交互场景的吞吐不是当前瓶颈。
