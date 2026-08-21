# M2 特性分支第五轮评审的采纳结论：四项全采纳（4 P2）

- 日期：2026-08-20
- 问题：第四轮修复后的再次评审给出 4 个 P2，覆盖 replay 组合场景、fork 容错、模型漂移与参数校验。
- 结论：**四项全部采纳并已修复**，全部复现/代码确认。

## 采纳明细

| # | 问题 | 复现验证 | 修复 |
|---|---|---|---|
| F1 | replay 恢复无损断言用**压缩前**的 prevDerived 做基线：同一区间同时含 compaction 与 resume 时，合法的压缩改写被误归因于恢复（两轮历史场景实测 `公共前缀仅 0 条`）；上轮新增测试只有一条历史 assistant（lastAssistantIdx=-1）绕过了断言；且覆盖最后一条 assistant 的条件应为 `cp > lastAssistantIdx`（cp=k 覆盖下标 [0,k)），原 `>=` 差一 | ✅ 构造确认 | 基线改为**恢复事件之前一刻**的派生（`derive(seq < resumeEvent.seq)`，压缩已生效）；off-by-one 修正为 `>`。新测试构造「两轮历史 + 保留区非空的压缩 + 恢复」，断言走到 `cp > lastAssistantIdx` 的实质路径 |
| F2 | `readSessionStart` 已容忍撕裂，但 `forkToFile` 仍用严格 `readEventFile`：同一条可 resume 的 kill -9 trace 无法 fork（`Unterminated string`） | ✅ 代码路径确认 | `readEventFileTolerant` 从 event-log.ts 导出为共享只读入口，forkToFile 改用它——残缺行被丢弃、不进拷贝前缀、不修改源文件。真机验证撕裂 trace fork 成功 |
| F3 | resume/fork 不沿用原 trace 的 `session/start.model`：`MO_MODEL` 或默认值变化时静默切换模型，systemPrompt 声明旧模型而实际用新模型，事件流无审计 | ✅ 代码路径确认 | 默认沿用 `start.model`（覆盖 env/默认值的漂移）；显式 `--model` 与原模型不同时明确拒绝（换模型请开新会话——日志=事实）。真机验证两种路径 |
| F4 | `--resume`/`--fork`/`--replay` 等缺值时 `rest.shift()` 得 undefined：单独出现被当普通新会话启动，后跟 flag 会把 flag 当文件路径吞掉 | ✅ 复现确认 | `needValue` 统一必填值读取：缺值或值以 `--` 开头即报错（单横杠开头允许——`-p "-x"` 是合法 prompt）。应用于全部带值 flag |

## 五轮评审的收尾观察

1. **验证器的组合场景盲区是递归出现的**：第三、四、五轮的 replay finding 全是「区间内事件组合」问题（压缩+合并、压缩+恢复、多轮+压缩+恢复）——单 feature 的断言在 feature 交织时口径漂移。教训：**断言的基线必须与「被验证事件发生前一刻」的系统状态对齐**，而不是与「上一个同类事件」对齐。
2. **同一数据的读取路径必须共享容错策略**：撕裂容忍散落在三处（readSessionStart 首行、EventLog load、forkToFile 全量），前两处容错第三处严格就出洞——收敛为「字节级容错读取」共享入口。
3. **恢复语义的完整性清单在评审驱动下逐步成型**：cwd（第三轮）、模型（本轮）都属「会话绑定的环境」，凡是从 trace 恢复的东西都要么沿用、要么显式拒绝并说明——这份清单（cwd/model/systemPrompt/工具状态）已隐含在代码结构里，M3 若加新的会话绑定项按此模式处理。

- 影响：`src/core/replay.ts`（恢复基线+off-by-one）、`event-log.ts`（导出容错读取）、`resume.ts`（forkToFile 容错）、`cli.ts`（模型沿用）、`args.ts`（needValue）；新增 4 个测试（总 123）；撕裂 fork、模型沿用/拒绝、缺值报错均真机验证；replay 回归通过。
