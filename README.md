# mo — 一个从 0 到 1 的学习型 CodeAgent

**这不是一个产品，是一次学习工程。** 目标是通过亲手构建一个完整的 CodeAgent，摸透业界主流实现（Claude Code、Codex CLI 等）在 agent harness 上的工程实践，并形成"复杂度应该放在哪里"的第一手判断。

## 设计原则

1. **模型与 harness 严格解耦**。模型是可替换的决策核心，harness 负责环境感知、工具执行与状态维持；换模型不重写 harness。
2. **事件日志是唯一事实来源**。上下文、会话恢复、回放、评估全部从同一条 append-only 事件流派生（事件溯源）。
3. **核心循环保持小**。loop 本身几百行就该写完；一切新能力以工具/策略/插件的形式挂在循环外，而不是改循环。

## 文档导航

| 路径 | 内容 |
|---|---|
| [`docs/adr/`](docs/adr/README.md) | 架构决策记录（不可逆决策的背景/决策/备选/后果） |
| [`docs/decisions/`](docs/decisions/README.md) | 轻量决策日志（一般性结论的落盘位置） |
| [`docs/plan/roadmap.md`](docs/plan/roadmap.md) | 总路线图：里程碑、贯穿性纪律、风险对策 |
| [`docs/plan/milestones/`](docs/plan/milestones/) | 每个里程碑的 spec（范围、Not-in-scope、DoD）与 retro |
| [`docs/notes/reading-list.md`](docs/notes/reading-list.md) | 按里程碑组织的源码阅读与资料清单 |
| [`docs/eval/`](docs/eval/README.md) | 评估纪律、任务集格式、trace 归档规则 |

## 当前状态

M1–M4 已完成（minimal agent → 可观测与可恢复 → 能力扩展 → 插件化，详见 [docs/eval/runs/](docs/eval/runs/) 与 [roadmap](docs/plan/roadmap.md)）。

**M4 — 插件化（已完成，2026-08-25）**：`--preset minimal|standard` 纯配置切运行形态（核心 loop 零改动），`--plugin <path>` 装配期加载第三方工具，`--config <json>` 声明式自定义组合。minimal 形态重跑 M1 任务集 **5/5**（与 M1 基线一致）、standard **6/6**。接口文档见 [docs/plugins.md](docs/plugins.md)。

**M5 — 沙箱与权限（2026-08-26）**：ADR-0007 的权限通道上构建两轴体系——权限决策层（bash 命令静态解析 + 规则引擎 verdict 三态 × 模式矩阵 `--permission ask|auto|edit-only`，ADR-0008 uncertain fail-closed）与 macOS Seatbelt 系统级沙箱（`--sandbox seatbelt`，workspace-write 式，与权限模式正交）。五类危险命令（递归删除/网络外传/写敏感路径/后台驻留/混淆）全部前置拦截且审计事件可归因（source + 命中规则）。对照笔记见 [docs/notes/m5-sandbox-notes.md](docs/notes/m5-sandbox-notes.md)。

## 管理方式

- **ADR 纪律**：任何"改起来疼"的决策，动手前必须先有 ADR。
- **里程碑流程**：spec → 实现 → tag（`m1-minimal` …）→ retro 复盘。
- **评估门禁**：从 M1 起维护 5 个固定 mini-eval 任务，每个里程碑收尾必跑。
- **三次法则**：第一次写死，第二次抽接口，第三次才泛化。插件化（M4）由前三个里程碑的真实痛点驱动，不凭想象抽象。
- **狗粮**：M1 完成后，用 mo 开发 mo。

## 技术栈

TypeScript + Node.js（[ADR-0001](docs/adr/0001-use-typescript.md)），极简 CLI、内核渲染分离（[ADR-0002](docs/adr/0002-thin-cli-kernel-rendering-split.md)）。
