# mo — Agent 工作指引

mo 是一个从零构建、持续向产品级演进的 CodeAgent 项目（TypeScript）：对标业界主流实现，把 agent harness 的工程实践摸透，形成自己的判断。

## 动手前必读

1. `docs/plan/roadmap.md` — 总路线图；从里程碑总表的状态列确认当前里程碑
2. 当前里程碑 spec（`docs/plan/milestones/`）— 范围、Not-in-scope、DoD
3. 与任务相关的 `docs/adr/` 与 `docs/decisions/` — 不推翻已定决策；确需推翻时写新 ADR 取代旧的

## 决策落盘（分级）

| 量级 | 位置 | 时机 |
|---|---|---|
| 架构级、改起来疼 | `docs/adr/`（全模板，见其 README） | 动手前 |
| 一般结论（设计取舍、调查结果、特性方案） | `docs/decisions/`（极简格式） | 讨论结束时 |
| 范围 / 计划变更 | 直接改 milestone spec 与 roadmap | 变更时 |
| 任务追踪 / 优先级与排期 | GitHub Issues / Milestones / Labels（中文） | 立项 / 拆分 / 推进时 |

## 纪律

- 严守当前里程碑的 Not-in-scope；越界需求先改 spec 再动手
- 讨论有结论必须落盘并 commit，由 agent 负责，不等用户提醒
- 评估任务集变动与 mini-eval 结果记录到 `docs/eval/`
- `traces/` 不进 git；代码使用中文注释与中文文档，与现有风格一致
- **commit message 用英文（2026-08-27 起，随开源准备确立）**：subject 与 body 均为英文；`type(scope): subject` 前缀照旧。代码注释与文档仍用中文——只有 commit message 用英文
- **分支纪律（2026-08-20 起）**：开始新特性 / 里程碑开发时，默认从 main 新开分支（命名 `feat/<里程碑或特性>`，如 `feat/m2-observability`），**不允许直接在 main 上开发提交**。main 只接收评审通过后的合并；里程碑合回 main 后打 tag（`m1-minimal` 式）。文档类小改动（错字、状态列更新）不受此限
- **验证三律（2026-08-21 起，源自 M2 五轮评审 21 个 finding 的根因提炼）**：
  1. **复现先行，量级对齐，同构回归**——修 bug 前先写「当前代码上必然失败」的复现，输入量级与真实场景一致（1200 字符测不出 200k 的统计错误）；修复后重跑与被修场景同构的既有验证（含真机），前置检查类改动尤其要重跑它所前置的链路；全绿只认 Tests 行 / 退出码，不看截断的输出尾巴
  2. **比较与统计必须同口径、同时刻**——「期望 vs 实际」的期望从被验证事件发生前一刻的状态重建（不是「上一个同类事件」）；收益/成本按实际将被操作的派生视图计算（不是原始数据）；写比较前自问：两边是否同一时刻、同一投影、同一编码层
  3. **同一语义只有一个实现**——同一份数据的所有消费路径共享同一个解析/容错入口（各写一份必出洞）；「从 trace 恢复会话」的绑定环境（cwd、model、systemPrompt、工具状态）集中在一个恢复清单里：要么沿用、要么显式拒绝，新增绑定项按此模式接入

## 独立审核纪律（防挑刺-修复无限循环）

引入第三方模型/独立评审审查 PR 时，按以下边界收敛，避免串行接力与范围膨胀：

1. **确定性门禁先行**：送审前先通过 `npm test` 与 `npm run typecheck`，不把语法/类型/既有单测问题留给审核者。
2. **并行初审 + 单次汇总裁决**：同一份 `main..HEAD` diff 连同 PR Charter（目标、Not-in-scope、已接受边界）**并行**交给异构模型审查；由主责任人逐条回代码核实、去重并裁决冲突，**集中一轮修复**，避免串行接力反复拉扯。
3. **硬划阻断线与范围守恒**：
   - 仅「本 PR 引入」的高/中风险缺陷、回归或安全漏洞作为**阻断项**在本 PR 修复；
   - `main` 既有问题与低风险/极端边角默认**不扩大本 PR 改动面**，改为落决策文档记录已知边界或另开 follow-up。
4. **两轮收口（Stopping Rule）**：首轮审完集中修复后，仅在修复涉及核心逻辑/安全规则时做第 2 轮 **verify-only 增量复核**（只核对增量 commit 是否修妥且无新回归，禁止开新坑）；不进入第 3 轮。

## PR 交付与协同工作流入口（2027-01-01 起）

流程细则不堆砌在本文，统一按需加载 `.agents/skills/` 并以确定性脚本作为唯一事实来源（决策见 `docs/decisions/2027-01-01-pr-delivery-workflow.md`）：

- **主入口路由**：`.agents/skills/pr-workflow/SKILL.md`（目标对齐 → 路由到 `feature` / `bugfix` / `refactor` / `stack` / `babysit` / `shipping` Playbook）；
- **编码前探索与设计**：`.agents/skills/code-explore/SKILL.md`（How / Why / Architect）；
- **写/验分离验证**：`.agents/skills/pr-verifier/SKILL.md` + `pnpm run verify -- --base <base> --markdown`（生成绑定 HEAD SHA 的 `PASS` / `PASS+NOTES` / `FAIL` 凭证）；
- **本地硬门禁与栈运维**：`pnpm run arch`（五层架构与内核 stdio 静态守卫）、`pnpm run stack status|babysit|ship`（Stacked PR 状态观测、托管诊断与自下而上合入）。


