# 对比报告：T013 验收器修正（字面模板 → 语义断言）

- A：20260827-134232-m6-baseline · 2026-08-27T13:54:32+08:00 · commit `b690fcb` · glm-5.3 · preset standard · --yes
- B：20260827-140549-t013-verify-fix · 2026-08-27T14:07:26+08:00 · commit `b690fcb` · glm-5.3 · preset standard · --yes

## ⚠️ 口径告警
- 被测代码有未提交改动：A.dirty=true B.dirty=true（commit 无法完整解释被测代码）
- 任务集不一致，只比交集 1 个（A 独有：T002-fix-cross-file-contract T001-extract-shared-helper T003-add-unique-slug T004-locate-header-logic T006-jitter-retry-backoff T007-migrate-config-to-env T009-extract-cli-subcommands T008-implement-stats-module T010-fix-pagination-window T011-add-cache-invalidation T005-typecheck-zero T012-find-dead-exports T014-port-cjs-to-esm T015-fix-async-event-order T017-add-validation-layer T019-schema-migration T018-add-event-probes TB001-fibonacci-server T020-write-effective-tests TB003-grid-pattern-transform TB002-multistep-definite-integral T016-merge-tri-stores TB004-openssl-selfsigned-cert；B 独有：无）

## 汇总（交集任务，SKIP 不计）

| 指标 | A | B | Δ |
|---|---|---|---|
| 通过率 | 0/1（0%） | 1/1（100%） | +1 |
| tokens in（Σ） | 14864 | 20049 | +5185 |
| tokens out（Σ） | 2479 | 3099 | +620 |
| 工具调用（Σ） | 17 | 19 | +2 |
| 干预次数（Σ） | 0 | 0 | +0 |
| 压缩次数（Σ） | 0 | 0 | +0 |
| 平均耗时 | 74s | 96s | +22s |
| 上下文峰值（max） | 5000 | 4344 | -656 |

## 翻转明细

回归（PASS→FAIL）：无
**改善（FAIL→PASS）：T013-add-tags-feature**
持续失败：无

## per-task

| 任务 | A | B | Δ耗时 | Δin | Δout | Δ峰值 | B trace |
|---|---|---|---|---|---|---|---|
| T013-add-tags-feature | FAIL | PASS | +22s | +5185 | +620 | -656 | `traces/eval-20260827-140549-T013-add-tags-feature.jsonl` |

---

## 结论（人填）

<!-- 判定：保留 / 回滚 / 待观察；依据：哪些翻转、成本变化；后续：-->
