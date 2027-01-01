# Playbook：Babysit（PR 托管与闭环维护）

适用场景：PR 已打开，需要持续跟踪 CI 检查、处理审阅意见、解决合并冲突并刷新验证凭证，直到进入 `MERGE-READY`。

## 执行清单

1. **获取确定性诊断**：
   ```bash
   pnpm run stack babysit --pr <PR_NUMBER>
   ```
   命令会基于与 `shipping` 同一套门禁规则，输出当前所有阻断项（Draft、合并冲突、失败/运行中的 CI、未解决审阅、缺失或过期的 Verifier 凭证）。

2. **按优先级逐项清零**：
   - **合并冲突**：拉取最新 base 分支执行 `git rebase`，解冲突后重跑全套门禁。
   - **CI 失败**：拉取真实失败日志（`gh run view <run_id> --log-failed`），先本地复现再根因修复；禁止靠删测试或放宽断言蒙混过关。
   - **审阅意见（严守 `AGENTS.md` 独立审核四条纪律）**：
     - 逐条回代码核实、去重，只修复本 PR 引入的高/中风险缺陷、回归或安全问题；
     - `main` 既有问题或低风险边角不扩大本 PR 改动面，改为落决策文档或另开 Issue 并在评论中说明；
     - 集中一轮修复推送，最多做一轮 verify-only 增量复核，不进入第三轮拉锯。
   - **Verifier 凭证缺失或 `STALE`**：每次推送新 commit 后，必须重新调用 `pr-verifier` 跑 `node scripts/verify-pr.mjs --base <base> --markdown` 并将新证据评论到 PR。

3. **复核退出条件**：
   再次运行 `pnpm run stack babysit --pr <PR_NUMBER>`，确认退出码为 `0` 且状态为 `MERGE-READY` 后，转入 `playbooks/shipping.md`。
