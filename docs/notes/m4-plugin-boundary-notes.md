# M4 对照笔记：mo 的插件边界 vs 业界实现（DoD 4）

日期：2026-08-25。对照对象素材来自 M0 调研（[harness-minimal-loop.md](harness-minimal-loop.md)）与 Claude Code 公开文档/系统提示词笔记。

## mo 的边界（M4 落地后）

一句话：**同一内核 + 纯数据 preset 声明形态，插件是装配期按显式路径加载的单模块**。

- 可替换件四个：Toolset（运行证明：minimal/standard/外部插件真实切出不同工具集）、ModelProvider / Renderer / LoopPolicy（结构证明：接口 + 装配组合点，无第二实现——无痛点不造）。
- preset 是 JSON 可表达的数据：工具只引用模型可见名；代码（工厂）只住在内置目录（catalog）与插件模块两处。
- 插件契约 `export default { name, tools }`，零依赖鸭子形状，装配期结构校验。
- 显式不做（spec 冻结）：运行时热插拔 / 自动发现 / 插件市场 / 通用依赖图内核。

## 与业界实现的对照

### dsh（DeepSeek，"everything is a plugin"）

dsh 的两层组合：profile（启动形态，web/headless 叠在 dsh-base 上，profile→bundles→patch 逐层覆盖）+ agent preset（会话形态，YAML 一份一个，`{minimal, standard, code, cordis}`）。其 `minimal` 自述 "a fixed-prompt, two-tool coding-agent composition"——**bash + str_replace_editor + 锁定 prompt**，与 mo 的 minimal 形态（同为这两工具 + v1 提示词）独立收敛到同一点。这不是巧合：两个工具是「能完成大部分真实任务的最小充分集」的业界经验值（SWE-agent ACI 实验的结论也在这个方向）。

差异：dsh 的 preset 引用插件树节点（注册机制运行时可用，全仓 ~50 包），mo 的 preset 只引用名字（注册机制只在装配期存在，全仓单包）。dsh 的复杂度是「把组合当产品能力」的必然成本——mo 的北极星是把复杂度放对地方，组合机制做到「能证明边界正确」即止。

### pi-mono（Mario Zechner）

**没有 preset 概念**。同一 AgentSession 内核上四种模式分叉（interactive/print/json-event/rpc），工具子集靠 `allowedToolNames` 过滤与 extensions 裁剪；provider 与 tools 都经 config 对象注入循环。

差异的本质：pi 的多形态差异在**入口/渲染**（TUI vs 流 vs RPC），工具集基本恒定，所以「配置」退化成构造参数；mo（和 dsh、Claude Code）的多形态差异在**能力面**（工具集 × 提示词 × loop 策略），所以需要 preset 这个词。启示：**要不要 preset 机制，取决于你是否有「能力面」维度的形态差异**——mo 因为 minimal/standard 的对照实验目标而需要。

### Claude Code

settings.json（多级：user/project/local）+ 插件市场（marketplace）+ skills 目录自动发现 + MCP 服务器注册。组合是**产品能力**：面向百万用户的长尾需求，动态发现与市场是必经之路。

mo 对应关系与不做清单：settings 层级 ≈ 我们的 CLI/env/.env（够用）；skills 自动发现 ≈ Not-in-scope 的自动发现；MCP ≈ provider/tool 对称抽象已覆盖同一思想（ADR-0006）；插件市场 ≈ 明确不做。**M4 的 Not-in-scope 每一条都对应 Claude Code 里一个真实存在的子系统**——它们是产品规模的答案，不回应本项目的核心问题（复杂度归属）。

## 差异与理由汇总

| 维度 | mo | 业界 | 理由 |
|---|---|---|---|
| 声明形态 | preset = 纯数据（JSON 可表达） | dsh YAML 引用插件树；pi 无；CC settings.json | 数据与代码分离让「形态」可落 trace 快照、可 diff、可校验 |
| 加载时机 | 装配期 import 显式路径 | dsh 运行时注册表；CC 自动发现+市场 | 热插拔的复杂度只有产品化才回本；装配期加载已满足 DoD 2 |
| 插件粒度 | 单文件单契约 | dsh 包生态；CC plugin=skills+commands+MCP 打包 | 目标是「边界在哪」，不是生态 |
| 恢复语义 | preset 快照入 session/start，resume 沿用/拒绝 | （未见业界把工具集清单作为会话绑定项校验） | M2 恢复清单纪律的自然延伸；dsh/CC 的会话续写不强调工具集一致性 |
| 提示词与形态绑定 | preset 声明 v1/v2 变体 | dsh minimal 锁 prompt（complete: true）；CC 按模式裁剪系统提示词 | 指引不存在的工具诱导无效调用——与 dsh 收敛 |

## 判断力素材（本里程碑的答案增量）

1. **抽象由痛点驱动是可执行的纪律**：M4 没有为 ModelProvider/Renderer 造第二实现，因为 M1–M3 没有那个痛点；Toolset 的配置化有真实痛点（M3 retro 明确留下「子 agent 工具集装配层写死」的债），所以它拿到了唯一的运行证明。
2. **「不改核心」是可验证的结构约束**：`git diff main -- src/core/loop.ts` 为 0 行、`src/tools/` 为空 diff——ADR-0005 的终审不靠自觉靠 git。dsh 反例（接缝层 713+289 行）提醒：M4 的接缝层增长也要报告（preset/ 四文件 ~450 行，见 retro）。
3. **恢复语义是配置化的隐藏成本**：引入「可组合形态」的那一刻，「会话与形态的绑定」就成了必须回答的问题（沿用/拒绝/快照）。业界轻描淡写这部分，mo 用事件溯源纪律把它显式化了——这是事件日志架构给的一致性红利。
