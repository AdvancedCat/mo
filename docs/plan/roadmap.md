# 路线图

## 北极星

**mo 是一个从零构建、持续向产品级演进的 CodeAgent。** 以业界主流实现为参照，每一层能力都在真实仓库里验证工程价值。三层目标，层层递进：

1. 得到一个**能用的** CodeAgent（真实仓库里完成跨文件任务）；
2. 摸透行业实践（能对照业界主流实现讲清每个设计为什么如此）；
3. 形成**判断力**：复杂度应该放在模型、prompt 还是 harness——这是本项目最终要回答的问题。

## 目标架构

自上而下五层，M1 起按此分层编写，每层先写最简实现：

```
┌─ CLI 渲染层（最薄：stdin/stdout + 确认交互）        ← ADR-0002
├─ Agent Loop（策略层：何时终止/压缩/调度子 agent）     ← ADR-0005
├─ Context Manager（从事件日志派生消息序列）           ← ADR-0003
├─ Event Log（append-only，唯一事实来源）★核心         ← ADR-0003
├─ Tool Registry ←→ Model Provider（对称抽象）          ← ADR-0006
└─ Sandbox / 权限层（拦截在所有工具执行之前）           ← ADR-0007
```

## 里程碑总表

| 里程碑 | 主题 | 核心 DoD | 周期 | 状态 |
|---|---|---|---|---|
| [M0](milestones/m0-design-freeze.md) | 设计冻结 | ADR-0003~0007 评审为 Accepted；能徒手画出 minimal loop 数据流 | ~1 周 | ✅ 已完成 |
| [M1](milestones/m1-minimal-agent.md) | Minimal Agent | 真实仓库完成跨多文件任务；全程 trace 落盘；mini-eval 基线 | 1–2 周 | ✅ 已完成 |
| [M2](milestones/m2-observability-and-recovery.md) | 可观测与可恢复 | 杀进程后无损恢复；同 trace 可 replay 复现 | ~2 周 | ✅ 已完成 |
| [M3](milestones/m3-capability-expansion.md) | 能力扩展 | 陌生仓库完成探索型任务；上下文增长可控 | 2–3 周 | ✅ 已完成 |
| [M4](milestones/m4-pluginization.md) | 插件化 | 不改核心代码，纯配置切出 minimal/standard preset | ~2 周 | ✅ 已完成 |
| [M5](milestones/m5-sandbox-and-permissions.md) | 沙箱与权限 | 危险命令被拦截且有审计记录 | 1–2 周 | ✅ 已完成 |
| [M6](milestones/m6-evaluation-loop.md) | 评估闭环 | 能产出"改动 → 通过率"影响报告 | 持续 | ✅ 已完成 |
| [M7](milestones/m7-tui.md) | TUI 界面 | 渲染接缝经受第二前端检验；resume 历史可视化重建 | 2–3 周 | ✅ 已完成 |
| [M8](milestones/m8-session-reliability.md) | 会话记录与子任务结果 | 已知凭证不入会话与模型上下文；子任务终止原因与交付契约统一 | ~1 周 | ✅ 已完成 |
| [M9](milestones/m9-runtime-ux-and-performance.md) | 运行时体验与性能 | ViewModelStore 与双 Renderer 流式增量优化 + 性能基准；子任务进度、上下文水位与 Markdown 渲染 | 2–3 周 | 🚧 已立项 |

spec 细则见 `milestones/` 下各文件（每个都含显式 Not-in-scope）。

**M8 已完成（A1 / A2 均已合入 main，关联 ADR-0010 / ADR-0011），当前立项进入 M9。** 先完成 B1 流式视图基线与同步增量优化（[#7](https://github.com/AdvancedCat/mo/issues/7)，决策见 [2027-01-02-b1-viewmodel-streaming-design.md](../decisions/2027-01-02-b1-viewmodel-streaming-design.md)），再推进 B2 运行时反馈增强（[#15](https://github.com/AdvancedCat/mo/issues/15)）。评估 B1 期间发现的两项现有 TUI 缺陷已独立拆出追踪（[#37](https://github.com/AdvancedCat/mo/issues/37)、[#38](https://github.com/AdvancedCat/mo/issues/38)），不与性能收益混测。

| 顺序 | 规划入口 | 当前重点与验收焦点 |
|---|---|---|
| 当前里程碑 | [M9 spec · 运行时体验与性能](milestones/m9-runtime-ux-and-performance.md) | B1 同步增量状态机 + 可选 `renderDelta?` + 同机前后对照；B2 子任务进度、当前上下文水位与 Markdown 渲染 |
| 后续候选 | [M7 之后的工作计划](future-directions.md) | C1–C3 跨仓库配置/会话/项目指令，以及按反馈拉动的 D/W/K/X/P 方向 |
| 贯穿各阶段 | [评估纪律](../eval/README.md) | 固定任务集守住已有能力，新增场景单独记录真实触发和用户反馈 |

## 贯穿性纪律

1. **评估从 M1 就开始**：固定 mini-eval 从 M1 的 5 项扩到 M6 的 24 项，每个里程碑收尾必跑。新增场景与历史基线分开报告，比较时保持任务集、模型和配置口径一致。
2. **狗粮从 M1 开始**：M1 完成后用 mo 开发 mo——agent 项目最真实的测试环境。
3. **ADR 先行**：不可逆决策先有 ADR 再动手（见 [docs/adr/](../adr/README.md)）。
4. **三次法则**：第一次写死，第二次抽接口，第三次才泛化。M4 的抽象由 M1–M3 的真实痛点驱动。
5. **里程碑流程**：spec → 实现 → tag（`m1-minimal` …）→ retro（学到了什么、与业界实现的差异）。
6. **讨论结论落盘**：探讨有结论即落盘——架构级进 `docs/adr/`，一般结论进 `docs/decisions/`，范围变更改 milestone spec；落盘 + commit 是讨论结束的一部分（工作流详见根目录 `AGENTS.md`）。跨会话协作：新会话从 `AGENTS.md` 进入，按地图读取 roadmap、当前 spec 与相关决策，不依赖历史对话。
7. **文档与 Issue 分工**：`docs/plan/` 负责路线图、里程碑 spec 冻结与 Not-in-scope 边界；GitHub Issues / Milestones / Labels 负责日常待办追踪、优先级排期（`P0`–`P3`）、模块分类（`area:*`）与依赖协作（中文编写）。

## 风险清单与对策

| 风险 | 对策 |
|---|---|
| 过度设计（从零构建项目的头号杀手） | 三次法则 + 每个里程碑显式 Not-in-scope |
| 无评估盲改 | mini-eval 门禁，从 M1 强制执行 |
| 范围失焦（产品化后什么都想做） | 北极星重读：主线优先；spec 冻结范围 + 显式 Not-in-scope |
| 长期无正反馈导致弃坑 | 每个里程碑都交付能 demo 的东西；周期控制在 1–3 周 |
| 核心循环腐化 | ADR-0005 的结构性硬约束（M3/M4 的 git diff 验证）+ 300 行警示线 |
