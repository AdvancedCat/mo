# 2026-08-20 — M2 — mini-eval（可观测与可恢复收尾门禁）

- 模型：glm-5.3（GLM Coding Plan Anthropic 端点），`--yes` 模式，max-iterations 40
- 代码版本：M2 完整实现（事件 schema v1、tool/started、Context Manager、compaction、resume/fork/replay）
- **结果：5/5 通过（不低于 M1 基线 5/5，DoD 4 ✅）**
- 干预次数：0；无 max-iterations 触顶、无 provider 重试
- **新增门禁：5 条 trace 全部通过 `--replay` 确定性验证**（增量逐字节一致、tool_use↔tool_result 全配对、消息角色交替）

| 任务 | 结果 | 耗时 | tokens(in/out) | 工具调用 | trace |
|---|---|---|---|---|---|
| T001 跨文件抽取 | PASS | 37s | 3322/1224 | 15 | `eval-20260820-181337-T001-*.jsonl` |
| T002 跨文件契约修复 | PASS | 19s | 2032/412 | 6 | `eval-20260820-181337-T002-*.jsonl` |
| T003 新功能+入口导出 | PASS | 26s | 3054/633 | 10 | `eval-20260820-181337-T003-*.jsonl` |
| T004 探索定位 | PASS | 13s | 844/335 | 4 | `eval-20260820-181337-T004-*.jsonl` |
| T005 类型清零 | PASS | 68s | 6684/2241 | 19 | `eval-20260820-181337-T005-*.jsonl` |

与 M1 基线（修订版）相比：token/耗时/调用数在噪声范围内波动（T004 略降、T005 略升），无系统性退化——M2 的派生路径改造（Context Manager 成层、连续 user 归一）对正常会话零开销。

## DoD 真机验证记录（同日）

1. **kill -9 无损恢复（DoD 1）✅**：两个场景各验证一次——
   - kill 在 `tool/started` 之前：合成 `origin:"cancelled"`（未执行），模型直接重发调用；
   - kill 在副作用窗口内（started 之后 result 之前）：合成 `origin:"unknown"`（结果未知），模型**用幂等的 `cat` 验证副作用而非盲目重跑 `sleep 20`**——恢复语义三层设计的行为预期被模型准确执行。
   - 恢复后任务完成、产物正确、`--replay` 全部通过（恢复无损断言：公共前缀覆盖恢复前全部历史）。
2. **replay 逐字节一致（DoD 2）✅**：M1 旧格式 trace（无 v 字段、seq 大空洞）与新格式 trace 均通过。
3. **compaction 触发后任务仍完成 + 被丢弃内容可查（DoD 3）✅**：`MO_COMPACT_AT=600`（估算 tokens）低阈值压力测试——单会话触发 7 次压缩，任务仍正确完成；被压缩的 `user/message`、`tool_use` 原文仍在事件流中；摘要为真实模型生成；replay 压缩形态断言（摘要在首位、保留区消息级一致）全部通过。

## 过程中的工程发现（记录给 retro）

1. **GLM `message_delta` 的 input_tokens 语义不可靠**（729→79 跳变，疑似增量/缓存值）：compaction 触发改用 harness 自控的字符估算（JSON/3），API 值仅作对账记录——低估永不触发比偏早触发危险。
2. **验证脚本 kill `npx` wrapper 不杀 node 孤儿**：孤儿进程与 resume 进程并发写同一条 trace，产生 seq 撞号与行乱序——replay 的单调性检查当场抓住。运维启示：恢复前应确认旧进程已死（M3+ 可考虑文件锁）。
3. **JSON 嵌套转义陷阱**：replay 断言初版用 `JSON.stringify(derived).includes(stringify(局部))`，局部里的引号被整体再转义导致必然 mismatch（部分用例恰好无特殊字符而漏过）——跨层字节比较必须用同层比较（消息级 `stringify(a) === stringify(b)`）。

## 第三轮评审修复后回归（2026-08-20 晚）

第三轮评审修复（droppedChars 正向统计、连环压缩 cut 单调约束、replay 按 cutSeq 重建断言等，见 `docs/decisions/2026-08-20-m2-review-round3-adoption.md`）后重跑：**5/5 通过**（T001 60s / T002 33s / T003 24s / T004 26s / T005 63s），5 条 trace replay 门禁全通过。无退化。

另：修复后的压缩压力测试（低阈值）多次尝试均未再触发压缩——落在「丢弃区收益不足，正确放弃」分支，这正是第二轮 F5 假修复被纠正后的预期行为（旧版本因统计方向错误才频繁误压）。

## 第四轮评审修复后回归（2026-08-20 深夜）

撕裂恢复回归修复（readSessionStart 只读首行）、replay 期望区间、fork 路径基准、连环压缩收益口径（见 `docs/decisions/2026-08-20-m2-review-round4-adoption.md`）后重跑：**5/5 通过 · 0 FAIL**，5 条 trace replay 门禁全通过。撕裂尾行 + 相对 --trace 路径另做真机验证通过。

## 第五轮评审修复后回归（2026-08-21）

恢复基线对齐、fork 容错共享、模型沿用、参数缺值校验（见 `docs/decisions/2026-08-20-m2-review-round5-adoption.md`）后重跑：**5/5 通过**（T001 33s / T002 26s / T003 38s / T004 21s / T005 73s），5 条 trace replay 门禁全通过；撕裂 trace fork、模型沿用/拒绝切换、缺值报错均真机验证。
