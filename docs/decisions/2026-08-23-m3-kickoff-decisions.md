# M3 开工决策：ToolRegistry 落点、截断收敛、子 agent 形态

- 日期：2026-08-23
- 问题：M3 spec 五项 In Scope（ToolRegistry / grep+glob / 子 agent / todo / 系统提示词 v2）的实现形态定案；同时处理 M2 明确留给 M3 的遗留项。
- 总硬约束：**整个 M3 期间 `src/core/loop.ts` 零改动**。DoD 3 的 git diff 验证按最强形式执行——不需要任何解释性豁免（如「这是重构不是新工具」）。凡与 loop 零 diff 冲突的设计，一律改为装配层/工具层方案。

## 1. ToolRegistry 是装配层组件，不渗入 loop

- 形态：`src/tools/registry.ts`，提供 `register()`（重名即抛，装配期错误不得静默）、`tools()`（枚举）、`describe()`（→ `ToolSchema[]`）。cli.ts 的硬编码数组改为 registry 装配。
- `LoopDeps.tools: Tool[]` 保持不变——loop 内的 `tools.find()` / `tools.map()` 都是对数组的操作，registry 在装配层产出数组即可。这是三次法则的「第二次：抽接口」；动态加载与配置组合是 M4 的「第三次」。
- 学习注记：registry 的价值不在运行时（数组就够），在装配期——重名校验、单一枚举点、为 M4 的配置组合提供挂点。

## 2. 截断语义收敛（验证三律 3 的应用，但边界刻意收窄）

- 抽 `src/tools/truncate.ts` 共享函数 `truncateMiddle(text, maxChars, hint)`：头尾各半 + `…[N characters omitted]…` + 头部「教模型如何收窄」文案（hint 由调用方给具体建议）。
- bash（16k）与新的 grep / glob 复用它——工具内部截断从此单实现。
- **loop.ts 的 32k 兜底截断保持独立、不动**：它是作用于所有 `tool/result` 的第二道防线（M2 kickoff §7 确认的两道防线定位），与单个工具的输出截断语义不同；且合并需要改 loop import，违反硬约束。此处「同一语义只有一个实现」的判定单位是「同一道防线」，不是「同一个算法形状」。

## 3. grep / glob 纯 JS 实现

- 零依赖手写（与 env.ts / SSE 解析的零依赖取向一致）：可测、跨平台、行为完全在 harness 控制内。
- glob：支持 `**` / `*` / `?`，默认忽略 `node_modules` / `.git` / `traces`；结果按路径排序，条数上限（教模型收窄 pattern）。
- grep：逐文件逐行扫描，跳过二进制（含 NUL 字节判定）与超大文件；参数对齐 Claude Code 子集（pattern / path / glob 过滤 / 忽略大小写 / head_limit）。
- 输出超限走 `truncateMiddle`，hint 指向「更具体的 pattern / path / glob 或 head_limit」。

## 4. 子 agent = 一个工具（模型可见名 `agent`）

- 符合 ADR-0005「一切能力外挂为工具」：loop 收到 `tool_use(agent)` 后走完全相同的工具管线（权限、started、result），零新调度代码。
- invoke 内部：创建**独立 EventLog**（`traces/<主sessionId>-sub<N>.jsonl`，session/start 含子 agent 专属探索提示词与绑定环境）→ 独立 ContextManager → 复用同一 provider 与同一权限 gate 实例 → 子工具集 = grep / glob / str_replace_editor / bash → `runTurn` 跑到 completed → **最终 assistant 文本作为 tool/result 摘要回传主上下文**。
- 子工具集**不含 agent 自身**（禁止递归派生）；写操作仍过权限门禁——ADR-0007 是真正的安全边界，提示词不是。
- **调度入流**（spec 原文要求）：主流新增 `subagent/started`（任务 prompt、子 trace 路径、模型、工具集）与 `subagent/end`（turn 原因、迭代数、token 用量），登记进 `core/types.ts` 活文档；derive 对未知类型 default-跳过——模型只经 tool/result 看摘要，不重复投影。
- abort 传导：主回合 signal 直接传入子 runTurn。
- 恢复语义（恢复清单模式，M2 round5 观察三）：主流「tool/started 无 result」→ 现有 resume 合成 unknown result，**零新代码**；子 trace 是独立完整会话（cwd / model / systemPrompt 绑定在子 session/start），可单独 `--replay`；子 agent 不自动续跑（与 M2「不自动重试」同哲学）。
- 渲染：子 EventLog 不订阅渲染器（静默，避免与主流输出打架）；主渲染层对 `subagent/started` / `subagent/end` 各打一行提示。

## 5. todo_write：全量替换、无独立存储

- 对齐 Claude Code TodoWrite 实践：input = `todos[]`（content / status: pending|in_progress|completed / priority），一次调用整体替换。
- 无独立存储：`tool_use` 的 input 即状态（事件流是唯一事实来源，ADR-0003），resume 后从 trace 天然可重放；result 回显格式化列表供模型自检。

## 6. 系统提示词 v2 要点

- 新增工具指引：搜索优先用 grep / glob（结构化参数可收窄）而非 bash 管道；大范围探索派 agent 工具（主上下文只进摘要）；多步任务用 todo_write 维持计划。
- 与 M1 版本的差异沉淀为 `docs/decisions/` 笔记（学习目标：提示词随工具集演化的轨迹）。

## 7. M2 遗留项的处理（round6 / kickoff 明确留给 M3）

- `session/start` 补 `baseUrl` 字段：加法演进不 bump v；resume / fork 时显式 `--base-url` 与原值不同则明确拒绝（沿用 round5「model 沿用」模式）。旧流无此字段 = 未记录，不拒绝。
- 压缩默认阈值两处定义收敛：cli.ts 字面量改为引用 context-manager 的 `DEFAULT_*`。
- mini-eval 区分度不足：新增 T006 探索型任务（中等规模陌生 fixture 仓库，必须先读代码再动手），遵守「任务集只增不换」。
- deriveMessages O(n) 全量重算：**不在 M3 处理**——子 agent 场景反而缩小单流上下文；留待真正超 100k 的痛点出现（M6 前重估）。

- 影响：`src/tools/`（registry / truncate / glob / grep / todo / agent 六个新文件）、`src/cli.ts`（装配）、`src/prompt.ts`、`src/core/types.ts`（活文档 + subagent data 接口）、`src/render/cli.ts`（两行提示）；**`src/core/loop.ts` 不动**。
- 备选：子 agent 也可以做成 loop 内的调度策略（spec「调度」字面义）——不选：违反 ADR-0005 与 M3 DoD 3；「调度作为事件入流」由 subagent/* 事件满足，不需要 loop 感知。
