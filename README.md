# mo — 一个从 0 到 1 的 CodeAgent

mo 是一个从零构建的 CodeAgent：以业界主流实现（Claude Code、Codex CLI 等）的 harness 工程实践为参照，按里程碑逐层落地——从最小可用的 agent 循环起步，逐步长出可观测、可恢复、可扩展、可评估的完整形态，持续向产品级演进。在此过程中沉淀第一手判断：复杂度应该放在模型、prompt 还是 harness。

## 设计原则

1. **模型与 harness 严格解耦**。模型是可替换的决策核心，harness 负责环境感知、工具执行与状态维持；换模型不重写 harness。
2. **事件日志是唯一事实来源**。上下文、会话恢复、回放、评估全部从同一条 append-only 事件流派生（事件溯源）。
3. **核心循环保持小**。loop 本身几百行就该写完；一切新能力以工具/策略/插件的形式挂在循环外，而不是改循环。

## 架构总览

![mo 架构总览](docs/assets/architecture.png)

事件溯源架构：Event Log（append-only 事件流）是唯一事实来源，上下文组装、会话恢复、确定性回放、前端渲染、评估全部从同一条事件流派生；换前端、换模型、增删工具均不动核心循环与事件模型。分层设计与决策依据见 [docs/adr/](docs/adr/README.md) 与 [docs/plan/roadmap.md](docs/plan/roadmap.md)。

## 快速开始

前置：Node.js ≥ 22，以及一个 Anthropic 兼容端点的 API key（默认对接 GLM 的 Anthropic 兼容端点；任何兼容端点都可通过 `MO_BASE_URL` 替换）。

```bash
git clone <repo-url> mo && cd mo
npm install
cp .env.example .env      # 编辑 .env，填入 MO_API_KEY
npm run mo                # 交互式 REPL；一次性执行：npm run mo -- -p "任务描述"
```

常用入口（完整参数见 `mo --help` 或 [src/args.ts](src/args.ts)）：

```bash
npm run mo -- --preset minimal -p "..."      # 极简形态（bash + editor 两工具）
npm run mo -- --permission auto -p "..."     # 权限模式：ask | auto | edit-only
npm run mo -- --sandbox seatbelt -p "..."    # macOS Seatbelt 系统级沙箱
npm run mo -- --resume traces/<sid>.jsonl    # 进程被杀后从事件流无损恢复
npm run mo -- --replay traces/<sid>.jsonl    # 本地确定性回放校验（不调 API）

npm test && npm run typecheck               # 测试与类型检查
```

## 文档导航

| 路径 | 内容 |
|---|---|
| [`docs/adr/`](docs/adr/README.md) | 架构决策记录（不可逆决策的背景/决策/备选/后果） |
| [`docs/decisions/`](docs/decisions/README.md) | 轻量决策日志（一般性结论的落盘位置） |
| [`docs/plan/roadmap.md`](docs/plan/roadmap.md) | 总路线图：里程碑、贯穿性纪律、风险对策 |
| [`docs/plan/milestones/`](docs/plan/milestones/) | 每个里程碑的 spec（范围、Not-in-scope、DoD）与 retro |
| [`docs/notes/reading-list.md`](docs/notes/reading-list.md) | 按里程碑组织的源码阅读与资料清单 |
| [`docs/eval/`](docs/eval/README.md) | 评估纪律、任务集格式、trace 归档规则 |
| [`docs/workflow.md`](docs/workflow.md) | AI 协同研发与 PR 交付工作流操作手册（架构守卫、独立 Verifier、Stacked PRs） |

## 当前状态

M1–M7 已完成（minimal agent → 可观测与可恢复 → 能力扩展 → 插件化 → 沙箱与权限 → 评估闭环 → TUI 界面，详见 [docs/eval/runs/](docs/eval/runs/) 与 [roadmap](docs/plan/roadmap.md)）。

**M4 — 插件化（已完成，2026-08-25）**：`--preset minimal|standard` 纯配置切运行形态（核心 loop 零改动），`--plugin <path>` 装配期加载第三方工具，`--config <json>` 声明式自定义组合。minimal 形态重跑 M1 任务集 **5/5**（与 M1 基线一致）、standard **6/6**。接口文档见 [docs/plugins.md](docs/plugins.md)。

**M5 — 沙箱与权限（已完成，2026-08-26）**：ADR-0007 的权限通道上构建两轴体系——权限决策层（bash 命令静态解析 + 规则引擎 verdict 三态 × 模式矩阵 `--permission ask|auto|edit-only`，ADR-0008 uncertain fail-closed）与 macOS Seatbelt 系统级沙箱（`--sandbox seatbelt`，workspace-write 式，与权限模式正交）。五类危险命令（递归删除/网络外传/写敏感路径/后台驻留/混淆）全部前置拦截且审计事件可归因（source + 命中规则）。对照笔记见 [docs/notes/m5-sandbox-notes.md](docs/notes/m5-sandbox-notes.md)。

**M6 — 评估闭环（已完成，2026-08-27）**：评估 harness 成体系——24 个任务的 mini-eval 集合（20 个自建 + 4 个 vendored Terminal-Bench 任务，Apache-2.0，来源与改动见各任务 `SOURCE.md`），runner 产出结构化 run JSON，`compare-runs.mjs` 生成同口径对比报告（口径告警 / 翻转明细 / per-task 指标）；验收器洁净副本执行 + 考卷哈希钉死。评估纪律与任务集格式见 [docs/eval/](docs/eval/README.md)。

**M7 — TUI 界面（已完成，2026-09）**：渲染接缝经受第二前端检验——全屏 inline TUI 与行式 REPL 共享同一份从事件流派生的视图模型，resume 历史可视化重建；核心循环与事件模型零改动（以核心目录相对 main 分支 git diff 为空作结构性验证）。

## 管理方式

- **ADR 纪律**：任何"改起来疼"的决策，动手前必须先有 ADR。
- **里程碑流程**：spec → 实现 → tag（`m1-minimal` …）→ retro 复盘。
- **评估门禁**：从 M1 起维护固定的 mini-eval 任务集（初版 5 个，M6 扩至 24 个），每个里程碑收尾必跑。
- **三次法则**：第一次写死，第二次抽接口，第三次才泛化。插件化（M4）由前三个里程碑的真实痛点驱动，不凭想象抽象。
- **狗粮**：M1 完成后，用 mo 开发 mo。

## 技术栈

TypeScript + Node.js（[ADR-0001](docs/adr/0001-use-typescript.md)），极简 CLI、内核渲染分离（[ADR-0002](docs/adr/0002-thin-cli-kernel-rendering-split.md)）。

## 许可

[MIT](LICENSE)。`docs/eval/tasks/TB*/` 下 4 个 vendored 任务来自 [terminal-bench](https://github.com/laude-institute/terminal-bench)（Apache-2.0），来源与改动记录在各任务 `SOURCE.md`。
