# 业界 harness 精读：minimal loop

- 调研对象：deepseek-harness（下称 dsh）、badlogic/pi-mono（下称 pi）
- 精读版本：dsh commit `99f6f02f`（2026-08-17，developer preview）；pi commit `1e1a6e27`（2026-08-19）
- 精读日期：2026-08-19，全部基于当日 HEAD 源码，非训练记忆
- 出处链接规则：`https://github.com/deepseek-ai/deepseek-harness/blob/HEAD/<路径>`、`https://github.com/badlogic/pi-mono/blob/HEAD/<路径>`，下文只写仓库内路径
- 姊妹篇：session log 详见 [harness-session-log.md](harness-session-log.md)；mo 自己的 minimal loop 数据流图见 [m0-notes.md](m0-notes.md)

## 为什么选这两个

dsh 是 DeepSeek 官方开源的 agent harness（TypeScript + pnpm monorepo，~50 packages，口号 "everything is a plugin"），其 `minimal` preset 恰好是「固定 prompt + bash + str_replace_editor」的两工具组合——代表**工业级插件化**路线。pi 是 Mario Zechner 的极简 monorepo，核心循环单文件 796 行即全部 agent 语义——代表**个人可维护**路线。一重一轻，正好框出 mo 在 M1–M4 要走的区间。

趣闻：dsh 仓库里有 `packages/llm/llm-pi-ai/`，把 pi 的 pi-ai 作为自己的模型 provider 适配器——两个被调研对象直接互连，也侧面印证「provider 是可插拔的一层」。

## 一、dsh 的 minimal loop

### 代码位置与规模

| 部分 | 位置 | 行数 |
|---|---|---|
| 循环本体（类 `ReactLoopAgent`） | `packages/core/agent-loop/src/agent.ts` | 496 |
| 工厂/生命周期 | 同包 `index.ts` | 713 |
| 工具调度 | 同包 `tool-calls.ts` | 289 |

### 循环本体（`agent.ts` `step()`，节选）

```ts
while (true) {
  const { request, preparedCall } = await this.buildRequest(
    turn, step, assembly.tools, system, this.session.deriveMessages(), signal,
  )
  const assembler = new BlockAssembler()
  const chunkSeqs: number[] = []
  const stream = preparedCall?.stream(request) ?? this.loopCtx.llm.stream(request)
  for await (const chunk of stream) {
    signal.throwIfAborted()
    chunkSeqs.push(this.session.append('assistant/chunk', { turn, step, chunk }).seq)
    assembler.push(chunk)
  }
  // ...finish.kind === 'error'|'aborted' 走 agent/request-error waterfall，可 retry
  const message = createAssistantMessage({ content: assembler.blocks(), source: {...} })
  this.session.append('assistant/message', { turn, step, message, usage },
    { surfaceOp: 'append', sourceEventSeqs: chunkSeqs })
  if (finish.kind === 'max-tokens') return { kind: 'max-tokens' }
  const toolCalls = message.content.filter(block => block.type === 'tool-call')
  if (toolCalls.length === 0) return { kind: 'completed' }
  const { concluded } = await executeToolCalls(this.loopCtx, turn, step, toolCalls, signal, ...)
  return concluded ? { kind: 'completed' } : null
}
```

外层 `turn()`（L246-330）：`turn/start` → 收件箱逐条 append `user/message` → `step/start` → `step()` → `step/end` → 无更多欠账则 `agent/turn-stopping` → `turn/end{reason}`。

### 每一跳的数据形状

1. **模型请求**（`packages/llm/llm/src/types.ts`）：`GenerateOptions = { provider, model, messages: Message[], system?, tools: ToolSchema[], reasoningEffort?, temperature?, maxTokens?, stop?, signal }`；`ToolSchema = { name, description, parameters }`。请求里的 `messages` 由 `session.deriveMessages()` 从事件日志投影而来——**不是独立存储**。
2. **流式事件**（`StreamChunk` union）：

   ```ts
   | { type: 'block-start'; index: number; blockType: ContentBlockType }
   | { type: 'text-delta'; index: number; text: string }
   | { type: 'reasoning-delta'; index: number; text: string }
   | { type: 'tool-call-delta'; index: number; id: CallId; name?: string; argumentsDelta: string }
   | { type: 'block-end'; index: number; block: ContentBlock }
   | { type: 'usage'; usage: TokenUsage }
   | { type: 'finish'; reason: FinishReason; replayState?: ReplayEnvelope }
   ```

   中性协议（不绑任何 provider），原始 chunk 逐个落日志（token 级 replay）。
3. **工具调用**：assistant message content 里 `type: 'tool-call'` block；日志事件 `tool/call: { turn, step, callId, name, arguments }`——`arguments` 保持模型原始 JSON 字符串不解析。
4. **结果回填**（`packages/llm/llm/src/message.ts`）：`createToolResultMessage` 生成 **role: 'user'** 的消息，content 为单个 `{ type: 'tool-result', toolCallId, content: ContentBlock[], isError }` block（Anthropic 风格：tool_result 挂 user 角色），经 `tool/result` 事件入日志后由 `deriveMessages()` 进入下一次请求。

工具调度（`tool-calls.ts`）：按 registry 里每个工具的 `executionMode` 分组——exclusive 工具是 barrier，parallel 用 `maxParallelToolCalls` 有界滚动池；结果**按模型给出的顺序提交**（`committed` 只跨连续已完成槽位推进），保证日志顺序 = 模型请求顺序。

## 二、pi 的 minimal loop

### 代码位置与规模

核心循环就是单文件 `packages/agent/src/agent-loop.ts`（**796 行**，含注释与串行/并行两套工具执行），`types.ts`（443 行）定义全部类型。没有第二个核心文件。

### 主循环 `runLoop()`（L155-275，节选）

```ts
while (hasMoreToolCalls || pendingMessages.length > 0) {
  // 注入 steering 消息 → streamAssistantResponse()
  const message = await streamAssistantResponse(currentContext, config, signal, emit, streamFunction);
  if (message.stopReason === "error" || message.stopReason === "aborted") { ... return; }
  const toolCalls = message.content.filter((c) => c.type === "toolCall");
  if (toolCalls.length > 0) {
    const executedToolBatch =
      message.stopReason === "length"
        ? await failToolCallsFromTruncatedMessage(toolCalls, emit) // 截断消息里的 tool call 一律不执行
        : await executeToolCalls(currentContext, message, config, signal, emit);
    hasMoreToolCalls = !executedToolBatch.terminate;
    for (const result of toolResults) { currentContext.messages.push(result); }
  }
  await emit({ type: "turn_end", message, toolResults });
  const nextTurnSnapshot = await config.prepareNextTurn?.(nextTurnContext); // 可换 context/model/thinkingLevel
  if (await config.shouldStopAfterTurn?.({...})) { return; }
  pendingMessages = (await config.getSteeringMessages?.()) || [];
}
```

### 每一跳的数据形状

1. **模型请求**：`AgentContext { systemPrompt, messages: AgentMessage[], tools? }` → `convertToLlm()` 转为 LLM 层消息 → pi-ai 的 StreamFn（`streamSimple`）发出。`transformContext` 钩子在转换前做剪枝/注入。
2. **流式事件**（`packages/ai/src/types.ts`）：`AssistantMessageEvent = start | text_start/delta/end | thinking_start/delta/end | toolcall_start/delta/end | done{reason: stop|length|toolUse|deferred} | error`，**每个事件都携带 `partial: AssistantMessage`**（累积中的部分消息）——事件即累积视图。StreamFn 契约**不允许 throw**：失败编码成 stopReason 为 error/aborted 的最终消息。
3. **工具调用**：assistant message content 中 `type: "toolCall"` block（id/name/arguments）。
4. **结果回填**（agent-loop.ts L777-791）：独立角色消息 `{ role: "toolResult", toolCallId, toolName, content, details, usage, isError, timestamp }`，pi-ai 层再按 provider 适配（Anthropic tool_result / OpenAI tool role）。

循环对外事件（`AgentEvent`）：`agent_start/end`、`turn_start/end`、`message_start/update/end`、`tool_execution_start/update/end`。提前终止规则：批内**全部**工具结果 `terminate===true` 才停。

## 三、两个关键工具的 schema 与错误文案

### bash：持久 shell（dsh） vs 每次 spawn（pi）

dsh `packages/shell/tool-bash-persistent/src/index.ts`（440 行），schema 与 description：

```ts
name: 'bash',
description: 'Run commands in a persistent bash shell. State, including the current
  directory and exported environment variables, persists across calls for this agent.'
parameters: {
  command: { type: 'string', required: true,
    description: 'The bash command to run. Relative path is preferred in the command.' },
}
```

实现是 owner(Agent)-scoped PTY：命令包一层 marker（`__DSH_PERSISTENT_BASH_START_<uuid>__` … `..._END_<uuid>:$?`），25ms 轮询 scrollback 找 end marker 提取输出与退出码；非零退出码在输出尾部加 `[exit code: N]`。超时文案：`Your command timed out after N seconds or experienced an OOM error. Below is partial output:`，随后重置 shell 并说明已重置。默认超时 300s，输出截断 16000 字符，截断标记 `<response clipped><NOTE>To save on context only part of this file has been shown...grep -n...</NOTE>`（**截断时主动教模型怎么缩小范围重读**）。

pi `packages/coding-agent/src/core/tools/bash.ts`（510 行）则是**每次 spawn**、非持久，注入 `PI_SESSION_ID/PI_SESSION_FILE/PI_MODEL` 环境变量；description 明说截断策略：`Output is truncated to last N lines or NKB... If truncated, full output is saved to a temp file`，截断时输出附 `[Showing lines X-Y of Z. Full output: <tmpfile>]`；非零退出码 throw `Command exited with code N`。

### str_replace 编辑器：错误消息就是接口文档

dsh `packages/fs/tool-str-replace-editor/src/index.ts`（524 行），单对象多命令 schema（`command: enum [view, create, str_replace, insert]`）。description 明写约束：`If old_str parameter is not unique in the file, the replacement will not be performed. Make sure to include enough context in old_str to make it unique.`。两条核心错误文案：

```
No replacement was performed, old_str `<oldValue>` did not appear verbatim in <path>.
No replacement was performed. Multiple occurrences of old_str `<oldValue>` in lines [12, 87]. Please ensure it is unique
```

pi `packages/coding-agent/src/core/tools/edit.ts`（461 行）+ `edit-diff.ts`，schema 是**一次多编辑**（`edits: [{oldText, newText}]`，强调 "Each edit is matched against the original file, not incrementally"）。错误文案语义与 dsh 完全一致：

```
Could not find the exact text in <path>. The old text must match exactly including all whitespace and newlines.
Found <n> occurrences of the text in <path>. The text must be unique. Please provide more context to make it unique.
```

另有工程细节：匹配前做 BOM/行尾规范化 + 模糊匹配回退；`prepareArguments` 容错模型把 edits 发成 JSON 字符串或单对象的情况（注释点名多个模型会犯这错）。

## 四、多运行形态：同一内核如何组合

- **dsh 两层组合**：① profile（启动形态：`web` / `headless` 叠在共同底座 `dsh-base` 上，profile→bundles→patch 逐层覆盖，`--dump-config` 可查看实际插件树）；② agent preset（会话形态：`apps/cli/config/agent-presets/{minimal, standard, code, cordis}/agent.cordis.yml`，一个 preset 一个 YAML，进程内挂载一次）。`minimal` 自述 "a fixed-prompt, two-tool coding-agent composition"——prompt 锁死（`complete: true`）、关掉 runtime context、只注册 `bash` + `str_replace_editor`、无 compaction。
- **pi 入口分叉**：同一 `AgentSession` 内核之上四种模式（`interactive` TUI / `print-mode` 一次性 / `json-event` JSONL 流 / `rpc` JSON-RPC over stdio），分叉在 `src/main.ts` 按 `--mode` 与 stdin 是否 TTY 判定。没有 preset 概念，工具子集靠 `allowedToolNames` 与扩展裁剪。

## 五、权限/确认层在哪

- **dsh**：工具执行管线内的 pre-execute waterfall → `PreToolDecision = {kind:'allow'} | {kind:'deny',reason} | {kind:'ask',reason}`；`ask` 经 `ctx.get('approval')` 接缝发给可插拔审批服务，**无审批服务时降级为 deny**（fail-closed）；rejected 的 deny 文案 `the user rejected tool "X"`（回喂模型）。文件面防护在 fs seam（write-intent waterfall）。
- **pi**：内核只给 `beforeToolCall`（返回 `{block, reason}` 即拦截，循环生成 `Tool execution was blocked` 的错误工具结果）与 `afterToolCall` 钩子；人类审批**不是内置功能**，官方示例 `examples/extensions/permission-gate.ts`（危险命令模式匹配 → UI 弹确认，无 UI 默认 block）演示接法。另目录级信任（project-trust）。

## 六、关键取舍记录（共性 / 差异）

**共性（可视为业界共识）**

1. tool-result 统一为「callId + content blocks + isError」形状回填；工具参数保留模型原始 JSON 字符串语义。
2. 循环产生的一切落 append-only JSONL 事件日志，**模型可见历史由日志投影派生**，compaction 都是「日志仍在、投影截断」。
3. str_replace 编辑器的两类错误消息语义一致：零匹配（强调 exact/whitespace）与多匹配（要求补上下文使唯一）——错误消息就是给模型的接口文档。
4. 长输出截断时都告知模型全量获取方式（grep -n 定位 / 临时文件）。
5. 权限落点都在「工具执行前的钩子/门禁」，内核不硬编码审批 UI。

**差异（设计取舍的两端）**

| 维度 | dsh | pi |
|---|---|---|
| 循环规模 | 本体 496 行，但全仓 ~50 包、接缝层庞大（713+289 行同包） | 796 行单文件即全部，依赖注入仅 config 钩子 |
| 流式事件 | 中性 chunk 协议（block-start/delta/finish），原始 chunk 也落日志（token 级 replay） | partial 消息累积式事件，日志只落 message 级 |
| 截断的 tool call | max-tokens 即终止 step | 不执行截断消息里的 tool call，直接生成失败 tool result 回喂 |
| 多形态 | profile + agent preset 双层配置组合 | CLI 入口分叉 4 模式共享内核 |
| 审批 | 内置三态决策 + 可插拔审批服务，fail-closed | 钩子 + 官方示例扩展，无 UI 默认 block |
| bash | 持久 PTY（marker 协议、exit code 后缀） | 每次 spawn，注入 PI_* 环境变量 |

## 七、对 mo 的启示

1. **M1 形态参照选 pi，配置参照选 dsh minimal preset**：循环语义单文件装下是验证过的；两工具 + 固定 prompt 是 dsh 官方认可的 minimal 配置，与 M1 spec 一致。
2. **300 行警示线被双向验证**：796 行单文件可装进脑子（含注释与两套执行策略），说明「几百行写完一个 agent」真实成立；dsh 则示范了接缝层如何膨胀——ADR-0005 的度量口径（只算 loop 编排文件）必须坚持，同时 retro 要报告接缝层增长。
3. **流式事件选中性 chunk 协议**（dsh 式），provider 适配收敛在 provider 层内；M1 日志粒度从 message 级起步。
4. **工具执行顺序保序**：并行可以，但日志与回填顺序 = 模型请求顺序（dsh 的 committed 槽位推进）。M1 不做并行工具，此问题推迟。
5. **截断与超时都要「教模型下一步怎么办」**，不是静默丢弃。
