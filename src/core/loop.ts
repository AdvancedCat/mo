/**
 * 核心 agent loop——整个系统唯一的 while（ADR-0005：一次能装进脑子，300 行警示线）。
 *
 * 机制只有四个（M0 笔记结论）：消息派生、流式调用、工具执行回填、事件入日志；
 * 其余一切（权限、渲染、provider、工具）都是外挂在循环外的件，本文件只认接口：
 *   - ModelProvider / Tool / PermissionGate 接口（ADR-0006 对称抽象）
 *   - EventLog（append-only 事件日志，ADR-0003 唯一事实来源）
 * 不 import 任何实现细节。
 *
 * 终止条件（M0 清单）：无 tool_use 正常终止 / max-iterations / abort / provider 错误耗尽。
 */
import { BlockAssembler } from "./block-assembler.ts";
import type { ContextManager } from "./context-manager.ts";
import type { EventLog } from "./event-log.ts";
import type { AssistantMessageData, StopReason, ToolUseBlock, TurnEndReason } from "./types.ts";
import type { GenerateRequest, ModelProvider, ToolSchema } from "../provider/types.ts";
import type { Tool } from "../tools/types.ts";
import type { PermissionGate } from "../permissions/gate.ts";
import type { CredentialRedactor, StreamTextRedactor } from "../security/credentials.ts";

export interface LoopDeps {
  log: EventLog;
  /** 消息派生与压缩的唯一出口（M2：Context Manager 成层，loop 不再直接 derive） */
  contextManager: ContextManager;
  provider: ModelProvider;
  tools: Tool[];
  gate: PermissionGate;
  systemPrompt: string;
  /** 一次 runTurn 内模型调用的兜底上限（stopping condition，默认 40） */
  maxIterations?: number;
  maxTokens?: number;
  /** 已知凭证脱敏器（ADR-0010）：用于截断前脱敏、安全预览与流式广播尾部缓冲 */
  redactor?: CredentialRedactor;
}

/** 执行一个回合：从 user 消息已在日志里开始，到 turn 结束为止 */
export async function runTurn(deps: LoopDeps, signal: AbortSignal): Promise<TurnEndReason> {
  const { log, provider, tools, gate } = deps;
  const maxIterations = deps.maxIterations ?? 40;
  const toolSchemas: ToolSchema[] = tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  }));

  log.append("turn/start", {});

  for (let iteration = 1; ; iteration++) {
    if (signal.aborted) return endTurn(log, "aborted");
    if (iteration > maxIterations) return endTurn(log, "max-iterations");

    // ① 消息序列经 Context Manager 派生（超限时其内部完成 compaction 并重新派生）。
    //    在 provider try/catch 之外——摘要请求被 abort 或失败时也要走回合终止路径
    //    （评审 F4：否则 AbortError 直接炸穿 runTurn，无 turn/end、REPL 致命退出）
    let messages;
    try {
      messages = await deps.contextManager.messages(signal);
    } catch (err) {
      if (signal.aborted || (err instanceof Error && err.name === "AbortError")) {
        return endTurn(log, "aborted");
      }
      log.append("agent/error", { stage: "context", message: String(err instanceof Error ? err.message : err) });
      return endTurn(log, "error");
    }

    // ② 流式调用；chunk 只广播（渲染层实时显示），seq 记录派生关系
    const redactor = deps.redactor;
    const assembler = new BlockAssembler(redactor ? (text) => redactor.redactText(text) : undefined);
    const chunkSeqs: number[] = [];
    const streamBuffers = new Map<number, StreamTextRedactor>();
    const flushTextBlock = (index: number) => {
      const buf = streamBuffers.get(index);
      if (!buf) return;
      streamBuffers.delete(index);
      const rest = buf.flush();
      if (rest.length > 0) chunkSeqs.push(log.broadcast("assistant/chunk", { type: "text-delta", index, text: rest }).seq);
    };
    const flushAllTextBlocks = () => {
      for (const index of [...streamBuffers.keys()]) flushTextBlock(index);
    };
    try {
      const request: GenerateRequest = {
        system: deps.systemPrompt,
        messages,
        tools: toolSchemas,
        maxTokens: deps.maxTokens ?? 8192,
        signal,
      };
      for await (const chunk of provider.stream(request)) {
        signal.throwIfAborted(); // 不全信 provider 的 abort 语义，循环自己兜一道（dsh 同款防线）
        if (redactor?.hasSecrets() && chunk.type === "text-delta") {
          let buf = streamBuffers.get(chunk.index);
          if (!buf) {
            buf = redactor.createStreamRedactor();
            streamBuffers.set(chunk.index, buf);
          }
          const safeText = buf.push(chunk.text);
          if (safeText.length > 0) {
            chunkSeqs.push(log.broadcast("assistant/chunk", { ...chunk, text: safeText }).seq);
          }
        } else {
          if (chunk.type === "block-end") flushTextBlock(chunk.index);
          else if (chunk.type === "finish") flushAllTextBlocks();
          chunkSeqs.push(log.broadcast("assistant/chunk", chunk).seq);
        }
        assembler.push(chunk);
      }
      flushAllTextBlocks();
    } catch (err) {
      flushAllTextBlocks();
      if (signal.aborted || (err instanceof Error && err.name === "AbortError")) {
        return endTurn(log, "aborted");
      }
      // ③ provider 错误（provider 内部已重试耗尽）：入日志、终止本回合
      log.append("agent/error", { stage: "provider", message: String(err instanceof Error ? err.message : err) });
      return endTurn(log, "error");
    }

    // ④ 组装 assistant 消息入日志（message 级粒度，ADR-0003 落地修正 1）
    const stopReason: StopReason = assembler.stopReason;
    const content = assembler.blocks();
    log.append("assistant/message", {
      message: { role: "assistant", content },
      usage: assembler.usage,
      stopReason,
      sourceEventSeqs: chunkSeqs,
    } satisfies AssistantMessageData);

    const toolUses = content.filter((block): block is ToolUseBlock => block.type === "tool_use");
    if (toolUses.length === 0) return endTurn(log, "completed");

    // ⑤ 逐个执行工具（M1 串行），结果回填；回合取消后剩余调用不再执行——
    //    由 executeToolCall 落盘 cancelled result，维持「每个 tool_use 必有 tool_result」的协议不变量
    for (const use of toolUses) {
      await executeToolCall(deps, use, stopReason, signal);
    }
    // 下一跳；模型看到结果后决定继续调用还是给最终回答
  }
}

/** 回合取消时未执行调用的回喂文案：与 inputError/max_tokens 的 not executed 同风格，模型可按需重发 */
const CANCELLED_RESULT =
  "Tool call not executed: the turn was aborted before this call ran. Re-issue the call if it is still needed.";

/** 工具结果入流前的兜底截断（第二道防线；工具内部截断是第一道，如 bash 的 16k）——
 *  防单条超长结果把事件文件与上下文撑爆。保留头尾：banner/路径信息在头，错误与结论在尾 */
const MAX_RESULT_CHARS = 32_000;

function truncateResult(content: string): string {
  if (content.length <= MAX_RESULT_CHARS) return content;
  const half = MAX_RESULT_CHARS / 2;
  const total = content.length;
  return (
    `[result truncated: ${total} characters, showing the FIRST ${half} and the LAST ${half}. ` +
    `The full text is lost from the trace — narrow the command output (grep/head/tail) or read the relevant file directly.]\n` +
    `${content.slice(0, half)}\n…[${total - MAX_RESULT_CHARS} characters omitted]…\n${content.slice(total - half)}`
  );
}

async function executeToolCall(
  deps: LoopDeps,
  use: ToolUseBlock,
  stopReason: StopReason,
  signal: AbortSignal,
): Promise<void> {
  const { log, gate, tools, redactor } = deps;

  const writeResult = (content: string, isError: boolean, durationMs = 0, origin: "executed" | "cancelled" | "unknown" = "executed") => {
    // ADR-0010：在 32k 兜底截断之前先脱敏，避免切点残留半截凭证
    const safeContent = redactor ? redactor.redactText(content) : content;
    log.append("tool/result", {
      callId: use.id,
      toolName: use.name,
      content: truncateResult(safeContent),
      isError,
      durationMs,
      origin,
    });
  };

  // 回合已取消（取消发生在更早的工具调用或流式阶段）：不发起权限请求、不执行，
  // 落盘 cancelled result 维持配对——取消是回合级打断，须与「用户拒绝单个调用」区分开
  if (signal.aborted) {
    writeResult(CANCELLED_RESULT, true, 0, "cancelled");
    return;
  }

  // pi 规则：截断消息（max_tokens）里的 tool call 一律不执行，坏参数同理——回喂可自纠错的错误
  if (use.inputError) {
    writeResult(`Tool call not executed: invalid arguments. ${use.inputError}. Re-issue the call with valid JSON arguments.`, true, 0, "cancelled");
    return;
  }
  if (stopReason === "max_tokens") {
    writeResult(
      "Tool call not executed: the assistant message was truncated (stop_reason=max_tokens) before this call was complete. Re-issue the call.",
      true,
      0,
      "cancelled",
    );
    return;
  }

  // 权限门禁（ADR-0007）：请求与决策都入日志（审计即 traceability）。
  // M5：完整原文 input 传给 gate（规则引擎判定 bash 命令需要原文，绝不原地改写）；
  // ADR-0010：供人看与入日志的 inputPreview 先对副本脱敏再截断 200 字符。
  const safePreviewInput = redactor ? redactor.redactValue(use.input) : use.input;
  const inputPreview = JSON.stringify(safePreviewInput).slice(0, 200);
  log.append("permission/request", { callId: use.id, toolName: use.name, inputPreview });
  let decision: Awaited<ReturnType<PermissionGate["request"]>>;
  try {
    decision = await gate.request({ toolName: use.name, inputPreview, input: use.input }, signal);
  } catch (err) {
    decision = { kind: "deny", reason: `approval channel failed: ${String(err)}` }; // fail-closed
  }
  log.append("permission/decision", {
    callId: use.id,
    decision: decision.kind,
    auto: decision.kind === "allow" && decision.auto === true,
    ...(decision.source !== undefined ? { source: decision.source } : {}),
    ...(decision.matched !== undefined ? { matched: decision.matched } : {}),
    ...(decision.kind === "deny" ? { reason: decision.reason } : {}),
  });

  // 批准等待期间回合被取消（CliGate 打断提问会 deny、AutoGate 无视 signal 仍 allow）：统一不执行
  if (signal.aborted) {
    writeResult(CANCELLED_RESULT, true, 0, "cancelled");
    return;
  }

  if (decision.kind === "deny") {
    // deny 文案面向模型（ADR-0007 评审吸收）：模型看得懂才可能改道
    writeResult(`the user rejected tool "${use.name}" (${decision.reason})`, true, 0, "cancelled");
    return;
  }

  const tool = tools.find((t) => t.name === use.name);
  if (!tool) {
    writeResult(
      `Unknown tool "${use.name}". Available tools: ${tools.map((t) => t.name).join(", ")}.`,
      true,
      0,
      "cancelled",
    );
    return;
  }

  // 「未知结果」窗口的左边界（M2 恢复语义）：started 入流之后、result 入流之前被 kill，
  // 副作用是否发生不可判定——resume 时据此合成 unknown result 回喂
  log.append("tool/started", { callId: use.id, toolName: use.name, input: use.input });

  const started = Date.now();
  try {
    const output = await tool.invoke(use.input, { signal, callId: use.id });
    writeResult(output.content, output.isError === true, Date.now() - started);
  } catch (err) {
    // 工具内部异常兜底：也作为错误结果回喂，不让循环崩溃
    writeResult(`Tool "${use.name}" crashed: ${String(err)}`, true, Date.now() - started);
  }
}

function endTurn(log: EventLog, reason: TurnEndReason): TurnEndReason {
  log.append("turn/end", { reason });
  return reason;
}
