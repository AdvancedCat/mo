# M2 开工决策：schema 版本化、chunk 落盘、恢复三层语义的落点

- 日期：2026-08-20
- 问题：M2 spec「开工前需定案」列出两个决策点（EventLog 启动恢复、chunk 是否落盘）；开工把 spec 恢复语义表格进一步落成实现决策。
- 结论：

## 1. chunk 不落盘（采纳 spec 倾向）

- chunk 的唯一消费者是渲染层（流式显示）；resume / replay / fork 所需的一切信息都在 `assistant/message`。
- `sourceEventSeqs` 语义固化为**本进程内的因果链**：跨进程后成为悬空引用，仅供审计，不参与任何派生。
- token 级 replay（dsh 路线）对本项目学习目标是过度投资，不追。

## 2. EventLog 启动恢复

- 构造时从文件读全部事件重建 store；`nextSeq = max(seq) + 1`。
- 加载校验：文件内 seq 严格单调（空洞合法——chunk 消耗 seq 不落盘）；首事件必须是 `session/start`。
- resume 后新事件直接续在原文件尾部（同一条流继续长）；fork 则拷贝前缀到新文件。

## 3. schema 版本化（学习目标「怎么设计才不改旧流」的 v0 答案）

- 信封加 `v` 字段，当前 `1`；读取时缺失视为 1（M1 文件兼容，M1 事件形状 = v1）。
- 演进规则：**新增事件类型不 bump**（旧读取代码对未知类型透明跳过，derive 已是 default-跳过）；**修改已有事件的 data 形状才 bump**，读取层按 v 分派解析。
- 事件类型全集作为活文档维护在 `src/core/types.ts`，每类带用途注释。

## 4. 恢复三层语义的落点（spec 表格的实现化）

- **可恢复层**：事件流重放即得，无额外工作。
- **未知结果层**：`tool/started`（含完整 input）在工具执行前入流；resume 启动时对「有 started 无 result」的调用**在事件日志层**合成 isError result（文案区分「结果未知，请验证副作用」与「未执行」），回喂由模型自行验证（重新 view / 重跑幂等命令）。不自动重试——重放不可幂等命令比让模型验证更危险。配对修复必须发生在事实层（事件日志），不是派生层兜底（与 M1 第二轮评审「cancelled result」决策同哲学）。
- **工具内部状态层**：新进程天然重置（bash 冷 shell、viewedFiles 空），无需代码搬运状态；`state/reset` 事件如实记录重置；`context/inject`（reason: resume）注入一条对模型可见的恢复说明（shell 已重置、哪些调用结果未知），derive 投影为 user 消息。

## 5. fork / replay 形态

- `--fork <file> [--at <seq>]`：拷贝 `seq <= at` 前缀到新 trace 文件，`session/fork` 事件记录来源与切点，然后走 resume 启动路径（复用同一段恢复代码）。`--at` 缺省 = 文件尾。
- `--replay <file>`：**本地确定性验证器**——不调 API、不执行工具。逐条 `assistant/message` 前重派上下文，与原请求逐字节比对；同时校验 seq 单调、tool_use↔tool_result 全配对。「模型收到的上下文逐字节一致」验证的是派生确定性，模型侧输出确定性不由 harness 保证（有温度），不追求。

## 6. compaction v0

- 触发（**2026-08-20 实测修订**）：派生上下文的**估算 tokens**（JSON 字符数 / 3）超过阈值（`MO_COMPACT_AT`，默认 50k 估算 tokens）。原计划用 API 报的 `usage.inputTokens`，实测 GLM 端点 `message_delta` 的 input_tokens 语义不可靠（729→79 跳变，疑似增量/缓存值），低估会导致永不触发；字符估算完全在 harness 控制内，偏高估算只偏早触发（多一次摘要调用），是安全方向的误差。API 值仍记录在 `compaction/start` 里供对账。检查时机：每次迭代派生前。
- 截断点必须落在安全边界：cut 点选在被保留消息区之前的 `assistant/message` 起点处，保证 tool_use↔tool_result 不被切开；保留最近消息的字符预算 `MO_COMPACT_KEEP_CHARS`（默认 60k chars）。
- 摘要：一次独立 provider 调用生成（业界做法，Claude Code auto-compact 同款）；产物全文记录在 `compaction/end` 事件里，原始请求可从 cut 前事件重建，摘要生成的中间过程不单独入流（够用即可）。
- 事件对：`compaction/start`（trigger/stats）→ `compaction/end`（{ summary, cutSeq }）。derive 投影规则：`compaction/end` 之后，`seq <= cutSeq` 的可见事件跳过，原位替换为摘要消息（user 角色承载，内容注明是系统压缩摘要）——即 dsh 的 `surfaceOp: replace` 语义：日志保留、投影替换。被丢弃内容在事件流中可查（DoD 3）。

## 7. 工具结果截断（保留头尾）

- bash：16k 上限从「只留尾部」改为「头 8k + 尾 8k」（错误在尾部、banner/路径在头部）。
- loop 层兜底：`tool/result` 入流前超过 32k 字符的结果截为头尾各 16k（防事件文件爆炸；工具内部截断是第一道，这是第二道）。

- 影响：`src/core/types.ts`、`event-log.ts`、`loop.ts`、`derive.ts`（或其上位 context-manager）、`cli.ts`、`args.ts`、`tools/bash.ts`；新增 resume/fork/replay 启动路径与 compaction 模块；测试随行。
- 备选：resume 也可以不改原文件、每次恢复开新文件（copy-on-resume）——不选：违背「同一条流继续长」的事件溯源直觉，且 fork 路径已覆盖「要一条新流」的场景。
