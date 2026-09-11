# M3 — 能力扩展

- 状态：✅ 已完成（2026-08-25 合流 main；未走独立评审轮，由项目所有者决定直接合并）
- 预估周期：2–3 周
- 前置依赖：M2 完成

## 目标

在稳定的事件流之上扩展工具与调度能力：结构化工具注册、只读搜索、子 agent、任务规划。**每一项能力都是挂在循环外的外挂（ADR-0005）。**

## In Scope

- [x] `ToolRegistry`：工具的注册 / 枚举 / schema 描述（三次法则的"第二次：抽接口"）——装配层组件，loop 零感知
- [x] 只读搜索工具：`grep` / `glob`（文件内容与文件名检索，结果截断复用 M2 策略——抽 `truncateMiddle` 共享，遍历抽 `walkFiles` 共享）
- [x] 子 agent：独立上下文执行探索类脏活，**只回传摘要结论**；调度作为事件入流（`subagent/started`/`end` 入主流，完整事件流在独立子 trace，可单独 `--replay`）
- [x] `todo` 工具：任务列表读写，对齐 Claude Code 的 TodoWrite 实践（全量替换、无独立存储——tool_use input 即状态）
- [x] 系统提示词 v2：随工具集扩展重写，对照 M1 版本沉淀差异笔记（`docs/decisions/2026-08-23-m3-system-prompt-v2.md`）
- [x] （M2 遗留顺手项）`session/start` 补 `baseUrl` + 压缩阈值默认值收敛 + mini-eval 补 T006 探索型任务

## Not in Scope

- ❌ 插件化 / 配置组合（M4）
- ❌ 并行子 agent 调度
- ❌ Web 搜索 / 浏览器工具（优先级低，将来可作为插件实践）

## DoD

1. ✅ 陌生仓库探索型任务（先读代码再动手 + 探索主要在子 agent）：三层验证——T006（陌生 fixture、先读后改、6/6 首跑通过）、m3-subagent-e2e（纯探索在子 agent、主 trace 仅 `{agent:1}`）、m3-dod1-full（三者合一并机器验收 `T006 verify ok`）
2. ✅ 上下文占用可控：token 曲线以 API 真实口径（`usage.inputTokens`）从 trace 提取，零语义重实现；探索型任务主上下文峰值 ~1k-3k tokens，子 agent 独立消耗 5k-8k 不占主上下文（量化记录见 `docs/eval/runs/2026-08-23-m3-capability-expansion.md`）
3. ✅ `git diff m2-observability..HEAD -- src/core/loop.ts` 输出为空——M3 全程 loop 零改动（最强形式，无豁免）；core/ 仅新增 session.ts、types.ts 事件登记与 context-manager 默认值导出
4. ✅ mini-eval 6/6 ≥ M2（T001-T005 保持 5/5，T006 新任务通过）；6 条 trace 全过 `--replay`

## 学习目标

- 工具设计的取舍：每加一个工具的边际收益与"选择错误率"成本
- 子 agent 的上下文隔离边界：摘要回传的信息损耗如何控制
- todo 这类"元工具"如何改变模型的长任务行为（对照 Claude Code 的实践）

## Retro（2026-08-23；2026-08-25 定稿——未走独立评审轮，由项目所有者决定直接合流）

### 结果

工具集从 2 个扩到 6 个（bash、str_replace_editor + glob、grep、todo_write、agent），全部经 ToolRegistry 装配挂在循环外；**loop.ts 整个里程碑零改动**——「能力外挂」从 ADR 原则变成了 git diff 可验证的事实。四项 DoD 全部真机验证通过，mini-eval 6/6。

### 学到了什么

- **「子 agent = 一个工具」的形态选择**：spec 里「调度作为事件入流」最初读起来像要改 loop，落成 `agent` 工具 + `subagent/*` 事件后，主 loop 走的还是同一条工具管线——复用即零成本（权限、started/result 配对、恢复语义全部白拿）。Claude Code 的 Task 工具同款形态，业界共识有其原因。
- **事件溯源的复利继续兑现**：子 agent 的恢复语义（started 无 result → unknown）零新代码；子 trace 天然可单独 replay；todo 状态天然由 trace 承载。「同一语义只有一个实现」在 M3 的三个落点：truncateMiddle（工具层截断）、walkFiles（目录遍历）、startSession（会话启动事件）。
- **验收器本身也要被验收**：T006 的 verify.sh 初版有洞（指数退避基准值天然不同 → 随机性检查恒真），靠「未实现/正确实现双向自检」抓住——这本身就是验证三律第 2 条（同口径同时刻）的现场案例。
- **模型对工具的自发采用有分寸感**：小任务上模型不派子 agent、不用 grep/glob（T006：editor+bash 直干），提示词 v2 的分界引导（「一两次调用够的别派」）被遵守；大探索任务上正确使用。工具设计的「边际收益」问题有了第一手对照数据。

### 与业界实现的差异

- 子 agent 无并行（Not in scope，M4+ 视痛点）；子 agent 工具集是装配层写死的（Claude Code 按任务类型选 preset，我们到 M4 配置化再谈）。
- Claude Code 的 TodoWrite 有 UI 面板渲染，我们只有 result 回显——对当前交互形态够用，面板属于渲染层自由升级点。
- grep 纯 JS 逐文件扫描（业界用 ripgrep）：性能差但行为完全可控可测；设计目标是「结构化参数 + 截断教收窄」的接口设计，不是搜索性能。
