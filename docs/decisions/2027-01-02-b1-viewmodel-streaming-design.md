# B1 ViewModelStore 流式更新优化与性能基准设计方案

- 日期：2027-01-02
- 问题：在开工 [Issue #7](https://github.com/AdvancedCat/mo/issues/7)（B1）前，需先核实当前「事件 → ViewModel → Renderer → 终端绘制」链路的真实瓶颈、边界风险与接口取舍，避免只改局部或引入异步/脱敏回归。
- 结论：
  1. **瓶颈覆盖整条渲染链路，而非仅 `ViewModelStore`**：在 Apple M2 Pro / Node v26.15.1 的只读合成实测中，`ViewModelStore` 空历史下 1k/2k/4k 片段累计耗时中位数分别为 14.38 / 58.49 / 259.44 ms（4k/2k = 4.44×），1,000 条历史消息下为 3.69×；此外 `CliRenderer.render()` 与 `TuiRenderer.render()` 每次均全量扫描 `entries`（TUI 还额外 `reduce` 求 `lastSeq` 与每事件 `filter` 工具列表），`HistoryStreamComponent.render(width)` 每帧重 wrap 全部历史行（20 万中文字符单帧约 24 ms，已超 `pi-tui` 16 ms 合帧间隔）。因此必须将双 Renderer 扫描与按需绘制优化纳入分层基准与 DoD。
  2. **单一投影状态机（验证三律）**：将 `src/render/view-model.ts` 中的事件处理逻辑抽为唯一增量状态机；`buildViewModel(events)` 从空状态依次喂入事件生成快照，`ViewModelStore` 持有同一实例持续推进，避免手写两套状态机导致语义漂移。
  3. **最小向后兼容的 `Renderer` 增量接口**：保持 `src/core/` 零改动，保留 `prime()` / `render()` / `ask()` 与可选生命周期，新增可选 `renderDelta?(delta: ViewModelDelta): void`。两个内置 Renderer（`CliRenderer`、`TuiRenderer`）消费增量条目与确实变化的状态/工具结果，文本热路径不再扫描历史；未实现 `renderDelta` 的消费者自动回退 `render(snapshot())`。
  4. **首版保持同步，暂缓跨事件异步文本批处理队列**：`@earendil-works/pi-tui@0.85.1` 的 `requestRender()` 已具备 `process.nextTick` + 16 ms 最小间隔合帧，且 `EventLog` 广播、行式回合收尾与 `-p` 退出均依赖同步语义。首版不做跨事件异步定时器，避免末尾丢字、乱序、异常逃逸 `EventLog` 同步隔离及双重限流。
  5. **明确 `snapshot()`、chunk 释放与脱敏边界**：
     - 在消息完成（`assistant/message`）、中途取消与 provider 报错（无 `assistant/message`）三条路径上均正确释放已完成原始 `assistant/chunk` 信封，不删持久化 `sourceEventSeqs`；
     - `snapshot()` 按需物化并隔离可变聚合对象（后续 `append` 不污染旧快照），允许已完成片段折叠为最终消息，同时保住实时不重复输出与恢复完整重建语义；
     - 仅处理已脱敏的可显示文本，禁止合并或记录未经过跨片段缓冲脱敏的 `tool-call-delta` 参数增量（防还原被拆分的敏感凭证）。
  6. **3-PR 切片与独立缺陷拆分**：拆为 PR 1（分层基线 + 纯投影/渲染消费/生命周期三层等价性护栏，补齐 `tests/view-model.test.ts` 未覆盖实时 chunk→最终消息交接的缺口）→ PR 2（同步增量状态机 + chunk 释放 + 可选 `renderDelta?`）→ PR 3（按 PR 2 数据驱动的 TUI 换行缓存与真机验证）。评估期间复现的两项现有 TUI 缺陷独立开 Issue 追踪，不与性能收益混测：[#37](https://github.com/AdvancedCat/mo/issues/37)（`TuiRenderer.ask` 激活确认框前未显式 `requestRender()`）与 [#38](https://github.com/AdvancedCat/mo/issues/38)（`Ctrl-O` 详情备用屏下 `Ctrl-C` 无法中止当前回合）。
- 影响：`docs/plan/roadmap.md`、`docs/plan/future-directions.md`、`docs/plan/milestones/m9-runtime-ux-and-performance.md`、GitHub Issue #7 / #37 / #38；后续 PR 1–3 将涉及 `src/render/{view-model,view-model-store,types,cli,tui}.ts` 与 `tests/`，`src/core/` 保持零改动。
- 备选：
  - **仅优化 `ViewModelStore` 内部、继续向 `Renderer.render()` 传全量 `ViewModel`**：否决——两个内置 Renderer 仍会在每个 chunk 上全量扫描 `entries`（TUI 还会全量 `filter` 工具调用），热路径仍呈二次增长。
  - **在 `ViewModelStore` 引入 16ms 异步定时器批处理文本**：首版否决——与 `pi-tui` 自身合帧重叠，且破坏 `EventLog` 同步异常隔离与 `-p`/行式退出时的同步刷新契约，复杂度高于收益；仅在同步增量与换行缓存仍无法满足真机指标时再重评。
  - **在 `ViewModelStore` 中另写一套独立增量逻辑、保留原 `buildViewModel` 独立演进**：否决——违反「同一语义只有一个实现」，未来维护 ADR-0011 交付状态、压缩水位、权限关联等字段时极易漂移。
