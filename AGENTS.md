# mo — Agent 工作指引

学习型 CodeAgent 项目（TypeScript）。目标不是产品，是摸透 agent harness 的工程实践——只求理解到位，不追求生产可用。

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

## 纪律

- 严守当前里程碑的 Not-in-scope；越界需求先改 spec 再动手
- 讨论有结论必须落盘并 commit，由 agent 负责，不等用户提醒
- 评估任务集变动与 mini-eval 结果记录到 `docs/eval/`
- `traces/` 不进 git；代码使用中文注释与中文文档，与现有风格一致
- **分支纪律（2026-08-20 起）**：开始新特性 / 里程碑开发时，默认从 main 新开分支（命名 `feat/<里程碑或特性>`，如 `feat/m2-observability`），**不允许直接在 main 上开发提交**。main 只接收评审通过后的合并；里程碑合回 main 后打 tag（`m1-minimal` 式）。文档类小改动（错字、状态列更新）不受此限
