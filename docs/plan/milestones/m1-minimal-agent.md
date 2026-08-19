# M1 — Minimal Agent

- 状态：未开始
- 预估周期：1–2 周
- 前置依赖：M0 完成

## 目标

构建最小可用形态：**一个 while 循环 + 两个工具**（业界 minimal toolset 的共识配置），得到第一个能在真实仓库里干活的 CodeAgent。

## In Scope

- [ ] 核心 agent loop（独立成文件；300 行警示线，见 ADR-0005）
- [ ] `ModelProvider` / `Tool` 两个 interface + 首批写死实现（ADR-0006：只定形态，不做注册机制）
- [ ] 工具一：`bash`——持久 shell（cwd 与环境变量跨调用保持）
- [ ] 工具二：`str_replace_editor`——view / create / str_replace 三动作
- [ ] 流式输出（流式解析 tool call 增量）
- [ ] 权限门禁 v0：所有工具执行前走唯一通道，交互式 y/n 确认（ADR-0007）
- [ ] KernelEvent 流 + stdin/stdout 渲染层（ADR-0002）
- [ ] trace 落盘（格式可以粗糙，append-only 即可，M2 再正式化）
- [ ] **mini-eval 任务集**：人工挑选 5 个固定任务，建立通过率基线
- [ ] 系统提示词 v1（参考业界提示词工程实践）

## Not in Scope

- ❌ 上下文压缩 / 截断策略（M2）
- ❌ 子 agent、新工具、ToolRegistry（M3）
- ❌ 多 provider、插件机制（M4）
- ❌ 并行工具调用、中断恢复（interrupt）
- ❌ 结构化 TUI

## DoD

1. 在一个真实仓库（非 toy 仓库）完成一个**跨多文件**的修改任务，全程人工监督不超过 3 次干预；
2. 全程 trace 落盘，事后能逐事件回看；
3. mini-eval 5 任务有通过率数字（无论多低，这是基线）；
4. loop 独立成文件，不 import 任何工具 / provider / 渲染的实现细节；行数在警示线（300 行）内，或已有 retro 书面豁免。

## 学习目标

- tool calling 协议的工程细节：流式解析、参数校验、错误回填（把错误作为 tool result 喂回去）
- 持久 shell 的坑：超时处理、交互式命令（如 `vim`）的防护、输出截断
- str_replace 的失败模式（多处匹配 / 零匹配）与错误消息设计——错误消息就是给模型的"接口文档"
- 第一次真实体会：哪些复杂度其实应该在 prompt 里

## Retro

（完成后填写）
