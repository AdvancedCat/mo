## 目标与改动摘要

<!-- 解决什么问题？做了哪些关键改动？核心设计取舍及理由是什么？ -->

<!-- 若属于 Stacked PR 栈，请注明栈位置，例如：Stack 1/3 (base: main) -->

## 不在本期范围（Not-in-scope）

<!-- 明确本 PR 刻意不做的事项，避免审核者将相邻改造当成遗漏项 -->
- 

## 已知边界与已接受取舍（Wontfix）

<!-- 列出已评估并接受的限制或权衡（可引用 docs/adr/ 或 docs/decisions/），防止多轮审核重复上报 -->
- 

## 验证证据（Independent Verifier）

<!-- 推荐直接粘贴 `pnpm run verify -- --base <base> --markdown` 的完整输出（含绑定当前 HEAD SHA 的 mo-verifier 凭证标记），并补充本次改动的真实运行面抽检记录 -->
- [ ] `pnpm run arch`（架构边界静态守卫）：
- [ ] `pnpm run typecheck`：
- [ ] `pnpm run hygiene`：
- [ ] `pnpm test`（贴完整 Tests 行与退出码）：
- [ ] 真实运行面抽检 / eval 验证（如适用）：

## 提交前核对

- [ ] Commit message（及若 Squash merge 时的 PR 标题）均为英文（`type(scope): subject`）
- [ ] 新增缺陷修复均已复现先行，并补充同构回归测试
- [ ] 涉及设计取舍或边界说明已同步落盘 `docs/decisions/`（或 `docs/adr/`）与索引
- [ ] 单 PR 保持窄范围（建议 ≤ 15 文件 / ≤ 450 净行）；超出时已在 Notes 说明理由或拆分为 Stacked PRs
