# ADR-0005：核心循环保持小，能力外挂

- 状态：Accepted（M0 评审通过）
- 日期：2026-08-19

## 背景

agent 的本质是一个 while 循环：上下文 → 模型 → 工具调用 → 执行 → 结果回填 → 循环。业界实践与学术研究（SWE-agent 的 ACI 实验）都表明：loop 本身几百行就该写完，两个精设计的工具就能完成大量真实任务。工程实践中最常见的腐化路径是：每个新特性都往 loop 里塞一个 if。

## 决策

1. 核心 loop 以"**一次能装进脑子**"为精神边界，期望行数随里程碑**稳中有降**；**300 行是警示线（tripwire），不是上限**——超出不算违规，但必须在当期 retro 中记录增长原因与是否接受（documented exception）。度量口径：loop 编排文件本身，不含 provider、工具实现、权限、渲染的实现细节（它们是外挂件）。
2. 一切新能力（新工具、压缩策略、子 agent、调度）以**工具定义、策略对象或插件**的形式挂在循环外。
3. 防腐化的**硬约束只有两条**，均为 git diff 可验证的结构性检查：M3 的"新工具加入不改核心 loop 一行"、M4 的"不改核心代码、纯配置切出 minimal / standard preset"。行数警示线只是自律装置，不是验收标准——行数是"认知可装载性"的代理指标，作硬上限会激励压缩写法、无意义拆分、把复杂度藏进 provider 等错误行为。

## 备选方案

- **loop 内按特性分支处理**：短期最快。否决原因：多运行形态的正确实现路径是外部组合而非改 loop；loop 一旦开始为特性长出分支，可测试性与稳定性同时崩塌。

## 后果

- ✅ 核心永远可整体装进脑子，理解与维护成本最低。
- ✅ 多 preset 形态（minimal / standard）在同一内核上天然成立。
- ⚠️ 某些特性的实现路径会变绕（必须走"外挂"而非"内联"）——这是刻意选择的约束。

## 评审记录（M0 · 2026-08-19）

对照验证，结论：**维持原决策，转 Accepted**，且警示线必要性被证据强化。证据见 [docs/notes/harness-minimal-loop.md](../notes/harness-minimal-loop.md)。

- 《Building Effective Agents》："Agents... are typically just LLMs using tools based on environmental feedback in a loop... their implementation is often straightforward."
- pi-mono：核心循环单文件 796 行（含注释与两套工具执行策略）即全部 agent 语义——「一次装进脑子」工程上成立。
- 反例警示：dsh 循环本体仅 496 行，但 "everything is a plugin" 使同包接缝层膨胀至 713 + 289 行、全仓 ~50 包。**循环本体不等于循环周边**：本 ADR 的度量口径（只算 loop 编排文件）正确，但 M3/M4 引入组合机制时，retro 必须一并报告接缝层增长，防止复杂度从 loop 迁移到接缝后隐身。
- 「能力外挂」的佐证：Claude Code 2.0 相比 1.x 删掉 MultiEdit 与 LS 工具、系统提示词整体瘦身（lint 强制等段落删除）——工具与提示词在循环外增删，循环不动。
