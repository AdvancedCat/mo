# 业界 harness 精读：session log

- 调研对象与版本同 [harness-minimal-loop.md](harness-minimal-loop.md)
- 关联决策：ADR-0003（事件日志是唯一事实来源）

## 一、dsh 的 session log

### 事件类型全集

`packages/core/session/src/types.ts` 的 `SessionEventMap`（可被 plugin 以 declaration merging 扩展）：

| 事件 | data 要点 |
|---|---|
| `turn/start` `{turn}` | 回合开始 |
| `turn/end` `{turn, reason: TurnEndReason}` | 回合结束，带原因 |
| `step/start` / `step/end` | 步（一次模型调用为一 step）边界 |
| `user/message` | `UserMessage` |
| `assistant/chunk` `{turn, step, chunk: StreamChunk}` | **原始流逐块落盘**（token 级 replay 的基础） |
| `assistant/message` `{turn, step, message, usage?}` | 组装完成的 assistant 消息 |
| `tool/call` | `{callId, name, arguments}`（arguments 保持模型原始字符串） |
| `tool/result` | `{message, error?{name,code}, meta?}` |
| `todo/write` | `{todos}` |
| `request/header` | `{header, reason: 'initial'\|'resume'\|'change'}` |
| `request/context` | 上下文注入 |
| `session/end-seed` | 标记继承前缀与本次生命周期的边界 |

### 信封与投影语义

每事件信封 `{ type, seq, time, data }`，seq 单调连续。仅 **surface 事件**（`user/message`、`assistant/message`、`tool/result`——即构成模型可见历史的几种）额外带：

- `surfaceOp: 'append' | {op:'replace', start, end}`——compaction 用 replace 表达（日志保留、投影替换）；
- `sourceEventSeqs`——派生关系（如 assistant/message 由哪些 chunk 组成）可追溯。

未知事件默认拒绝重建，除非标 `ignorable: true`。

### 文件格式与版本化

`packages/session/session-persistence-jsonl/`：每 session 一个 append-only 文件，首行 header `{"type":"session","version":0,...}`（含 `parentSession/seedLength/agentPreset` 血统字段），其后每事件一行 JSONL；默认 zstd 帧压缩（`.jsonl.zstd`），连续 chunk 事件可打包成 packed 行（无损，约省 60%）；断尾帧有 torn-tail 修复（进程被杀后截掉不完整行）。版本化：`SESSION_FORMAT_VERSION = 0`，**版本不符直接拒绝加载**（开发者预览期无迁移）；何时 bump 有长注释规范（结构变更才 bump）。

### resume / fork 建立在流的哪层

- **resume**：`AgentLoop.resume()` 经 persistence `prepare(id)` **全量重放事件流**重建状态；`session/end-seed` 标记继承前缀与本次生命周期的边界。
- **fork**（`packages/host/apiproxy/src/api/sessions.ts`）：`fork({sessionId, atSeq})` 的切割边界是 **atSeq 起第一个 `turn/end`**——保证整个 turn 被完整包含；子会话 seed 为截断前缀，header 记 `parentSession + seedLength`；turn 未闭合时报 `fork-unavailable` 而非截到更早。即 fork = **turn 边界截断重放**，不是重放全流。

## 二、pi 的 session log

### 结构：日志本身是树

`packages/coding-agent/src/core/session-manager.ts`（1715 行，自述 "append-only trees stored in JSONL files"）。每 entry 带 `{type, id(8位hex), parentId, timestamp}`——entry 之间有父子关系，**日志是树不只是线性流**。entry 类型：`message`、`thinking_level_change`、`model_change`、`compaction{summary, firstKeptEntryId, tokensBefore, ...}`、`branch_summary{fromId, summary}`、`custom`（私有扩展，不进上下文）、`custom_message`（进上下文）、`label`、`session_info`。文件 = header 行 `{type:"session", version, id, timestamp, cwd, parentSession?}` + 每 entry 一行 JSONL（`appendFileSync` 追加；重写分支摘要时 `writeFileSync` 全量）。另有可选 sqlite 后端（含 branch/tips/lane 表）。

### 版本化：前向迁移链

`CURRENT_SESSION_VERSION = 3`，读文件时先跑迁移链 `migrateV1ToV2`（补 id/parentId 成树）→ `migrateV2ToV3` 再解析——与 dsh 的「不符即拒」相反，**旧文件可升级**。

### resume / fork 建立在树的哪层

- **resume**：读文件后从 leaf 沿 `parentId` 回溯构建当前分支（`buildSessionPath`）；上下文重建是**带 compaction 截断的投影**（`buildContextEntries`）：取路径上**最后一个** compaction entry，输出 = compaction 摘要（转成消息）+ `firstKeptEntryId` 起保留的 entry + 其后全部；更早的被摘要替代。即「不重放全流，按 compaction 截断重放」。
- **fork**：**新开一个 session 文件**（`<timestamp>_<uuid7>.jsonl`），header 记 `parentSession` 指向原文件，把当前分支路径拷贝为新文件前缀——文件级截断复制，原文件不动；切换分支 = 在同一树内换 leaf。

## 三、对比与取舍

| 维度 | dsh | pi | 评价 |
|---|---|---|---|
| 结构 | 线性 seq 流 | 树（id/parentId） | 分支探索是硬需求时树免费；否则线性更简单 |
| 粒度 | chunk 级（token 级 replay） | message 级 | chunk 级成本高但对调试流式中断/恢复必要 |
| compaction 表达 | surfaceOp replace（投影替换） | compaction entry + 截断投影 | 本质相同：日志永不改，投影变 |
| 版本策略 | 不符即拒（预览期） | v1→v3 迁移链 | mo 选「拒 + 重来」：schema 稳定期引入迁移链是过度设计 |
| fork | turn 边界截断成新 seed | 拷贝分支前缀到新文件 | 都不改原文件；mo 用 pi 式更简单 |
| 损坏容忍 | torn-tail 修复 | 未提及 | M2 恢复能力的必修课 |

## 四、对 mo 的启示（ADR-0003 落地细节）

1. **信封必带 seq**（单调连续），派生关系（`sourceEventSeqs`）值得从 M1 就带——成本极低，事后补不回来。
2. **M1 从线性 JSONL + message 级粒度起步**；chunk 级与流式恢复（M2 话题）绑定再评估。zstd/packed 行是优化，不做。
3. **compaction 语义学两家任一**：「日志 append-only 不改，投影层替换/截断」是不变量；mo M2 采用 pi 式 compaction entry（一个专门的日志事件 + 投影时截断），比 dsh 的 surfaceOp 少一个信封字段。
4. **fork 用 pi 式文件拷贝**：新文件 + header 记 `parentSession` + 前缀复制；不预先上树形结构。
5. **torn-tail 修复记入 M2 待办**：append-only 日志被进程死亡打断是必然事件，加载时校验尾行完整性。（已落地，见 src/core/event-log.ts readEventFileTolerant）

## 五、增补（2026-09-12）：pi 当前文档的增量参考点

对照 pi 当前 `docs/session-format.md`（较 §二 调研时更新：compaction 新增 retainedTail、
明确 custom/custom_message/label/session_info 条目、usage 全量入账等）与 mo M1–M6 现状，
§四 结论不变；本轮新增参考点如下。

### 近中期值得吸收

1. **tool/result 增加 `details` 通道**（工具私有元数据，不进模型上下文）：
   pi 的 `ToolResultMessage.details` 同时承载渲染元数据与有状态工具的状态持久化
   （todo.ts 范式：每次执行把全量状态写进 details，恢复/分支导航时按当前分支重放
   toolResult 即得该历史点正确的状态）。mo 现状 `ToolResultData` 无此字段，工具状态
   恢复只有 `state/reset`——那是「状态已丢失」的降级声明而非恢复机制（bash 冷 shell、
   viewedFiles 清空，实际是丢弃）。落点：加可选 `details`（加法不 bump v），语义定为
   「不进投影，仅供渲染/审计/状态重建」；derive 已 default-跳过，天然兼容。这是 M4
   插件化后工具带状态的通用地基，避免每个插件各造一套持久化。
2. **usage 记账口径补全**：pi 的 Usage 含 cacheRead/cacheWrite token 与五项 cost 拆分；
   嵌套 LLM 调用（工具内嵌套、compaction 摘要生成）的 usage 全部入会话总计
   （挂 toolResult.usage / CompactionEntry.usage）。mo 缺口：TokenUsage 无缓存维度；
   compaction/end 未记录摘要生成 usage（会话成本系统性低估；subagent/end 已入流，不受影响）。
   落点：TokenUsage 补 cache 字段（anthropic-compat 端点有 cache_creation/cache_read 输入）、
   compaction/end 增补 usage。与 M6 评估口径完整性直接相关。

### 路标（记下不动手）

3. **compaction 检查点自包含**（pi 的 retainedTail）：新格式 compaction entry 内联保留区
   消息物化（`retainedTail: AgentMessage[]`），重建上下文不必再走压缩点之前的旧条目；
   旧文件按 firstKeptEntryId 回退兼容——加法演进的范本。mo 的 `{summary, cutSeq}` 投影
   替换功能等价，但检查点不自包含：恢复必须全文件加载并全扫找最后一次压缩，日志旧前缀
   永远不可归档。trace 规模成为问题时，按加法演进给 compaction/end 增补物化快照。
4. **「存在性 × 模型可见性」的通用通道**：pi 有三种正交组合条目——custom（存在不可见）、
   custom_message（存在可见）、bashExecution+excludeFromContext（存在、可见性可选）。
   mo 的 context/inject 与 state/reset 已体现该正交但只是特例。若做 pi 式事件钩子扩展，
   日志侧需预留 custom 类事件类型。
5. **thinking 块持久化**：pi 的 assistant 消息存 ThinkingContent。mo M1 明确忽略 thinking；
   接 reasoning 模型时应入日志（replay 复现只吃输入不受影响，审计/观测需要）。
6. **会话文件按 cwd 分目录**（pi `sessions/--<path>--/<ts>_<uuid>.jsonl`）：
   「列出本项目会话」免费。mo traces/ 平铺；产品化 resume 列表时的最便宜方案。
7. **版本策略边界写明**：pi v3 把字段重命名（hookMessage→custom）也当结构变更走迁移链——
   印证「加法不 bump」的边界：新增类型/新增可选字段免 bump，**重命名/删除既有字段 = bump**。
8. **分支探索路标**：pi 的 branch_summary——切分支不是简单换 leaf，被放弃分支经 LLM 摘要
   挂到公共祖先、新分支以摘要继承上下文。若未来做树/分支，这是必抄设计，否则切分支即丢上下文。

### 已确认对齐或更优（不动）

- mo 更优：session/start 含 systemPrompt 全文/baseUrl/preset 工具集快照（pi header 只有 cwd）；
  sourceEventSeqs 因果链（pi 无等价物）；torn-tail 字节级修复（pi 未提及）。
- 语义等价：stopReason 终态保证（pi「pending 不落盘」↔ mo turn/end reason + inputError）；
  fork 血统 mo 更细（forkedFromSessionId + atSeq vs pi 的 parentSession）。
- 维持原决策：线性流 vs 树、版本「拒 + 重来」、fork 文件拷贝、message 级粒度（§三/§四）。
