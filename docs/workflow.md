# AI 协同研发与 PR 交付工作流手册

本手册面向人类开发者与协作者，说明在 `mo` 仓库中如何日常使用这套「高吞吐、高确定性」的 AI 协同研发与 Pull Request 交付工作流（设计决策见 [2027-01-01-pr-delivery-workflow.md](decisions/2027-01-01-pr-delivery-workflow.md)）。

---

## 1. 一句话分工与全链路总览

**你负责定目标、划边界、拍板合入；Agent 负责按场景 Playbook 探索、编码、跑确定性门禁并自证清白。**

```text
1. 提目标（不微操）
      │  Agent 先反向复述目标 / DoD / Not-in-scope
      ▼
2. 探索与设计（code-explore）
      │  How 查调用链 / Why 查 ADR 与历史 / Architect 评估爆炸半径与切片
      ▼
3. 窄 PR 编码与硬门禁（feature / bugfix / refactor / stack）
      │  pnpm run arch && pnpm run typecheck && pnpm run hygiene && pnpm test
      ▼
4. 写/验分离独立验证（pr-verifier）
      │  独立上下文跑 pnpm run verify -- --base <base> --markdown + 真实运行面抽检
      │  产出绑定当前 HEAD SHA 的 <!-- mo-verifier: PASS|PASS+NOTES sha=<HEAD> -->
      ▼
5. PR 托管与自下而上合入（babysit → shipping）
      │  pnpm run stack babysit --pr <num>   （CI / 冲突 / 评论 / SHA 凭证全清零）
      │  pnpm run stack ship --pr <num>      （默认 dry-run；--execute 自下而上串行合入）
```

核心铁律（缺一不可）：
- **规则焊进工具**：架构边界与代码规范优先由 `pnpm run arch`、`pnpm run hygiene` 和单测拦住，不靠长篇自然语言文档祈祷模型遵守。
- **Green CI ≠ Done**：编译和单测绿灯不等于可合入；必须持有匹配当前 HEAD SHA 的独立 Verifier 凭证。
- **窄 PR & 自下而上合入**：单 PR 建议 ≤ 15 个文件且 ≤ 450 净变动行；大任务拆成 Stacked PR 栈，合并时从栈底（`base === main`）向上串行落入主干，遇到首个未就绪 PR 即停。

---

## 2. 日常 6 种场景：怎么指挥 AI

不需要手把手教 AI 每一步改哪行，直接给出**目标、验收标准、不做什么（Not-in-scope）**即可：

| 场景 | 对 AI 的自然语言口令示例 | 自动命中的 Skill / Playbook |
|---|---|---|
| **摸底与架构推演** | “用 `code-explore` 梳理 `src/core/resume.ts` 怎么运转 / 为什么这样写 / 改动影响面” | `.agents/skills/code-explore/SKILL.md` |
| **开发新特性** | “按 PR 工作流实现 XXX，验收标准是 YYY，这次不做 ZZZ” | `pr-workflow` → `playbooks/feature.md` |
| **修复缺陷** | “按 bugfix 流程修这个问题：现象是 XXX”（强制先写当前必挂复现） | `pr-workflow` → `playbooks/bugfix.md` |
| **行为等价重构** | “按 refactor 流程收敛 XXX 模块耦合，外部行为不变” | `pr-workflow` → `playbooks/refactor.md` |
| **大任务拆 PR 栈** | “按 stack 流程把需求拆成 2–3 个可独立验证的 Stacked PRs” | `pr-workflow` → `playbooks/stack.md` |
| **独立验收** | 另开新会话或派独立子 Agent：“作为独立 Verifier 验证当前分支并产出报告” | `.agents/skills/pr-verifier/SKILL.md` |
| **盯单与合入** | “按 babysit 流程托管 PR #30” / “按 shipping 流程检查并合入 PR #30” | `pr-workflow` → `babysit.md` / `shipping.md` |

---

## 3. 单个 PR 的标准 5 步走法

### 第 1 步：对齐目标并切出特性分支
严禁直接在 `main` 上提交；新任务统一从 `main` 切分支：
```bash
git checkout -b feat/<topic> main   # 或 fix/<topic>、refactor/<topic>
```
在动手前确认 Agent 已经反向复述了：要解决的问题、验收标准（DoD）、Not-in-scope，以及是否需要拆成 Stacked PR。

### 第 2 步：编码、单测与本地硬门禁
提交前本地依次跑通全部确定性门禁：
```bash
pnpm run arch && pnpm run typecheck && pnpm run hygiene && pnpm test
```
- commit message（subject 与 body）和 PR 标题统一为**英文** Conventional Commit（如 `feat(tools): support ignore patterns`）；代码注释与文档继续使用中文。
- 涉及设计取舍或边界说明，同步落盘 `docs/decisions/`（更新 `docs/decisions/README.md`）或 `docs/adr/`。

### 第 3 步：独立 Verifier 签发 HEAD SHA 凭证
工作区提交干净后，在独立上下文（或独立子 Agent）中执行：
```bash
pnpm run verify -- --base main --markdown
```
并按 [pr-verifier/SKILL.md](../.agents/skills/pr-verifier/SKILL.md) 补充至少 1 项与本次改动同构的真实运行面抽检，将完整 Markdown 报告贴入 PR 正文“验证证据”段或以 PR 评论发表。

裁决含义：
- **`PASS`**：全部硬门禁退出码 0、工作区干净、未触发窄 PR / 内核提示，自动嵌入 `<!-- mo-verifier: PASS sha=<HEAD> -->`。
- **`PASS+NOTES`**：全部硬门禁通过，但存在需人工知晓的提示（如改动超过 15 文件 / 450 行、触及 `src/core/`、`loop.ts > 300` 行）。合入时需人工核对 Notes 后显式加 `--allow-notes`。
- **`FAIL` / `INCOMPLETE`**：任一必检项失败或使用了 `--skip-tests`；绝不颁发可合入凭证。

> **防过期机制**：PR 创建后只要再推送任何新 commit，`HEAD SHA` 变化，旧凭证会自动被判定为 `STALE` 并阻断合入——必须重跑 `pnpm run verify` 并把新报告评论到 PR。

### 第 4 步：PR 托管清零阻断项（`babysit`）
```bash
pnpm run stack babysit --pr <PR号>
# 若已人工核对 PASS+NOTES 且可接受：
pnpm run stack babysit --pr <PR号> --allow-notes
```
根据输出的 blocker 列表逐项处理：
- **合并冲突**：rebase 最新 base 并解冲突；
- **CI 失败**：拉取真实失败日志定位根因，严禁放宽断言凑绿；
- **审核评论**：遵循 [AGENTS.md](../AGENTS.md) 独立审核四条纪律（仅本 PR 引入的中/高风险缺陷阻断修复，集中一轮处理，最多 2 轮收口）；
- **凭证 `MISSING` 或 `STALE`**：重跑第 3 步并把最新证据评论到 PR。

直到命令输出 `Status: MERGE-READY` 且退出码为 `0`。

### 第 5 步：安全合入（`shipping`）
```bash
# 先 dry-run 预览合入计划（默认不会真的合入）
pnpm run stack ship --pr <PR号> --allow-notes

# 确认无误后执行合入
pnpm run stack ship --pr <PR号> --allow-notes --execute --method squash
```

---

## 4. Stacked PRs（窄 PR 栈）实战走法

当单个需求超过建议阈值（> 15 文件或 > 450 净行），或天然分为多层（例如：契约/基础设施 → 核心逻辑 → 接线与文档）时，拆成一条顺序依赖栈：

```text
main  ◄──  PR #101 (feat/x-part1: 契约与基础工具，独立可测)
               ◄──  PR #102 (feat/x-part2: 核心实现，基于 feat/x-part1)
                        ◄──  PR #103 (feat/x-part3: CLI/UI 接线，基于 feat/x-part2)
```

关键操作：
1. **逐层建支与开 PR**：第 `k` 层从第 `k-1` 层切分支，开 PR 时设置 `--base <第 k-1 层分支>`，在正文注明 `Stack k/N (base: #<prev>)`。
2. **随时看整栈健康度**：
   ```bash
   pnpm run stack status
   ```
   一眼看到每层的拓扑深度、`READY / BLOCKED` 状态、Verifier 凭证是否新鲜，以及从栈底向上连续可合入的前缀长度。
3. **自下而上合入（Bottom-Up Merging）**：
   - 运行 `pnpm run stack ship --pr 101 --execute --method squash`；
   - 脚本在合入 `#101` 之前，会**先自动把 `#102` 的 base 分支 retarget 到 `main`**（避免 GitHub 在删分支时误关 `#102`）；
   - `#101` 合入后若栈中仍有 `#102`、`#103`，脚本会**主动暂停**，等你把 `#102` rebase 到更新后的 `main`、重跑 CI 与 `verify` 刷新新 SHA 凭证后，再合入 `#102`——杜绝带着过期验证合入前移的主干。
4. **越级保护**：若 `#101` 未就绪（哪怕 `#102` 和 `#103` 都是绿灯且带新鲜 `PASS`），`ship` 会在 `#101` 处立即 `[STOP]`，绝不越级合入上层 PR。

---

## 5. 全部命令速查表

| 命令 | 作用 | 常用参数 / 环境变量 |
|---|---|---|
| `pnpm run arch` | AST 静态检查 `src/` 分层依赖边界与 `core/` 禁止直写 stdio | `--json` |
| `pnpm run hygiene` | 检查禁止入库文件（`traces/`、`.env`）、eval 路径脱敏与提交规范 | `--check-commits main..HEAD`、`--check-pr-title` |
| `pnpm run verify` | 一键跑齐 typecheck / arch / hygiene / commits / vitest / CLI smoke 与范围观测 | `--base <ref>`、`--markdown`、`--json`、`--skip-tests`（仅快检不发证） |
| `pnpm run stack status` | 查看全部打开 PR 的栈拓扑、CI 与 Verifier 凭证状态 | `--base main`、`--allow-notes`、`--strict-macos`、`--json` |
| `pnpm run stack babysit` | 诊断单个 PR 距 `MERGE-READY` 还差哪些阻断项（退出码 0=就绪，1=待处理） | `--pr <num>`、`--allow-notes`、`--strict-macos`、`--json` |
| `pnpm run stack ship` | 规划并执行自下而上合入（**默认 dry-run**） | `--pr <num>`、`--execute`、`--method squash\|merge\|rebase`、`--allow-notes` |

> **自定义 `gh` 路径**：`pnpm run stack ...` 默认调用 `PATH` 上的 `gh`；如需使用特定路径（例如 IDE/插件提供的 `gh` 包装脚本），可通过环境变量 `GH_BIN=/path/to/gh pnpm run stack status` 指定。

---

## 6. 常见报错与自愈排查

| 现象 / 报错 | 原因 | 处理方式 |
|---|---|---|
| `pnpm run arch` 报 `[layer-boundary]` 或 `[core-no-direct-stdio]` | 引入了违反 ADR-0002/0005/0006/0007 的跨层依赖或内核终端直写 | 直接按终端打印的 `替代:` 提示改写（例如改从 `../provider/types.ts` 导入抽象接口，或改发 `KernelEvent`） |
| `verify` 输出 `PASS+NOTES` 但没有 `<!-- mo-verifier: ... -->` | 工作区存在未提交改动 | 先 `git commit` 保持工作区干净，再重跑 `pnpm run verify -- --base <base> --markdown` |
| `babysit` 报 `Verifier 凭证已过期（STALE）` | 推送了新 commit，HEAD SHA 已变更 | 重跑 `pnpm run verify -- --base <base> --markdown`，把新报告评论到 PR |
| `babysit` 报 `PASS+NOTES` 阻断 | Verifier 附带了范围或内核变更提醒，默认需人工确认 | 审阅报告中的 `Notes` 确认无风险后，在命令后追加 `--allow-notes` |
| `pnpm run stack ...` 提示未登录 GitHub CLI | 本机默认 `gh` 尚未认证 | 运行 `gh auth login` 登录，或用 `GH_BIN=<已认证gh路径>` 指定 |
| 沙箱内跑 `pnpm test` 仅 `tests/seatbelt.test.ts` 失败（exit 71） | macOS Seatbelt 不支持在已沙箱化的终端内嵌套 `sandbox-exec` | 在非沙箱宿主终端执行完整 `pnpm test` / `pnpm run verify`（CI 中 `macos-seatbelt.yml` 为非阻断提示） |

---

## 7. 相关文档地图

- 仓库总纪律与入口：[AGENTS.md](../AGENTS.md)
- 工作流设计决策与备选权衡：[docs/decisions/2027-01-01-pr-delivery-workflow.md](decisions/2027-01-01-pr-delivery-workflow.md)
- GitHub Actions 流水线决策：[docs/decisions/2026-12-29-github-ci-pipeline.md](decisions/2026-12-29-github-ci-pipeline.md)
- Agent 技能与 Playbook 源码：[.agents/skills/pr-workflow/](../.agents/skills/pr-workflow/SKILL.md)、[.agents/skills/code-explore/](../.agents/skills/code-explore/SKILL.md)、[.agents/skills/pr-verifier/](../.agents/skills/pr-verifier/SKILL.md)
