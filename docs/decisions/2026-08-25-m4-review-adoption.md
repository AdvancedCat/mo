# M4 评审轮采纳记录（终审）

- 日期：2026-08-25；评审基准 main..HEAD（5 commits），合并前终审
- 流程：review-branch 三段式；理解陈述与疑惑点经所有者逐条答复后评审（本文件即处置落盘）
- 机器验证复跑：loop.ts 0 diff、src/tools/ 0 diff、194 测试全绿、typecheck OK；新增真机验证 fork 双路径（插件漂移拒绝 / 带同一插件成功）

## 发现与处置

| # | 发现 | 所有者裁定 | 处置 |
|---|---|---|---|
| 1 | `preset.loop.maxIterations` 不传导子 agent 回合（压缩参数传导、loop 参数不传导，边界不一致） | 「应该是遗漏了」 | **已修**：`ToolContext.loop` 必填，catalog 的 agent 工厂传导（`agent.ts` 保持零 diff）；新增行为用例钉「子回合按传入上限提前收场」（tests/agent.test.ts）。`maxTokens` 子回合仍用默认——传导需动 agent.ts 违反本里程碑「src/tools/ 零 diff」纪律，留待真实痛点（三次法则），边界已在 docs/plugins.md 声明 |
| 2 | docs/plugins.md 暗示「显式 `tools` 可精确控制（排除）插件」，实现是无条件 append | 「以代码实现为准」 | **已修文档**：改为「总是追加、要控制激活面就不要加载」；补充「插件工具名可写进 subagentTools」（实现本就支持：目录合并后解析） |
| 3 | 插件工厂双调用（探针+实例化）的「构造期无副作用」约定未落文档 | 「以代码实现为准」 | **已补文档**：插件接口段显式约定构造期不得访问 ctx 运行时对象、不得有副作用，资源准备放 invoke 内惰性做 |
| 4 | README 写「进行中」，spec/roadmap 已「已完成」 | 「合码前完成状态更新即可」 | **已修**（README） |
| 5 | `--config` 的 `loop` 是整体替换非逐字段合并，文档未说明 | （随 #2 一并） | **已补文档**（loop 行注明整体替换 + #1 的传导边界） |
| 6 | v1/v2 提示词共享段落字面重复 | — | 确认过设计，无动作：kickoff §6 既定「v1 = M1 原文恢复」，抽共享段会破坏 M1 基线对齐 |

## 其余维度结论

与 ADR-0003/0005/0006/0007 无冲突；spec DoD 四条证据核验属实；Not-in-scope 无越界；commit/spec/eval 三方数字一致；验证三律落实（eval 同口径对比、装配错误全暴露在装配期、presetSnapshot 单点投影）。除上表外未发现问题。
