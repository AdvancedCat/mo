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
5. **torn-tail 修复记入 M2 待办**：append-only 日志被进程死亡打断是必然事件，加载时校验尾行完整性。
