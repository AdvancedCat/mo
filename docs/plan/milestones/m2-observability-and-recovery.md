# M2 — 可观测与可恢复

- 状态：✅ 已完成（2026-08-20；开工决策见 [docs/decisions/2026-08-20-m2-kickoff-decisions.md](../../decisions/2026-08-20-m2-kickoff-decisions.md)，eval 见 [runs/2026-08-20-m2-observability.md](../../eval/runs/2026-08-20-m2-observability.md)）
- 预估周期：~2 周（实际 1 天——全程 agent 辅助开发，与 M1 同节奏）
- 前置依赖：M1 完成

## 目标

把 M1 的粗糙 trace 升级为正式的事件日志体系（ADR-0003），并在其上实现恢复、分叉、回放与第一版上下文压缩。**这是从「能跑」到「工程」的分水岭。**

## 恢复语义边界（开工前定义，2026-08-20 修订）

DoD 的「无损恢复」指**事件流可重建的一切**；工具世界分三层处理：

| 层 | 内容 | 恢复策略（v0 倾向，M2 内定案） |
|---|---|---|
| 可恢复 | 消息序列、权限审计、turn 边界 | 已入流，重放即得 |
| 未知结果 | `tool 开始执行 → 副作用已发生 → tool/result 落盘` 之间被 kill，恢复后无法判断副作用是否发生 | `tool/started` 事件入流；恢复时对该窗口内的调用合成「结果未知」的 isError result 回喂，由模型自行验证副作用（重新 view / 重跑幂等命令）。不做自动重试——重放不可幂等的命令比让模型验证更危险 |
| 工具内部状态 | bash 持久 shell 的 cwd/env/后台任务；editor 的 viewedFiles | 已知状态重建入流（shell 从会话 cwd 冷启动）；viewedFiles 清空，靠 view-before-edit 防呆自然重建；恢复事件如实记录「状态已重置」 |

### 开工前需定案的决策点

- **EventLog 启动恢复**：从旧文件重建 store 与 nextSeq（`readEventFile` 已是地基），文件内 seq 空洞语义保持「单调不保证连续」。
- **chunk 是否落盘**：当前 chunk 只广播但消耗 seq，跨进程重放后 `sourceEventSeqs` 成为悬空引用。倾向：chunk 不落盘（重放从 assistant/message 重建即可），`sourceEventSeqs` 语义明确为「本进程内的因果链」；若决定落 chunk，信封结构无需改（M1 已预留）。

## In Scope

- [x] 事件 schema 正式化：版本化、append-only、覆盖系统提示词 / 推理 / 工具调用与结果 / 权限决策 / 上下文注入（信封 `v` 字段 + 事件类型全集活文档，见 `src/core/types.ts`）
- [x] Context Manager 独立成层：消息序列 = derive(事件流)，内存无第二状态（`src/core/context-manager.ts`，loop 不再直接 derive）
- [x] `resume`：从事件流无损恢复会话（`--resume`；「无损」边界见上节，真机 kill -9 验证通过）
- [x] `fork`：从任意事件点复制出分支会话（`--fork <file> [--at <seq>]`，与 resume 共享恢复路径）
- [x] `replay`：同一条流重放复现（确定性验证）（`--replay`，本地验证器：增量逐字节一致、恢复无损、压缩形态、协议不变量）
- [x] compaction v0：上下文超限时的截断 + 旧内容摘要策略，压缩本身作为事件入流（估算 tokens 触发 + assistant 边界 cut + 模型摘要，`compaction/end` 携带 cutSeq）
- [x] 工具结果截断策略（长输出截断，保留头尾）（bash 头尾各 8k + loop 层 32k 兜底）

## Not in Scope

- ❌ 子 agent 与新工具（M3）
- ❌ 精巧的压缩（向量检索、分层记忆等）——v0 只要"截断 + 摘要"够用即可
- ❌ 并行工具调用

## DoD

1. ✅ agent 运行中途 `kill -9`，重启后从日志无损恢复，继续完成任务——两个窗口场景（未执行 / 结果未知）真机验证；未知窗口下模型用幂等命令验证副作用而非盲目重跑（设计预期行为）
2. ✅ 同一条 trace 重放，模型收到的上下文逐字节一致——`--replay` 本地验证器；M1 旧格式与新格式 trace、恢复 trace、7 次压缩 trace 全部通过
3. ✅ compaction 触发后任务仍能完成，且被丢弃的内容在事件流中可查——低阈值压力测试（单会话 7 次压缩）通过
4. ✅ mini-eval 5 任务重跑，通过率不低于 M1 基线——5/5，且 5 条 trace 全过 replay（新增门禁）

## 学习目标

- 上下文是 agent 唯一的"工作记忆"：派生函数怎么写才稳定
- 业界压缩策略对照（Claude Code auto-compact 等）：丢什么、留什么、何时压
- 事件 schema 的版本化演进（怎么设计才不改旧流）

## Retro（2026-08-20）

### 结果

M1 的粗糙 trace 升级为正式事件日志体系：版本化 schema（信封 `v` + 事件类型活文档）、Context Manager 独立成层（loop 不再直接 derive）、resume / fork / replay / compaction v0 / 工具结果头尾截断全部落地。四项 DoD 真机验证通过，mini-eval 5/5 无退化。**事件溯源的复利兑现：resume、fork、replay、审计共享同一条地基，每個能力都是事件流之上的纯派生函数。**

### 学习目标的回答

1. **派生函数怎么写才稳定**：三条纪律实证有效——(a) 纯函数全量派生、每次从事件流重算（Context Manager 零缓存）；(b) 防重复触发等控制判断也从事件推理（`compaction/end` 后无新 `assistant/message` 则不再压），内存无第二状态让 resume 天然免费；(c) 归一化（连续 user 合并）收在派生层末尾，而不是散在写入侧。踩的坑：单遍扫描做投影替换会在第二次压缩时误杀保留区（已读过的消息不会回来）——**多遍扫描、先找最后一次压缩再投影**才是对的形态。
2. **压缩策略对照**：与 Claude Code auto-compact 同构——阈值触发 + 保留最近对话 + 模型生成摘要 + 摘要顶替旧内容。mo 的差异点：cut 点强制落在 assistant 边界（配对不变量长在数据结构上，ADR-0003 落地修正 3 的延续）；触发用字符估算而非 API inputTokens（GLM 端点该值语义不可靠，729→79 跳变——**端点报告值做控制信号前必须先验证语义**）。
3. **schema 版本化**：v0 答案——信封带 `v`，新增事件类型不 bump（未知类型对读取方透明），改已有事件 data 形状才 bump。M1 旧 trace（无 v、无 tool/started）被 M2 读取器与 replay 直接消化，零迁移成本，验证了「加法演进」的有效性。

### 与业界实现的差异（对照 dsh/pi）

| 维度 | mo M2 | 业界 | 评价 |
|---|---|---|---|
| compaction 触发 | 字符估算（/3） | dsh：精确 token 计数 | GLM 端点 usage 不可靠下的务实选择；偏早触发安全 |
| 未知结果处理 | started 入流 + 恢复时合成 unknown result，模型自验证 | dsh：重放标记；pi：无显式处理 | mo 的「教模型验证副作用」在真机上行为符合设计（用 cat 不重跑 sleep） |
| replay | 本地派生确定性验证（不调 API） | dsh：token 级重放 | 验证目标是请求侧确定性，模型侧输出有温度不由 harness 保证——边界划得诚实 |
| 尾部撕裂 | 容忍最后一行残缺并物理截断 | 日志系统标准做法 | 一致 |

### 意外收获：replay 验证器抓到了两个非显然的真问题

1. 验证脚本 kill `npx` wrapper 不杀 node 孤儿 → 孤儿与 resume 并发写 trace → seq 撞号行乱序，replay 单调性检查当场报警。**验证器在验证自己之外的系统**（运维层），这是 event sourcing 附带的免费收益。
2. JSON 嵌套转义陷阱（跨层字符串 includes 必然 mismatch）——跨层字节比较必须同层比较，写进了 eval 记录。

### 接缝层报告（ADR-0005 要求）

loop 215 行（警示线内）；新增 core 模块：context-manager 196 / resume 181 / replay 227；event-log 145 / derive 142 / types 231。复杂度继续长在循环外，无向 loop 迁移迹象。

### 遗留到 M3 的债

- resume 不检查旧进程是否真的死了（孤儿并发写流靠 replay 抓，不靠预防）——文件锁或 pid 记录，M3+
- 长会话下 `deriveMessages` 每次全量重算（O(n) 每跳）：当前规模无感，上下文 >100k tokens 后需增量派生或缓存（缓存也须可从流重建）
- compaction 摘要生成的中间请求不入流（产物已全录，请求可重建）——若 M6 评估需要 token 归因再补
- mini-eval 仍 5/5 满分区分度不足——按「只增不换」补难任务，与 M3 能力扩展一起做
