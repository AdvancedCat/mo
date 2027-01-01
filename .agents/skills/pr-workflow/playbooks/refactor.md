# Playbook：Refactor（行为等价重构与架构边界收敛）

适用场景：抽取单一实现、消除跨层耦合、拆分过长文件或收敛技术债。

## 执行清单

1. **冻结行为契约**：先用 `code-explore`（How + Why 模式）列出所有受影响的外部契约、导出符号与事件 schema，明确**本 PR 不改变任何外部行为**（若需改行为，拆出独立 `feat`/`fix` PR）。
2. **建立基线**：在动手前运行 `pnpm run arch && pnpm run typecheck && pnpm test`，确认基线全绿；若当前缺少覆盖目标行为的测试，先补齐保护网测试再重构。
3. **切分支与小步改造**：从 `main` 切出 `refactor/<topic>`，保持单 PR 范围可控；若涉及多层迁移，转 `playbooks/stack.md` 逐层落地。
4. **防复杂度转移**：若触及 `src/core/loop.ts`，检查接缝层与核心行数（ADR-0005 300 行警示线），不把复杂度藏到隐蔽接缝里。
5. **零回归校验**：
   ```bash
   pnpm run arch && pnpm run typecheck && pnpm run hygiene && pnpm test
   ```
6. **独立验证与交付**：英文提交（`refactor(scope): subject`），运行 `pr-verifier` 获取绑定 HEAD SHA 的 `PASS` 凭证后提 PR。
