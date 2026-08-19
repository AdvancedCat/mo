# ADR-0006：Provider 与 Tool 对称抽象

- 状态：Accepted（M0 评审通过）
- 日期：2026-08-19

## 背景

M4 的插件化目标是"模型、工具、沙箱、loop 策略皆可替换"。这个目标不需要 M1 就做插件系统，但需要 M1 就留好接口缝——事后改接口缝的成本远高于第一天的成本。而可替换性的本质条件是：模型和工具在内核眼里是同构的东西。

## 决策

1. `ModelProvider` 与 `Tool` 共享同构的抽象形态：**可枚举（list）、可描述（describe）、可调用（invoke）**。
2. M1 即定义这两个 interface 并让首批实现（单一 provider、bash / str_replace_editor）走接口，但**实现写死、不做注册机制、不做动态加载**。
3. 注册机制（ToolRegistry）与配置组合延迟到 M3/M4，由真实痛点驱动（三次法则：第一次写死，第二次抽接口，第三次泛化）。

## 备选方案

- **M1 直接做完整插件系统**：否决原因：没有三个里程碑的真实痛点做证据，接口边界必然凭想象设计，返工概率高。
- **M1 全部写死不留缝**：否决原因：M4 插件化时需要大面积手术，违背"不改核心代码"的 DoD。

## 后果

- ✅ 插件化的种子从第一天就在，M4 落地时是"长出来"而非"改出来"。
- ✅ Provider 可换（对照实验不同模型）与工具可扩共用一套心智。
- ⚠️ 接口设计过早存在失误风险——通过"只定形态、不定机制"来对冲。

## 评审记录（M0 · 2026-08-19）

对照验证，结论：**维持原决策，转 Accepted**。证据见 [docs/notes/harness-minimal-loop.md](../notes/harness-minimal-loop.md)。

- deepseek-harness：provider 与 tool 确实同层对待——都是插件树上可枚举/可描述/可调用的节点（模型适配器插件如 `llm-pi-ai`，工具插件如 `tool-bash-persistent`）。极端佐证：dsh 的一个 provider 插件就是把 pi-mono 的 pi-ai 适配过来——provider 与工具在同一注册形态下互换性真实存在。
- pi-mono：provider（StreamFn）与 tools 都通过 config 注入循环，钩子对称（`beforeToolCall` / `transformContext`）。
- 时机辨析：dsh 第一天就做完整 registry（其插件化目标需要），pi 保持极简按需生长——两者都成立，分界线是「是否把组合当作产品能力」。mo 的 M4 目标更接近 dsh，但三次法则要求先积累 M1–M3 的痛点证据；本 ADR 的「M1 只定形态、M3/M4 再做注册机制」与两个先例的演化路径一致。
- 接口形态确认：业界工具定义的公共形状就是 `name + description + parameters(JSON Schema)`，与本 ADR 的 list/describe/invoke 形态一致。
