# 对比报告：压缩策略 A/B：默认（AT=50k/KEEP=60k）vs 激进（AT=5k/KEEP=5k，fast 子集 14 任务）

- A：20260827-141655-fast-default · 2026-08-27T14:23:49+08:00 · commit `a9b97d8` · glm-5.3 · preset standard · --yes
- B：20260827-145837-fast-compact5k-keep5k · 2026-08-27T15:05:37+08:00 · commit `a9b97d8` · glm-5.3 · preset standard · --yes

## ⚠️ 口径告警
- 被测代码有未提交改动：A.dirty=false B.dirty=true（commit 无法完整解释被测代码）

## 汇总（交集任务，SKIP 不计）

| 指标 | A | B | Δ |
|---|---|---|---|
| 通过率 | 14/14（100%） | 14/14（100%） | +0 |
| tokens in（Σ） | 126625 | 183231 | +56606 |
| tokens out（Σ） | 31476 | 36182 | +4706 |
| 工具调用（Σ） | 146 | 166 | +20 |
| 干预次数（Σ） | 0 | 0 | +0 |
| 压缩次数（Σ） | 0 | 6 | +6 |
| 平均耗时 | 71s | 81s | +10s |
| 上下文峰值（max） | 6492 | 8625 | +2133 |

## 翻转明细

回归（PASS→FAIL）：无
改善（FAIL→PASS）：无
持续失败：无

## per-task

| 任务 | A | B | Δ耗时 | Δin | Δout | Δ峰值 | B trace |
|---|---|---|---|---|---|---|---|
| T002-fix-cross-file-contract | PASS | PASS | -7s | +3452 | +93 | +2993 | `traces/eval-20260827-145837-T002-fix-cross-file-contract.jsonl` |
| T001-extract-shared-helper | PASS | PASS | -15s | +2406 | +51 | +811 | `traces/eval-20260827-145837-T001-extract-shared-helper.jsonl` |
| T003-add-unique-slug | PASS | PASS | -17s | +6427 | +215 | +2866 | `traces/eval-20260827-145837-T003-add-unique-slug.jsonl` |
| T004-locate-header-logic | PASS | PASS | -26s | -780 | -119 | -153 | `traces/eval-20260827-145837-T004-locate-header-logic.jsonl` |
| T007-migrate-config-to-env | PASS | PASS | -7s | -3361 | -164 | -685 | `traces/eval-20260827-145837-T007-migrate-config-to-env.jsonl` |
| T006-jitter-retry-backoff | PASS | PASS | +267s | +33249 | +3260 | -1144 | `traces/eval-20260827-145837-T006-jitter-retry-backoff.jsonl` |
| T005-typecheck-zero | PASS | PASS | -37s | +2432 | +81 | +3150 | `traces/eval-20260827-145837-T005-typecheck-zero.jsonl` |
| T010-fix-pagination-window | PASS | PASS | +1s | -1843 | +63 | -656 | `traces/eval-20260827-145837-T010-fix-pagination-window.jsonl` |
| T009-extract-cli-subcommands | PASS | PASS | +27s | +5383 | +302 | +2055 | `traces/eval-20260827-145837-T009-extract-cli-subcommands.jsonl` |
| T011-add-cache-invalidation | PASS | PASS | +26s | +4757 | +495 | +1317 | `traces/eval-20260827-145837-T011-add-cache-invalidation.jsonl` |
| T008-implement-stats-module | PASS | PASS | -27s | -3535 | +1045 | +293 | `traces/eval-20260827-145837-T008-implement-stats-module.jsonl` |
| T012-find-dead-exports | PASS | PASS | -23s | -737 | -233 | +509 | `traces/eval-20260827-145837-T012-find-dead-exports.jsonl` |
| T017-add-validation-layer | PASS | PASS | -23s | +1588 | -1031 | +1575 | `traces/eval-20260827-145837-T017-add-validation-layer.jsonl` |
| T018-add-event-probes | PASS | PASS | -4s | +7168 | +648 | +1045 | `traces/eval-20260827-145837-T018-add-event-probes.jsonl` |

---

## 结论（2026-08-27，已决策）

**判定：回滚——保持默认压缩参数（AT=50k / KEEP=60k），不采纳激进压缩。**

- 依据：通过率无差异（14/14 双方），但激进档 tokens in Σ **+45%**（126,625 → 183,231）、平均耗时 +10s、峰值反升 +2.1k。最重的 T006 单任务 +33k in、耗时 101s → 368s（约 5 倍）：压缩丢掉的上下文细节迫使模型反复重读文件（全子集调用 +20）——摘要调用开销 + 信息丢失的连环成本远超上下文缩减收益。
- 噪声底校准：同 commit 双轮（默认 vs 默认，见 20260827-141655 与 20260827-143126 对照）Σin 波动约 ±15%（±18k）、无翻转；本实验 +56k 的效应量约为噪声底的 3 倍，判定可信。
- 附带发现（压缩语义澄清）：第一轮 A/B 只调 `MO_COMPACT_AT=5000` 时压缩次数为 0——`compactAtTokens` 只决定「要不要压」，丢弃区是否存在由 `MO_COMPACT_KEEP_CHARS`（默认 60k 字符）决定；总可见量不足 keepChars 的短会话无丢弃区、压缩通道天然关闭（设计使然，非 bug）。调压缩实验必须双参数同调。
- 后续：默认值维持；若未来出现长会话任务（上下文 >50k），再以该任务子集重跑本 A/B。
