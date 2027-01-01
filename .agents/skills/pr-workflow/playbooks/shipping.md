# Playbook：Shipping（自下而上安全合入）

适用场景：单 PR 或 Stacked PR 栈已完成编码与审核，准备落入 `main`。

## 核心铁律

1. **Green CI ≠ Done**：任何 PR 必须持有**匹配当前 HEAD SHA** 的独立 Verifier `PASS`（或经人工核对后显式 `--allow-notes` 的 `PASS+NOTES`）凭证，才允许进入合入队列。
2. **Bottom-Up Merging**：从栈底（`base === main`）向上扫描，**遇到第一个未满足门禁的 PR 立即停下**，绝不越级合入上层 PR。
3. **先 Dry-Run，再 Execute**：默认只输出合入计划，确认无误后再带 `--execute` 执行。

## 执行清单

1. **全景体检**：
   ```bash
   pnpm run stack status
   ```
   确认每个待合入 PR 的 Verifier 凭证均为 `PASS`（无 `MISSING`、`STALE` 或 `FAIL`）。

2. **生成自下而上合入计划（Dry-Run）**：
   ```bash
   pnpm run stack ship --pr <PR_NUMBER>
   ```
   - 若某 PR 裁决为 `PASS+NOTES`，先人工/主责逐条阅读 Notes 确认可接受，再视情况追加 `--allow-notes`；
   - 若栈底出现 `[STOP]`，先回到 `playbooks/babysit.md` 清理阻断项，禁止绕过门禁强合。

3. **执行单步自下而上合入**：
   ```bash
   pnpm run stack ship --pr <PR_NUMBER> --execute --method squash
   ```
   - 脚本在合并栈底 PR 前，会自动把紧邻的下一层子 PR 的 base 分支 retarget 到 `main`（防止 GitHub 误关子 PR）；
   - 栈底 PR 合入后若栈中仍有上层 PR，脚本会**主动暂停**，要求将上层 PR rebase 到更新后的 `main`、重跑 CI 与 `pr-verifier` 刷新 SHA 凭证后，再继续合入下一层——杜绝带着过期验证合并到前移的主干上。

4. **合入后收尾**：
   - 确认 `main` 上 CI 绿灯；
   - 若本次合入对应里程碑收尾，按 `docs/plan/roadmap.md` 更新里程碑状态、打 tag 与写 retro。
