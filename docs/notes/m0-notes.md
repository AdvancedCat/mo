# M0 综合笔记：Building Effective Agents + mo 的 minimal loop 数据流

- 日期：2026-08-19
- 材料：Anthropic《Building Effective Agents》（2024-12-19 原始版经 Wayback 逐字核对 + 现行更新版对照）、姊妹篇《Writing tools for agents》（2025-06-24）
- 姊妹笔记：[harness-minimal-loop.md](harness-minimal-loop.md)、[harness-session-log.md](harness-session-log.md)、[claude-code-prompt-notes.md](claude-code-prompt-notes.md)

## 一、《Building Effective Agents》要点

### 1. workflow vs agent（架构性区分，不是名词之争）

> "Workflows are systems where LLMs and tools are orchestrated through predefined code paths. Agents, on the other hand, are systems where LLMs dynamically direct their own processes and tool usage, maintaining control over how they accomplish tasks."

mo 要造的是后者：控制流由模型在运行中决定。这也给出判断框架——**凡是被代码路径固定下来的就不是 agent**（如 pipeline、router）。

### 2. 五种 workflow 模式（对照用，mo 不实现）

| 模式 | 一句话 | 适用 |
|---|---|---|
| Prompt chaining | 串联 LLM 调用，中间加程序化 gate | 任务可干净分解为固定子任务 |
| Routing | 先分类再走专用分支 | 输入有明确类别 |
| Parallelization | sectioning（分片）/ voting（多视角投票） | 可并行提速或需多视角提置信 |
| Orchestrator-workers | 中央 LLM 动态分解并分派 | 无法预知子任务（如多文件修改范围） |
| Evaluator-optimizer | 生成—评审循环 | 有清晰评审标准且迭代可度量 |

### 3. 核心论点：从最简开始，直连 API

- "the most successful implementations weren't using complex frameworks or specialized libraries. Instead, they were building with simple, composable patterns."
- "we recommend finding the simplest solution possible, and only increasing complexity when needed."
- 论框架（点名 LangGraph 等）："they often create extra layers of abstraction that can obscure the underlying prompts and responses, making them harder to debug... We suggest that developers start by using LLM APIs directly: many patterns can be implemented in a few lines of code."
- Summary 三原则：维护简单（Maintain simplicity）、显式透明（planning steps 可见）、行动显式（explicit action）。

注意：原文没有"复杂度放 prompt 而非框架"的字面句——这是分散论点的合成：优化重心在 augmented LLM（prompt/检索/工具）这个积木上，而非编排层。**直接支持 ADR-0004 / ADR-0005。**

### 4. agent 本体与代价

> "Agents... are typically just LLMs using tools based on environmental feedback in a loop. It is therefore crucial to design toolsets and their documentation clearly and thoughtfully."

- 环境反馈即 ground truth：每步从工具结果/代码执行评估进展；
- 终止：任务完成，或 stopping conditions（如最大迭代数）——mo M1 要有 max-iterations 兜底；
- 代价被明说：higher costs、compounding errors，建议 sandbox 测试 + guardrails（M5 的理论依据）。

### 5. 工具设计（ACI）

- "think about how much effort goes into human-computer interfaces (HCI), and plan to invest just as much effort in creating good agent-computer interfaces (ACI)."
- 格式三原则：给模型留思考空间；格式贴近互联网自然文本；**无格式开销**（反例：diff 要数行数、JSON 包代码要转义——str_replace 胜过 diff 的理论依据）；
- "Put yourself in the model's shoes"；描述要含 example usage / edge cases / 与兄弟工具的边界；
- Poka-yoke（防呆）：SWE-bench 经验 "we actually spent more time optimizing our tools than the overall prompt"（相对路径易错 → 强制绝对路径后 flawless）；
- 测试迭代：看模型犯什么错，改工具描述/参数。

### 6. 姊妹篇《Writing tools for agents》补充（数字出处都在这篇）

- 工具数量："performance actually degrading when using more than 20 tools"；合并或加公共前缀（asana_search / asana_create_task）；
- 错误消息："in agentic systems, error messages are a prompt... clearly communicate specific and actionable improvements, rather than opaque error codes or tracebacks"；区分 "no results found" 与 "invalid parameters"；
- 返回结构：剔除低层技术标识（uuid、mime_type），只留 agent 需要的；
- 截断："pagination, range selection, filtering, and/or truncation with sensible default... For Claude Code, we restrict tool responses to 25,000 tokens by default."
- 兜底："Agents will use tools in unexpected ways, so write tools to minimize the chances of misuse."

### 7. 对 mo 两条决策的验证结论

- **ADR-0004（不用编排框架）**：强支持（见 §3）。警惕点：文章不反框架到"拒绝一切库"——条件是"理解底层代码"；MCP 作为工具集成标准被正面推荐。
- **ADR-0005（核心循环小）**：直接支持（"implementation is often straightforward"）。警惕点：①"简单"指实现，运行时代价（成本、错误复利、guardrails）省不掉；②复杂度只是**移到工具侧**（ACI 是持续投入）；③单靠本篇不够支撑长会话设计，上下文管理数字在姊妹篇。

## 二、mo 的 minimal loop 数据流图（M1 实现参照）

### 总图

```
用户输入 (stdin)
   │
   ▼
┌──────────────── Agent Loop（内核，唯一 while）────────────────┐
│                                                               │
│ ① derive：事件日志 ──投影──▶ messages（纯派生物，不独立存储）   │
│                                                               │
│ ② provider.stream(request)                                   │
│    request = { system, messages,                             │
│                tools: [{ name, description, parameters }] }  │
│    流式事件：block_start → *delta → block_stop →             │
│              finish(reason)                                   │
│    delta 两类：text_delta（正文增量）                          │
│               tool_call_delta（工具参数 JSON 增量）            │
│    每个事件 append 进事件日志                                  │
│                                                               │
│ ③ 流结束 → 组装 assistant message：                          │
│      { role: "assistant", content: [                         │
│          { type: "text", text },                             │
│          { type: "tool_use", id, name, input } ] }           │
│    入日志                                                      │
│                                                               │
│ ④ content 里没有 tool_use 块？                                │
│      是 → turn 结束（assistant 纯文本即最终回答）──▶ 终止      │
│      （或触发 max-iterations 兜底，stopping condition）       │
│                                                               │
│ ⑤ 对每个 tool_use 块（M1 串行执行，逐个）：                    │
│    a. 权限门禁：发权限请求事件 → 渲染层问 y/n                  │
│       → allow / deny（决策入日志；无通道时降级 deny）          │
│    b. deny → 直接生成 is_error 的 tool_result                 │
│       （文案面向模型："the user rejected tool X"）             │
│    c. allow → tool.invoke(input)                              │
│       → 输出（超长截断 + 告知全量获取方式）                    │
│    d. 回填：{ role: "user", content: [                        │
│          { type: "tool_result", tool_use_id,                  │
│            content, is_error? } ] }                           │
│       入日志                                                   │
│                                                               │
│ ⑥ 回到 ①                                                      │
└───────────────────────────────────────────────────────────────┘
   │ 每一步产生 KernelEvent                 KernelEvent 流
   ▼                                   ─────────────▶ 渲染层（stdout）
 事件日志（append-only JSONL，唯一事实来源）
```

### 消息结构（tool calling 协议，Anthropic 风格）

发给模型的请求三件套：`system`（字符串）、`messages`（交替的 user/assistant）、`tools`。会话中消息序列的形状：

```ts
// 用户回合
{ role: "user", content: "修复 login.ts 里的空指针" }

// 模型第一次响应：正文 + 工具调用（一条消息多个块）
{ role: "assistant", content: [
  { type: "text", text: "我先看看相关文件" },
  { type: "tool_use", id: "toolu_01A", name: "bash",
    input: { command: "grep -n 'user?.name' src/login.ts" } },
]}

// 工具结果：挂在 user 角色，tool_use_id 必须与 call 一一配对
{ role: "user", content: [
  { type: "tool_result", tool_use_id: "toolu_01A",
    content: "12:  const n = user?.name", is_error: false },
]}

// 模型继续：可以再调用工具，或给出纯文本 → 循环终止
{ role: "assistant", content: [ { type: "text", text: "已修复……" } ] }
```

协议要点（工程细节）：

- `tool_result` 必须与 `tool_use` 的 id 成对出现，**漏配对是协议级错误**（API 直接 4xx）；
- 流式传输中工具参数是 **JSON 字符串增量**（input_json_delta），收流时做字符串拼接、流结束后 parse——parse 失败/消息被截断（stop_reason=length）时，截断消息里的 tool call **不可执行**，应生成报错的 tool_result 回喂（pi 的做法）；
- OpenAI 风格差异：tool result 是独立 `role: "tool"` 的消息 + `tool_call_id` 字段，assistant 侧工具调用在 `tool_calls` 数组——provider 适配层消化差异（ADR-0006），内核用中性形状。

### 流式事件序列（一次模型调用的完整时间线）

```
message_start
├─ content_block_start (index=0, type=text)          ← 正文块开始
│   └─ *content_block_delta (text_delta)             ← 正文增量
├─ content_block_stop  (index=0)
├─ content_block_start (index=1, type=tool_use)      ← 工具调用块开始（含 id/name）
│   └─ *content_block_delta (input_json_delta)       ← 参数 JSON 增量
├─ content_block_stop  (index=1)
├─ message_delta (stop_reason: end_turn | tool_use | max_tokens)
└─ message_stop
```

`stop_reason` 驱动循环：`tool_use` → 走 ⑤；`end_turn` → 终止；`max_tokens` → 处理截断。

### 终止条件清单（M1 全部要有）

1. assistant 消息无 tool_use 块（正常终止）；
2. max-iterations 兜底（stopping condition，防失控循环）；
3. 用户中断（Ctrl-C / abort signal）；
4. provider 错误且重试耗尽（错误本身作为事件入日志）。

## 三、M0 学习目标的回答

### Q1：tool calling 协议的消息结构

见上节：**三种角色、四类内容块**（text / tool_use / tool_result /（thinking））；id 配对是硬约束；参数以 JSON 字符串增量流式传输；截断的 tool call 不可执行。业界实现（dsh/pi）在这之上做中性化抽象，配对与保序语义不变。

### Q2：为什么恰好是持久 bash + str_replace_editor 这两个工具

1. **覆盖律**：bash 覆盖一切环境交互（构建、测试、git、搜索兜底），str_replace_editor 覆盖精确编辑——两者并集近似全部编码动作；dsh 的 minimal preset 正是这两工具（"a fixed-prompt, two-tool coding-agent composition"），是业界验证过的共识配置；
2. **持久 shell 的收益**：cwd、环境变量、激活的 venv 跨调用保持，模型不必每条命令重建环境上下文——把「会话状态」沉到工具层，省 token 也省出错面；
3. **str_replace 优于 diff/行号编辑**（ACI 格式三原则）：无行号计数开销、无 JSON 转义开销、贴近自然文本；「old_str 必须唯一」的约束天然产生两类可自纠错的错误（零匹配→检查空白/换行；多匹配→补上下文）；
4. **反向佐证**：Claude Code 2.0 删掉 MultiEdit（收敛到单一 Edit）、删掉 LS——工具在变少不在变多；姊妹篇给出量化边界（>20 个工具性能退化）。

### Q3：业界如何用最小机制表达「一个完整 agent」

- 语义上：《Building Effective Agents》——"just LLMs using tools based on environmental feedback in a loop"；
- 工程上：pi 用 796 行单文件（循环 + 两套工具执行 + 事件发射）表达完整 agent；dsh minimal preset 用「锁死的 prompt + 两工具 + 无 compaction」配置出同一内核的最简形态；
- 结论：**机制只有四个——消息派生、流式调用、工具执行回填、事件入日志**，其余（权限、压缩、子 agent、preset）全是外挂在循环外的策略层。这正是 ADR-0005 的实证基础。
