# 架构决策记录（ADR）

本目录记录 mo 的所有**不可逆决策**——语言选型、核心数据结构、模块边界、外部依赖。可逆决策（prompt 措辞、某个工具的具体行为）不进 ADR，随手改即可。

## 纪律

- 任何"改起来疼"的决策，**动手前必须先有 ADR**。
- ADR 一旦 Accepted 只增不改；推翻旧决策时写新 ADR 并将旧的状态改为 `Superseded by ADR-XXXX`，保留历史。
- 每条 ADR 必须写清**备选方案**和**后果（含负面）**——半年后回看，这些记录就是设计判断的演变史，也是本项目最重要的工程积累之一。

## 状态流转

`Proposed`（待评审）→ `Accepted`（生效） / `Rejected`（否决存档）→ `Superseded`（被取代）

M0 设计冻结的 DoD 之一：将 0003–0007 全部评审为 Accepted。

## 格式

```markdown
# ADR-XXXX：标题

- 状态：Proposed | Accepted | Rejected | Superseded
- 日期：YYYY-MM-DD

## 背景
（为什么现在必须做这个决策）

## 决策
（我们决定什么）

## 备选方案
（考虑过什么，为什么否决）

## 后果
（正面 / 负面 / 需要承担的代价）
```

## 索引

| # | 标题 | 状态 |
|---|---|---|
| [0001](0001-use-typescript.md) | 使用 TypeScript 作为实现语言 | Accepted |
| [0002](0002-thin-cli-kernel-rendering-split.md) | 极简 CLI，内核与渲染分离 | Accepted |
| [0003](0003-event-log-single-source-of-truth.md) | 事件日志是唯一事实来源 | Accepted |
| [0004](0004-no-agent-framework.md) | 不使用 agent 编排框架 | Accepted |
| [0005](0005-small-core-loop.md) | 核心循环保持小，能力外挂 | Accepted |
| [0006](0006-symmetric-provider-tool-abstraction.md) | Provider 与 Tool 对称抽象 | Accepted |
| [0007](0007-permission-gate-before-tool-execution.md) | 每个工具执行前必过权限层 | Accepted |
| [0008](0008-static-parse-boundary-of-command-allowlist.md) | 命令白名单的静态解析边界 | Accepted |
| [0009](0009-tui-frontend-and-event-derived-view-model.md) | TUI 第二前端：前端驱动器与事件派生视图模型 | Accepted |
| [0010](0010-credential-protection-and-event-redaction.md) | 已知凭证输入面限制、事件前置脱敏与旧日志恢复预检 | Accepted |
| [0011](0011-subagent-delivery-contract.md) | 回合终止、模型停止与子任务交付契约 | Proposed |
