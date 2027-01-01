# Playbook：Stack（大任务拆解为 Stacked PRs 窄 PR 栈）

适用场景：单个需求超过窄 PR 阈值（> 15 文件或 > 450 净变动行），或包含多个可顺序独立验证的层次（例如：契约/基础设施 → 核心实现 → CLI/UI 接线 → 文档/eval）。

## 核心原则

- **每一层都独立可测、独立可编译、独立可合入**：下层 PR 绝不依赖上层代码才能通过 `pnpm test` 与 `pnpm run arch`。
- **明确拓扑链**：`main <- stack/1-foundation <- stack/2-core <- stack/3-wiring`。

## 执行清单

1. **设计切片图**：先用 `code-explore`（Architect 模式）把任务拆成 2–4 个垂直或分层窄 PR，明确每个 PR 的：
   - 分支名与 base 分支；
   - 目标与 Not-in-scope（其余部分归属栈中哪一层）；
   - 该层独立的验证证据。
2. **逐层建支与提交**：
   - 第 1 层从 `main` 切出，完成编码、门禁和独立验证后开 PR（`--base main`）；
   - 第 `k` 层从第 `k-1` 层分支切出，开 PR 时显式指定 `--base <layer-(k-1)-branch>`，并在 PR 正文注明所在栈位置（如 `Stack 2/3, based on #<prev>`）。
3. **观测整条栈状态**：
   ```bash
   pnpm run stack status
   ```
   实时查看每层的拓扑关系、CI 门禁、Verifier SHA 匹配状态与可合入前缀。
4. **下层修改后的栈同步**：
   - 若第 `k-1` 层因 review 修复追加了 commit，依次将第 `k` 层及之上分支 `git rebase` 到更新后的下层分支，推送后为每个变更了 HEAD SHA 的上层 PR 重跑 `pr-verifier`（旧 SHA 凭证会自动标为 `STALE`）。
5. **进入托管与合入**：
   - 单 PR 盯单走 `playbooks/babysit.md`；
   - 整栈合入走 `playbooks/shipping.md`（严格自下而上合入）。
