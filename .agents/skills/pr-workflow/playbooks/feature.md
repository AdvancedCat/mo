# Playbook：Feature（特性开发与窄 PR 交付）

适用场景：新增功能、命令选项、工具能力或工程基础设施。

## 执行清单

1. **前置核对**：阅读 `docs/plan/roadmap.md`、当前里程碑 spec 及关联 ADR；越界需求先改 spec 再动手。
2. **目标对齐**：向用户复述业务目标、验收标准（DoD）、Not-in-scope 与预计改动规模。
3. **编码前设计与探索**：若跨模块或触及 `src/core/`，先执行 `code-explore`（Architect 模式），确认不违背 `scripts/check-arch-boundaries.mjs` 依赖策略与 ADR-0005。
4. **切分支**：确保从 `main`（或栈中前序分支）切出 `feat/<topic>`，绝不在 `main` 上直接提交。
5. **窄范围实现与测试**：
   - 先写行为契约测试（Test Behavior Not Implementation），再补实现；
   - 若净改动预计超过 15 文件或 450 行，切换到 `playbooks/stack.md` 拆成 Stacked PRs。
6. **确定性门禁**：
   ```bash
   pnpm run arch && pnpm run typecheck && pnpm run hygiene && pnpm test
   ```
7. **决策与文档同步**：有设计取舍或边界约定，同步落盘 `docs/decisions/`（更新 `docs/decisions/README.md`）或 `docs/adr/`。
8. **英文提交与独立验证**：
   - 使用英文 Conventional Commit（`feat(scope): subject`）提交；
   - 触发 `pr-verifier` 产出绑定当前 HEAD SHA 的 `PASS` / `PASS+NOTES` 证据块，并填入 PR 模板提交 PR。
