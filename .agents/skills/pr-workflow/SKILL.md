---
name: pr-workflow
description: >
  高吞吐、高确定性的 AI 协同研发与 PR 交付主入口路由器（借鉴 pstack / poteto-mode）。
  当用户发起特性开发、缺陷修复、架构重构、大任务拆分 Stacked PRs、托管已有 PR（babysit）、
  或准备验证并合入 PR 栈（shipping）时触发。它先对齐目标与边界，再按需加载对应 Playbook，
  串联架构守卫、独立 Verifier 自证与自下而上合入。
---

# PR Delivery Workflow（单入口路由）

本技能是 `mo` 仓库的研发与 PR 交付总控入口。核心原则：
1. **想跑得快，先扎得深**：先对齐目标、守住边界、跑通单任务自证闭环，再谈并行与批量合入。
2. **规则焊进工具，不堆散文**：所有确定性检查统一调用仓库脚本（`pnpm run arch` / `hygiene` / `typecheck` / `test` / `verify` / `stack`），绝不靠口头承诺。
3. **写/验分离（Green CI ≠ Done）**：编写代码的 Agent 不自证合入，必须由独立 Verifier 产出绑定当前 HEAD SHA 的 `PASS` 证据。

## Step 1：目标对齐（编码前必做）

收到非平凡任务时，禁止直接改代码。先用 3–5 行向用户**反向复述**：
- **目标与要解决的问题**（用自己的话，不照抄原句）；
- **验收标准（DoD）**：怎样才算可证明地完成；
- **明确不做（Not-in-scope）**：防止顺手扩大改动面；
- **预计 PR 形态**：单个窄 PR（目标 ≤ 15 文件、≤ 450 净变动行），还是拆为 Stacked PR 栈。

同时按 `AGENTS.md` 读完相关 `docs/plan/roadmap.md`、当前里程碑 spec 与相关 `docs/adr/` / `docs/decisions/`。

## Step 2：路由到对应 Playbook

根据任务主场景，**仅读取对应的一份 Playbook** 并将其步骤转为当前执行清单（不要一次性全量加载所有文档污染上下文）：

| 场景 | 读取 Playbook | 常用配合 Skill / 命令 |
|---|---|---|
| 新功能 / 特性开发 | `playbooks/feature.md` | `code-explore`、`pr-verifier`、`pnpm run verify` |
| 缺陷修复 / 回归排查 | `playbooks/bugfix.md` | `code-explore`（Why 模式）、`pr-verifier` |
| 模块重构 / 边界调整 | `playbooks/refactor.md` | `code-explore`、`pnpm run arch`、`pr-verifier` |
| 大任务拆 Stacked PR 栈 | `playbooks/stack.md` | `pnpm run stack status`、`pr-verifier` |
| 盯守已开 PR（CI/评论/冲突） | `playbooks/babysit.md` | `pnpm run stack babysit`、`open-code-review` |
| 校验并自下而上合入 PR 栈 | `playbooks/shipping.md` | `pr-verifier`、`pnpm run stack ship` |

> 需要快速回顾工程纪律短名时，读取 `references/principles.md`。

## Step 3：执行铁律（跨所有 Playbook 通用）

- **分支纪律**：严禁直接在 `main` 上开发提交；新任务从 `main`（或栈中前一个 PR 的分支）切出 `feat/<topic>` / `fix/<topic>`。
- **确定性门禁**：本地改动完成后依次通过：
  ```bash
  pnpm run arch && pnpm run typecheck && pnpm run hygiene && pnpm test
  ```
- **提交规范**：commit message（subject 与 body）和 PR 标题统一为英文 Conventional Commit（`type(scope): subject`），代码注释与文档保持中文。
- **独立验证门禁**：开 PR 或推送新 commit 后，必须触发 `pr-verifier`（独立上下文/子 Agent）运行 `pnpm run verify -- --markdown`，将带 `<!-- mo-verifier: ... sha=<HEAD> -->` 的证据写入 PR 正文或评论。
- **决策落盘**：凡涉及架构边界、取舍或已知 Wontfix，同步落盘 `docs/adr/` 或 `docs/decisions/`（并更新 `docs/decisions/README.md` 索引）再收口。
