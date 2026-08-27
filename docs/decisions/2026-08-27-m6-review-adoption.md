# M6 评审轮采纳记录（终审）

- 日期：2026-08-27；评审基准 main..HEAD（8 commits，182 文件 +6418/-96），合并前终审
- 流程：review-branch 三段式；理解陈述与疑惑点经所有者逐条答复（两处笔误、run JSON 不记行为 env 为已接受取舍、无 wontfix 清单）后评审
- 机器验证复跑（评审时点）：typecheck 0 退出码、354/354 测试、lint 两端 24/24、基线 run JSON 的 24 条 trace 路径与失败 workDir 均在盘、fast 单轮 412s 与 JSON 一致；修复后全套同口径复跑全绿（见下）

## 发现与处置

| # | 发现 | 严重度 | 处置 |
|---|---|---|---|
| F1 | verify.sh 位于 agent 可写的工作区内被执行（run-eval.sh 复制进 work 后原样跑）：会话期间的改写（有意绕过或幻觉性破坏）直接作用于验收；T020/T008 的 task.md 还向 agent 披露了 verify 的存在。lint 两端验收测的是洁净副本，覆盖不到此路径 | 中 | **已修**：host 任务 verify 前从任务目录重拷洁净副本（与 lint 语义对齐；24 个任务的参考解都不改 verify.sh，重拷不破坏任何合法路径）。复现先行：scratch 中 T008 篡改 verify.sh 为 `exit 0` → 旧逻辑假 PASS（exit 0）；修复后同场景重拷 → exit 1（中和） |
| F2 | T020 verify 末尾注释称「SPEC 与正确实现未被改动（考卷完整性）」但无任何哈希校验（ORIG 即取自 agent 改后的文件）；哈希钉死此前只覆盖 T008/T019，恰缺考卷为「实现+SPEC」的 T020 | 低-中 | **已修**：src/markdown.js 与 SPEC.md 哈希钉死置于验证头部（与 T008/T019 同款）；末尾注释改为如实的「还原自检」。lint T020 两端复验 ✓（参考解只写 test/，钉死不破坏合法路径） |
| D1 | m6-baseline.md 手抄 totals（in ≈240k / out ≈46k / 调用 ≈240）与其引用的 JSON（277,730 / 82,033 / 285）不符——违反「数字只信 JSON，不手抄」 | 小 | **已修文档**：改为 JSON 精确值（所有者确认笔误） |
| D2 | docs/eval/README.md 写「TB001–TB005 vendored」，实为 TB001–TB004 | 小 | **已修文档**（笔误，并补「host 翻译形态」限定） |
| D3 | README 任务结构注释未随 TB host 转向更新（SOURCE.md 仍标 docker 任务、docker/ 仍标 TB vendored、fast 子集仍写 ≈12） | 小 | **已修文档**：SOURCE.md 标 vendored 任务（TB）、docker/ 标保留路线（当前无实例）并链 TB host 适配决策、fast 改 14 个（出处指 M6 spec 遗留段） |
| I1 | run-eval.sh 任务选择循环读 `runner` 后从未使用（run_one_task 自行重读） | 低 | **已修**：删除死读取；选择计数复验不变（full=24 / fast=14 / slow=10） |
| I2 | compare-runs.mjs 的 `skipped` 定义后从未使用，「汇总（SKIP 不计）」未实现——SKIP 计入通过率分母与指标 Σ | 低 | **已修**：任一侧 SKIP 的任务移出汇总与翻转统计、per-task 表保留可见、口径告警显式列出。合成数据复现先行（1 PASS + 1 SKIP：修前 1/2（50%）→ 修后 1/1 + 告警 + Σ 排除）；真实数据回归：fast-default vs fast-compact5k-keep5k 重生成的汇总表与 per-task 表与存档报告逐字一致 |
| I3 | eval-metrics.py docstring 称「runner / lint / compare 共用」而 lint 并不调用它 | 低 | **已修**（措辞改为 runner 落 run JSON、compare 从 run JSON 消费） |
| I4 | run-eval-docker.sh 从未端到端实测（registry 断流）；watchdog kill 的是 docker exec 客户端进程，非 `-t` 模式信号不转发到容器内 mo | 低 | 不修，记录在案：dormant 代码（无 docker 任务实例），启用时先经 lint 的 docker 分支冒烟（TB host 适配决策已载「代码保留待环境」） |
| I5 | host watchdog kill -INT/-9 目标为 npx tsx 进程，其 node 子进程存在孤儿化继续跑的可能 | 低 | 不修，记录在案：M5 起继承模式非本分支引入；超时场景罕见（600s 上限，任务实际 ≤384s），真实痛点出现再动（三次法则） |

## 影响面与回归说明

- 代码：`scripts/run-eval.sh`（verify 前重拷 + 死代码删除）、`scripts/compare-runs.mjs`（SKIP 语义实现 + 死变量删除）、`scripts/eval-metrics.py`（docstring）、`docs/eval/tasks/T020-write-effective-tests/verify.sh`（考卷哈希钉死 + 注释修正）；文档：eval README、m6-baseline.md；新增真机冒烟 [20260827-160544-review-fix-smoke.json](../eval/runs/20260827-160544-review-fix-smoke.json)。
- 回归口径：F1 改动的是 eval 链路自身，同构回归 = 真机经修改后 runner 复跑 T004 → PASS 44s（退出码 0）；全套 lint 两端 24/24（含 T020 钉死后复验）、typecheck 0 退出码、354/354 测试；I2 以存档对比报告为 golden 复验零漂移。src/ 仍零改动。

## 其余维度结论

与既有 ADR/decisions 无冲突；两次决策（T013 修正、压缩 A/B 回滚）过程完整、T013 修复符合验证三律 1；指标单一实现成立（trace→指标仅 eval-metrics.py 一个入口）；噪声底 ±15% 可复算（126,625 vs 144,925 ≈ 14.4%）；Not-in-scope 无越界。除上表外未发现问题，达合并线。
