## 目标与改动摘要

<!-- 解决什么问题？做了哪些关键改动？核心设计取舍及理由是什么？ -->

## 不在本期范围（Not-in-scope）

<!-- 明确本 PR 刻意不做的事项，避免审核者将相邻改造当成遗漏项 -->
- 

## 已知边界与已接受取舍（Wontfix）

<!-- 列出已评估并接受的限制或权衡（可引用 docs/adr/ 或 docs/decisions/），防止多轮审核重复上报 -->
- 

## 验证证据

<!-- 粘贴实际执行结果，全绿以 Tests 行 / 退出码为准 -->
- [ ] `npm test`：
- [ ] `npm run typecheck`：
- [ ] `git diff --stat main -- src/core/`（如适用）：
- [ ] 真机对话 / eval 验证（如适用）：

## 提交前核对

- [ ] Commit message（及若 Squash merge 时的 PR 标题）均为英文（`type(scope): subject`）
- [ ] 新增缺陷修复均已复现先行，并补充同构回归测试
- [ ] 涉及设计取舍或边界说明已同步落盘 `docs/decisions/`（或 `docs/adr/`）与索引
