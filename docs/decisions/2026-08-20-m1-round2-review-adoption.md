# M1 第二轮评审的采纳结论：全管线取消语义与两处合约修复

- 日期：2026-08-20
- 问题：外部 agent 对 M1 收尾自查的第二轮评审指出五个遗留问题，哪些采纳、以什么范围落地？
- 结论：
  - **采纳并已修复**：
    1. 回合取消语义补全——loop 在权限请求前后、以及剩余 tool call 入口检查 signal；未执行的调用落盘 cancelled result（文案与「用户拒绝」明确区分），维持「每个 tool_use 必有 tool_result」的协议配对不变量。修复全部落在 loop 层，工具不感知回合取消。
    2. `maxTokens` 穿透——provider 改用 `request.maxTokens`，`AnthropicProviderConfig.maxTokens` 删除；调用参数唯一真源是 `GenerateRequest`，config 只留连接/身份。
    3. EOF 挂起提问（评审所列测试项暴露的真实 bug）——渲染层 `lineWaiter` 补听 readline `close`，stdin 关闭后挂起中的提问立即以 false 收场（fail-closed），之后的新提问直接失败不再挂死。
  - **采纳为规划修订**：M2 spec 新增「恢复语义边界」节（未知结果状态三层处理、EventLog 启动恢复、chunk 落盘决策点）；M4 spec 注明 `Sandbox` 接口不在 M4 冻结、随 M5 实践定型。
  - **暂不采纳**：立即丰富 `PermissionCallInfo`（结构化 input、副作用类别等）——M2/M3 无消费方，现在设计属于凭想象定接口（违反三次法则）；M5 做权限体系时由真实需求驱动。
- 影响：`src/core/loop.ts`、`src/provider/anthropic.ts`、`src/render/cli.ts`、`src/cli.ts`（startSession 抽取 + main 直执行守卫，为测试提供缝）；`docs/plan/milestones/m2-observability-and-recovery.md`、`m4-pluginization.md`；新增 8 个测试（总 73）。ADR-0003/0005/0006/0007 均无需修订（改动在既定边界内）。
- 备选：取消后的配对也可以依赖 derive 的 `repairUnpairedToolUses` 兜底——不选：占位文案语义是「会话被中断」，用户主动取消应诚实区分；且配对应发生在事实层（事件日志），不是派生层。
