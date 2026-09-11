# M8+ 方向梳理（草案）

- 日期：2026-09-11
- 状态：**草案**——方向讨论的落盘，尚未升级为里程碑 spec；某条方向被确认后，从本文提炼 spec 并在 roadmap 总表立项，本文降级为背景参考
- 背景：M7 合并后 roadmap 至此无后续规划。本文从北极星倒推：项目终点不是代码，是回答**「复杂度应该放在模型、prompt 还是 harness」**。M0–M7 已把 harness 层摸完（loop、事件溯源、恢复、插件、沙箱、评估、双前端），后续方向的选择标准是**它能为终局问题补什么证据**，而不是功能清单补齐

## 方向一：交互语义——steering / follow-up / 排队输入（M8 首选候选）

**动机**：M7 spec 显式推迟的唯一被点名方向（"回合进行中的排队输入……需要内核循环支持可中断/可排队语义；与 M7 core diff 为空硬验收冲突，留待后续里程碑按真实痛点设计"）。这是 ADR-0005「小核心循环」自 M1 以来第一次真正的进化压力——**新需求与"循环保持几百行"冲突时，复杂度长进 loop 还是挂在循环外**，本身就是终局问题的一个样本。狗粮视角同样成立：mo 跑长任务时用户只能干等。

**范围草案**：

- 内核：回合执行中接收新输入的语义（Pi 路线：Enter 注入工具间隙 = steering；Alt+Enter 排队 = follow-up，参考其 `app.message.followUp` / `app.message.dequeue`）
- 事件流：回合中插入的 user 消息如何入流；`derive`（上下文投影）与 `replay`（校验投影）如何处理"回合中插入"——派生规则的单一实现要守住（验证三律 3）
- TUI：排队消息的展示与取回（编辑器内排队 vs footer 列表）；行式前端的平价方案
- 参照素材：pi 源码已 clone（`/Users/flame/Documents/code/github/pi`，monorepo，TUI 与 coding-agent 同仓），先精读其 steering/follow-up 的内核-前端分工再设计

**Not-in-scope 草案**：多 agent 并行调度、回合抢占式打断（只做工具间隙注入）、Web/RPC 入口

**DoD 思路**：mini-eval 不退；`replay` 对含 steering 事件的 trace 可确定性回放；loop 行数仍在警示线内（或显式修订 ADR-0005 并写新 ADR）

## 方向二：多 provider——兑现 ADR-0006 的另一半

**动机**：一笔旧账：M1 retro 第 4 条"M4 多 provider 后可加模型维度"，而 M4 实际做成了插件化，`src/provider/` 至今只有 `anthropic.ts`。对称抽象（provider ↔ tool）只有一边被真实实现检验过，接缝是半个。`core/types.ts` 已预留 camelCase 中性协议与"wire 格式互转收敛在 provider 层"的规则，缺第二个实现来验证。

**范围草案**：

- 新增 OpenAI 兼容 provider（chat completions 流式 → 中性 chunk 协议的转换；GLM 的 OpenAI 端点是现成测试对象）
- `--model` / `--provider` 装配参数；eval runner 的环境块记录 provider+model
- 考察点：tool_use 流式增量协议的差异（OpenAI tool_calls 增量 vs Anthropic input_json_delta）、终止条件映射、错误重试策略差异——这些差异放 provider 层还是泄漏进 loop，是 ADR-0006 的实战考题

**Not-in-scope 草案**：模型路由/多模型编排、embedding 类接口

## 方向三：eval 从门禁升级为实验仪器

**动机**：M6 交付的是"改动 → 通过率"对比，但两处缺口让终局问题缺证据：

1. **考卷逼近天花板**：基线 23/24，区分度在流失（M1 retro 就提过"5/5 意味着考卷太简单"，同一问题的再次出现）
2. **单变量实验没跑起来**：M1 retro §五"系统提示词约束力的两处边界都是可 A/B 的单变量实验，素材已备"——至今未跑

**范围草案**：

- 难度梯度补题（长会话/多轮交互任务，需要方向一的排队语义才能考出差异）、考卷轮换或防背答案机制
- 实验矩阵：**模型 × preset × prompt 变体**（依赖方向二提供模型维度；compare-runs 的口径告警已就位）
- 跑 M1 retro 遗留的 system prompt 约束力 A/B，作为矩阵的第一组实验

**Not-in-scope 草案**：自动化超参搜索、CI 上跑 eval（API 成本不可控）

## 方向四：终局收口——「复杂度归属」判断成文

**动机**：本项目的终局交付物是一份有数据支撑的判断：九个 ADR、八次 retro、方向二/三的实验矩阵收敛成一篇综合论述（哪些复杂度被证明属于 harness、哪些被 prompt 吸收、哪些随模型能力演进自然消失）。roadmap 北极星第 3 层（判断力）至今没有显式的产出物。

**范围草案**：`docs/` 下成文（如 `docs/notes/complexity-placement.md`）；每条论断挂证据链（ADR 编号 / eval run / retro）；可与方向二/三合并为收口里程碑——矩阵实验跑完之日即判断成文之时。

## 明确不优先（防止 scope 膨胀）

| 方向 | 不做的理由 |
|---|---|
| TUI 打磨（主题/鼠标/会话管理器） | UI 是外挂件，接缝验证目标已在 M7 兑现；只由狗粮痛点拉动（如"是否切默认 UI"等真实使用数据再议） |
| Linux 沙箱（Landlock + seccomp） | 完整性项而非理解项，除非真的在 Linux 上狗粮 |
| 大而全的产品功能面（市场 / 协作 / 云服务） | 主线是核心 harness 的产品级纵深；生态与入口类缺口按本文排序分期立项，由真实使用数据拉动 |

## 依赖与节奏

```
方向一（内核交互语义）──────┐
                            ├──→ 方向四（收口成文）
方向二（多 provider）─→ 方向三（实验矩阵）┘
```

- M8 取向 A：方向一单独立（内核进化单独立项，风险隔离）
- M8 取向 B：方向一 + 方向二合并（P 阶段切分，二者的改动面不重叠：一个动 loop/前端，一个动 provider/eval）
- 方向三是贯穿性工作（补题随做随加），方向四在二+三出数据后立项
- 里程碑需求来源继续走狗粮拉动：mo 开发 mo 的日常摩擦记档，凑满三次法则即成 spec 素材
