# M4 — 插件化

- 状态：✅ 已完成（2026-08-25，分支 `feat/m4-pluginization`，含评审轮修复——采纳记录见 [decisions/2026-08-25-m4-review-adoption.md](../../decisions/2026-08-25-m4-review-adoption.md)；待所有者合流）
- 预估周期：~2 周
- 前置依赖：M3 完成

## 目标

把"一切能力皆可替换"的架构方向正式落地：模型、工具集、沙箱、loop 策略、渲染层皆可配置组合。**抽象由 M1–M3 积累的真实痛点驱动，不凭想象设计。**

## In Scope

- [x] 可替换件清单：`ModelProvider` / `Toolset` / `LoopPolicy` / `Renderer`（`Sandbox` 接口**不在 M4 冻结**：M1–M3 没有真实沙箱/权限策略经验，凭想象定接口违反本里程碑「痛点驱动」原则；接口随 M5 实践定型，M4 只预留挂载点）
- [x] preset 机制：一份配置声明式组合出一种运行形态
- [x] 两个官方 preset：`minimal`（对标 M1：bash + editor）与 `standard`（M3 全量）
- [x] 插件接口的文档与一个第三方视角的示例插件（不进核心目录即可用）

## Not in Scope

- ❌ 动态加载 / 热插拔 / 插件市场
- ❌ 通用依赖图插件内核（学组合思想，不造通用框架）

## DoD

1. [x] **不改核心 loop 一行代码**，纯配置切出 minimal 与 standard 两个 preset（这是 ADR-0005 的终审）；——`git diff main -- src/core/loop.ts` 0 行、`src/tools/` 0 diff；core 仅 session/start 的 preset 字段加法（kickoff 声明的 schema 演进，M3 baseUrl 先例）
2. [x] 示例插件放在核心目录之外，不需要修改 `src/` 下任何文件即可被加载；——`examples/plugins/http_get.ts`，`--plugin` 加载即激活（真机验证工具集追加）
3. [x] 用 minimal preset 重跑 mini-eval，通过率与 M1 时代一致（证明重构无行为回归）；——5/5 对齐 M1 正式基线（[runs/2026-08-25](../../eval/runs/2026-08-25-m4-pluginization.md)），standard 6/6 对齐 M3
4. [x] 对照笔记：mo 的插件边界 vs 业界开源实现的边界，差异与理由。——[notes/m4-plugin-boundary-notes.md](../../notes/m4-plugin-boundary-notes.md)

## 学习目标

- 架构边界的判断：哪些抽象是真实痛点的解，哪些是想象出来的
- 多运行形态的组合本质：同一内核 + 不同 preset（业界实现普遍如此）

## Retro（2026-08-25）

### 结果

preset 机制落地：`--preset minimal|standard`、`--config <json>`（extends 继承）、`--plugin <path>`（装配期加载即激活）三种组合方式，产出注入 LoopDeps 既有字段——**loop.ts 与 src/tools/ 实现文件整个里程碑零改动**，「不改核心代码切运行形态」从 ADR 原则变成 git diff 可验证的事实（ADR-0005 终审通过）。mini-eval 双形态验证：minimal 5/5 对齐 M1 基线、standard 6/6 对齐 M3，0 干预。开工决策见 [decisions/2026-08-25-m4-kickoff-decisions.md](../../decisions/2026-08-25-m4-kickoff-decisions.md)。

### 学到了什么

- **preset 纯数据是本里程碑最值钱的形态判断**：工具只引用模型可见名，代码（工厂）只住在 catalog 与插件两处。数据/代码分离的直接红利：形态可落 trace 快照、resume 可按名单校验、配置错误可在装配期全部暴露（未知名/递归/重名/坏形状）。反过来，若 preset 内联代码（工厂函数），这三样全部做不到。
- **配置化的隐藏成本是恢复语义**：引入「可组合形态」的同一刻，「会话与形态的绑定」必须回答（沿用/拒绝/快照三选一）。M2 恢复清单模式直接复用——preset 入 session/start、显式不同拒绝、自定义形态要求显式传回。业界实现普遍不把工具集当会话绑定项校验，这是事件溯源架构给的一致性红利，也是 mo 与「业界普遍做法」的一个真实分歧点。
- **可替换的证明分级**：Toolset 拿运行证明（两 preset + 外部插件真实切出不同工具集）；ModelProvider / Renderer / LoopPolicy 只拿结构证明（接口 + 组合点，不造第二实现）。「每件都造两个实现来证明可替换」是想象出来的需求——M1–M3 的真实痛点只出在工具集（M3 retro 留的债：子 agent 工具集装配层写死）。
- **测试抓到的 bug 值得记录**：--config 合并时直接引用了基 preset 的数组，插件「加载即激活」的 push 污染了内置常量 BUILTIN_PRESETS（跨用例泄漏，闭合性测试暴露）。教训入代码注释：装配层不得改写任何共享常量，合并必须显式拷贝。
- **minimal 形态的独立收敛**：mo minimal（bash + editor + 锁提示词）与 dsh agent preset 的 minimal 自述（"a fixed-prompt, two-tool coding-agent composition"）形态完全一致——「两工具最小充分集」是业界经验值，不是本地偏好。

### 接缝层增长报告（ADR-0005 评审要求的显式披露）

- 新增 `src/preset/`（types 84 + assemble 276 + catalog 46 + presets 34 = 440 行）、`src/render/types.ts`（17 行）、`examples/plugins/http_get.ts`（85 行）
- cli.ts 净增 ~75 行（装配逻辑改造 + preset 决策）；loop.ts 226 行（警示线 300 以内，未动）
- 复杂度从「写死在 cli.ts 的装配」迁移到「preset 装配层」——迁移是有意的（可组合性所在），总量增长 ~540 行换三种组合方式与 DoD 全绿，接受。

### 与业界实现的差异

见对照笔记 [notes/m4-plugin-boundary-notes.md](../../notes/m4-plugin-boundary-notes.md)（dsh 两层组合 / pi 无 preset / Claude Code 产品化组合的对照与理由）。
