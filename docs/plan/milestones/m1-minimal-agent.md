# M1 — Minimal Agent

- 状态：✅ 已完成（2026-08-19）
- 预估周期：1–2 周（实际 1 天——全程 agent 辅助开发）
- 前置依赖：M0 完成

## 目标

构建最小可用形态：**一个 while 循环 + 两个工具**（业界 minimal toolset 的共识配置），得到第一个能在真实仓库里干活的 CodeAgent。

## In Scope

- [x] 核心 agent loop（独立成文件；300 行警示线，见 ADR-0005）——165 行
- [x] `ModelProvider` / `Tool` 两个 interface + 首批写死实现（ADR-0006：只定形态，不做注册机制）
- [x] 工具一：`bash`——持久 shell（cwd 与环境变量跨调用保持）
- [x] 工具二：`str_replace_editor`——view / create / str_replace 三动作
- [x] 流式输出（流式解析 tool call 增量）
- [x] 权限门禁 v0：所有工具执行前走唯一通道，交互式 y/n 确认（ADR-0007）
- [x] KernelEvent 流 + stdin/stdout 渲染层（ADR-0002）
- [x] trace 落盘（格式可以粗糙，append-only 即可，M2 再正式化）
- [x] **mini-eval 任务集**：人工挑选 5 个固定任务，建立通过率基线——5/5（见 [docs/eval/runs/](../../eval/runs/)）
- [x] 系统提示词 v1（参考业界提示词工程实践）

## Not in Scope

- ❌ 上下文压缩 / 截断策略（M2）
- ❌ 子 agent、新工具、ToolRegistry（M3）
- ❌ 多 provider、插件机制（M4）
- ❌ 并行工具调用、中断恢复（interrupt）
- ❌ 结构化 TUI

## DoD

1. ✅ 在一个真实仓库（非 toy 仓库）完成一个**跨多文件**的修改任务，全程人工监督不超过 3 次干预——mo 在自身仓库完成 args.ts 抽取重构（3 文件、11 测试、tsc+vitest 绿），**0 次干预**（commit 0adad0f，trace `traces/dod-20260819.jsonl`）
2. ✅ 全程 trace 落盘，事后能逐事件回看——seq 单调、tool_call 全配对、权限决策全留痕（回放脚本验证）
3. ✅ mini-eval 5 任务有通过率数字——**5/5 基线**（glm-5.3，--yes，token/耗时/调用数见 runs 记录）
4. ✅ loop 独立成文件，不 import 任何工具 / provider / 渲染的实现细节；**165 行 < 300 警示线**

## 学习目标

- tool calling 协议的工程细节：流式解析、参数校验、错误回填（把错误作为 tool result 喂回去）
- 持久 shell 的坑：超时处理、交互式命令（如 `vim`）的防护、输出截断
- str_replace 的失败模式（多处匹配 / 零匹配）与错误消息设计——错误消息就是给模型的"接口文档"
- 第一次真实体会：哪些复杂度其实应该在 prompt 里

## Retro（2026-08-19）

> 工程细节与证据层见 [docs/notes/m1-notes.md](../../notes/m1-notes.md)（协议实测差异、marker 协议坑、T001 自纠错证据链、T004 三轮措辞演化）。

### 结果

一个 165 行的 while 循环 + 两个工具，在真实 API 上全链路可用：mini-eval 5/5，狗粮任务 0 干预完成。M0 蓝图（数据流图、消息形状、终止条件清单）与实现的映射关系 1:1，"照图施工"成立——**设计冻结的投资回报立竿见影**。

### 学习目标的回答

1. **tool calling 协议**：手写 SSE 解析器吃透了 `input_json_delta` 增量拼接、`message_start/delta/stop` 生命周期、thinking 块的静默丢弃。GLM 端点两个非标准点：`message_start.usage.input_tokens` 恒为 0（真实数在 `message_delta`）、`glm-5.3[1m]` 变体名不存在——都是只有真连才知道的协议细节。错误回喂回路在 T001 被实证：3 次工具错误（create 撞已有文件 / 未 view 先编辑 / require 缺 `.js`）全部自纠错，一次没崩。
2. **持久 shell**：无 PTY 路线（dsh 是 PTY+marker，我们是 pipe+marker）验证成立——交互式命令天然无法作恶，前缀拦截只做提示性防呆；真实踩到的坑反而是 macOS bash 3.2 的多字节变量名 bug（`$work）` 把全角括号吞进变量名），eval runner 崩在这上面。
3. **str_replace 失败模式**：零匹配/多匹配/未 view 三类错误文案照 dsh/pi 共识写，实测模型都能据此自纠错。view-before-edit 防呆实际拦住了模型一次投机。
4. **复杂度该在 prompt 里**：T004 的答案格式指令改了三轮才稳定——v1 抽象描述被字面理解、v2 给示例被照抄前缀、v3 无示例+显式警告才过。**结论：对格式约束，示例是强先验、抽象描述是弱先验，两者都会错；真正稳的是让验收宽容格式多样性**（M2 起任务设计原则）。

### 与业界实现的差异（对照 dsh/pi）

| 维度 | mo M1 | 业界 | 评价 |
|---|---|---|---|
| bash | pipe + marker，无 PTY | dsh：PTY + marker | 简化合理；交互命令防护换了个位置 |
| chunk 落盘 | 不落（内存广播） | dsh：token 级落盘 | M1 按 ADR-0003 修正案推迟；M2 与流式恢复一起再评估 |
| 流式解析 | 手写 fetch+SSE | dsh/pi：SDK 或手写 | 学习目的达成 |
| 工具执行 | 串行 | dsh：分组并行池 | 模型实际一发多 tool_use（T001 trace），串行执行无碍；M3 再上并行 |

### 接缝层报告（ADR-0005 要求）

loop 165 行（警示线内）；接缝层共 ~1690 行：provider 322 / tools 525 / core 其他 432 / render 105 / cli+args 201 / prompt 51 / gate 54。复杂度如设计预期长在循环外，无向 loop 迁移的迹象。

### 遗留到 M2 的债

- abort 时流中的半条 assistant 消息直接丢弃（不入日志）——resume 语义需要决定「丢弃」还是「落盘截断标记」
- derive 的配对守卫只修最后一条 assistant 消息（串行执行下的充分假设，M3 并行时要重审）
- 事件文件内 seq 有空洞（chunk 消耗 seq 不落盘）——已在代码注释文档化，M2 若落 chunk 自然消除
- mini-eval 5/5 区分度不足，M2 按只增不换补难任务

### 收尾后自查补记（2026-08-20）

M1 收尾后的严格自查发现三项缺口，均已当日修复（详见对应 commit 与 `docs/eval/runs/` 修订记录）：

1. **系统提示词未落盘**——违反 ADR-0003 明文（「系统提示词……全部入流」），且含日期/git 快照等会话期信息、事后无法从代码重建，是 M2 replay 的硬前提。已修复：`session/start` 事件携带 `systemPrompt` 全文。此缺口在实现时与收盘自查时均未被发现，暴露事件 schema 缺乏与 ADR 的对照检查。
2. **REPL 模式从未真机验证**（所有实测都在 `-p` 模式）。补测 5 场景（多轮/Ctrl-C 两阶段/Ctrl-D/y-n 回显）发现两个真 bug 并修复：权限提问挂起时 Ctrl-C 无法打断 `rl.question` 导致回合卡死（改为渲染层自管行等待者 + gate 接收 signal，fail-closed deny 回喂）；Ctrl-D 优雅退出缺失。
3. **tag 后核心代码变更未回归**——收尾 tag 后又有 src 改动（.env、readline 修复）但未重跑 mini-eval，基线与代码版本脱钩。已用最终任务集单批次完整重跑钉死基线并迁移 tag。
