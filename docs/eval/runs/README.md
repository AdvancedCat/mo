# runs 目录说明

两类文件，职责分离：

- **`<stamp>-<label>.json` —— 机器事实源**：runner 每次跑分自动落盘（schema `mo-eval-run/1`），含环境块（commit/model/preset/flags/dirty）、per-task 结果（verdict、耗时、指标、trace 路径、失败现场目录）与汇总。**数字只信 JSON，不手抄**。
- **`<date>-<milestone>-<topic>.md` —— 人写结论**：沿用既有格式，从 JSON 抄关键数字 + 写判断（保留/回滚/待观察）与过程记录。

## 常用命令

```bash
# 跑全集（里程碑门禁口径）
MO_API_KEY=... bash scripts/run-eval.sh

# 30 分钟对比口径：fast 子集 + 并行（DoD 1 的"前后对比"指这个档位）
MO_API_KEY=... bash scripts/run-eval.sh -t fast -j 4 --label before
# ...改动代码...
MO_API_KEY=... bash scripts/run-eval.sh -t fast -j 4 --label after

# 对比报告（数字脚本生成，结论人填）
node scripts/compare-runs.mjs runs/<stamp>-before.json runs/<stamp>-after.json --title "改动 X 前后" > runs/compare-xxx.md

# 任务两端验收（新增任务后必跑；不调 API 秒级）
bash scripts/lint-tasks.sh
```

## JSON 指标口径（与 `scripts/eval-metrics.py` 单一实现一致）

| 字段 | 口径 |
|---|---|
| `tokensIn/Out` | 各 assistant/message 的 usage 累计 |
| `ctxPeak` | 单条 assistant/message 的 in+out 峰值（当时上下文规模的下近似） |
| `calls` | tool/result 事件数 |
| `userDecisions` | permission/decision 中 source=user 次数（`--yes` 下恒 0 属预期） |
| `compactions` | compaction/end 事件数 |
| `session` | 各任务 trace 的 session/start 实际值（model/preset 与环境块不符时 compare 会告警） |

## 失败任务回放（DoD 2）

JSON 的 per-task `trace` 字段是绝对路径；失败时 `workDir` 保留现场（mo-run.log / verify.log）。回放定位：

```bash
npx tsx src/cli.ts --replay <trace.jsonl>   # 本地确定性验证，不调 API
```
