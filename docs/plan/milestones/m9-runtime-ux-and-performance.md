# M9 — 运行时体验与性能

- 状态：🚧 已立项（2027-01-02；B1 技术方案已定案，待开工）
- 预估周期：2–3 周
- 前置依赖：[M7](m7-tui.md)（TUI 与 ViewModel）、[M8](m8-session-reliability.md)（A2 子任务交付契约 #6 已完成）
- 关联决策：[B1 ViewModelStore 流式增量优化方案](../../decisions/2027-01-02-b1-viewmodel-streaming-design.md)
- GitHub Milestone：`M9: Runtime UX & Performance`（[#7](https://github.com/AdvancedCat/mo/issues/7)、[#15](https://github.com/AdvancedCat/mo/issues/15)）

## 目标

在不触碰内核核心循环（[ADR-0002](../../adr/0002-thin-cli-kernel-rendering-split.md)、[ADR-0005](../../adr/0005-small-core-loop.md)）的前提下，解决长会话和高频流式输出下的渲染开销问题，并补齐运行中的关键可观测反馈（子任务实时进度、当前上下文占用水位与可读的 Markdown 展示），让用户**在长任务里看清进展、操作保持流畅**。

## In Scope

### B1 · 优化 ViewModelStore 流式更新开销并建立性能基准（[#7](https://github.com/AdvancedCat/mo/issues/7)）

遵循 [2027-01-02-b1-viewmodel-streaming-design.md](../../decisions/2027-01-02-b1-viewmodel-streaming-design.md) 的 3-PR 切片方案：

- [ ] **PR 1 · 基线与三层等价性护栏**：建立可复现的分层基准（空历史、固定 1k 历史、空输出行式、不绘制 TUI、恢复冷启动；记录 1k / 2k / 4k 片段累计中位数、单次更新 P50/P95/P99、Store 残留 chunk 数与固定 GC 口径 `heapUsed` 增量）；建立纯投影逐前缀、渲染消费（补齐实时 chunk → `assistant/message` 交接覆盖）与前端生命周期三层护栏。
- [ ] **PR 2 · 同步增量派生与双 Renderer 增量消费**：将 [view-model.ts](../../../src/render/view-model.ts) 抽为唯一投影状态机（`buildViewModel` 与 `ViewModelStore` 共享同一实现）；在消息完成、取消、报错收尾时释放已完成原始 `assistant/chunk` 信封；`snapshot()` 按需物化并隔离可变对象；`Renderer` 新增可选 `renderDelta?(delta: ViewModelDelta)`，改造 `CliRenderer` 与 `TuiRenderer` 消除文本热路径的历史全量扫描与工具列表重复过滤。
- [ ] **PR 3 · 按数据驱动的绘制优化与真机验证**：基于 PR 2 实测结果，按需为 `HistoryStreamComponent` / `ToolResultOverlayComponent` 增加按终端宽度缓存的换行优化（处理活跃末行与 `resize`）；在真实终端验证长输出流畅度与取消响应（分开记录按键→`AbortSignal` 与 provider 延迟）。

### B2 · 运行时反馈增强（[#15](https://github.com/AdvancedCat/mo/issues/15)）

- [ ] **子任务实时进度**（依赖已完成的 A2 / #6）：从 `subagent/started` 到 `subagent/end` 展示运行状态、耗时与工具调用数，结束时呈现实际交付结果，取消后停止刷新；主对话仍不灌入子任务全文。
- [ ] **当前上下文占用水位**：状态栏在既有累计用量与最近压缩水位基础上，新增当前上下文估算及其分母，明确区分压缩阈值与模型窗口；压缩前后及恢复后均与 [context-manager.ts](../../../src/core/context-manager.ts) 同口径；模型窗口未知时不展示虚假精确百分比。
- [ ] **Markdown 渲染**：优先支持代码块、行内代码与列表；用 CJK 宽字符、未闭合代码块、窄屏 `resize` 与历史恢复验证换行与复制；样式不影响非 TTY / `-p` 输出。
- [ ] **人审与列表体验评估**：按真实使用痛点评估人工审批 `inputPreview` 截断长度及 `TodoWrite` 可视化展示。

## Not in Scope

- ❌ `ContextManager` / `deriveMessages` 增量派生（M2 retro 遗留项，与 B1 属于不同消费路径，留待独立评估）。
- ❌ 修改 `EventLog` schema、持久化 `assistant/chunk` 或删除持久化消息中的 `sourceEventSeqs`。
- ❌ B1 首版不引入跨事件异步文本定时批处理队列（复用 `pi-tui` 既有 16ms 合帧与行式同步语义）。
- ❌ 跨仓库配置/凭证分层（C1）、`.mo/sessions/` 迁移（C2）与 `AGENTS.md` 自动加载（C3）——留待 M10。
- ❌ 执行中 steering / follow-up 排队输入（D）、Web 前端（W）、工具结果召回与项目记忆（K）、生命周期插件钩子（X）、第二 Provider（P）。
- ❌ 评估 B1 期间发现的两项现有 TUI 缺陷已独立拆出追踪，不与 M9 性能收益混测：
  - [#37](https://github.com/AdvancedCat/mo/issues/37)：`TuiRenderer.ask` 激活权限确认前未触发渲染，子任务审批存在不可见误批窗口；
  - [#38](https://github.com/AdvancedCat/mo/issues/38)：TUI 打开 `Ctrl-O` 工具结果详情屏时按 `Ctrl-C` 无法中止当前回合。

## DoD

1. **B1 性能与内存**：附同机优化前后分层对照数据——Store 空历史 `4k / 2k ≤ 2.5×`，两个内置 Renderer 文本热路径消除二次增长，报告单次更新 P50/P95/P99；消息完成/取消/报错后 Store 持有已完成原始 chunk 信封数为 `0`，附固定 GC 口径 `heapUsed` 增量。
2. **B1 正确性与安全边界**：代表性前缀语义差异为 `0`，旧 `snapshot()` 不被后续 `append` 污染；流式文本无重复、丢失、乱序或退出后延迟输出；不合并或记录未跨片段脱敏的 `tool-call-delta`；恢复保持 [ADR-0009](../../adr/0009-tui-frontend-and-event-derived-view-model.md) 与 [ADR-0011](../../adr/0011-subagent-delivery-contract.md) 语义。
3. **B1 真机响应**：真实终端长输出流畅，权限审批不阻塞等待下一批文本；取消响应分两段报告（按键→`AbortSignal` 建议 P95 ≤ 100 ms，区分 provider 延迟）。
4. **B2 运行反馈**：状态栏当前上下文水位与 `ContextManager` 同口径一致（窗口未知时不虚报百分比）；子任务进度在完成与取消后正确收敛；Markdown 渲染通过 CJK 宽字符、未闭合代码块、窄屏 `resize` 与 `resume` 验证，非 TTY / `-p` 输出保持纯净。
5. **架构与回归门禁**：B1 期间 `src/core/` 零改动；全里程碑满足 `pnpm run arch`、`pnpm run typecheck`、`pnpm test` 全绿；`-p` 退出码与非 TTY 回退不变；收尾按[评估纪律](../../eval/README.md)跑固定回归集并落盘 retro。

## 阶段划分

| 阶段 | 内容 | 关联 Issue | 状态 |
|---|---|---|---|
| B1-P1 | 分层性能基线 + 三层等价性护栏 | [#7](https://github.com/AdvancedCat/mo/issues/7) | ⏳ 待开工 |
| B1-P2 | 单一投影状态机 + chunk 释放 + 可选 `renderDelta?` + 双 Renderer 增量消费 | [#7](https://github.com/AdvancedCat/mo/issues/7) | ⏳ 待开工 |
| B1-P3 | 按实测决定绘制缓存优化 + 真机长输出与取消验证 | [#7](https://github.com/AdvancedCat/mo/issues/7) | ⏳ 待开工 |
| B2 | 子任务实时进度 + 当前上下文水位 + Markdown 渲染 + 人审/列表体验评估 | [#15](https://github.com/AdvancedCat/mo/issues/15) | ⏳ 待规划细化 |
| 收尾 | 固定 mini-eval 回归、文档/retro 落盘与 `m9-*` tag | — | ⏳ 待开工 |
