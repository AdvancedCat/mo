/**
 * 事件流 → 界面 ViewModel（ADR-0009 决策 3）。
 *
 * 这是与 derive（模型上下文投影）、replay（确定性校验）同构的第三个派生视图：
 * 输入永远是 EventEnvelope[]，输出是可测试的纯数据；本文件不知道终端、React、
 * pi-tui 或 readline 的存在。瞬态 assistant/chunk 也参与派生，用于保住现有行式
 * 界面的流式输出；重放历史时没有 chunk，则由 assistant/message 提供完整消息。
 */
import type {
  AgentErrorData,
  AssistantMessageData,
  CompactionEndData,
  CompactionStartData,
  ContentBlock,
  ContextInjectData,
  EventEnvelope,
  Message,
  PermissionDecisionData,
  PermissionRequestData,
  SessionStartData,
  StreamChunk,
  SubagentEndData,
  SubagentStartedData,
  TokenUsage,
  ToolResultData,
  ToolStartedData,
  TurnEndData,
  UserMessageData,
} from "../core/types.ts";

export type PermissionStatus = "pending" | "allowed" | "denied";
export type ToolCallStatus = "pending" | "running" | "succeeded" | "failed" | "cancelled" | "unknown";

export interface SessionView {
  sessionId: string;
  provider: string;
  model: string;
  cwd: string;
  mode: SessionStartData["mode"];
}

export interface MessageView {
  seq: number;
  role: Message["role"];
  content: string | ContentBlock[];
  /** assistant/message 的来源 chunk 是否出现在同一事件数组中；为 true 表示流式路径已可展示 */
  streamed: boolean;
}

export interface PermissionView {
  callId: string;
  toolName: string;
  inputPreview: string;
  status: PermissionStatus;
  decision?: PermissionDecisionData["decision"];
  auto?: boolean;
  source?: PermissionDecisionData["source"];
  matched?: string;
  reason?: string;
}

export interface ToolCallView {
  callId: string;
  toolName: string;
  status: ToolCallStatus;
  input?: Record<string, unknown>;
  result?: string;
  isError?: boolean;
  durationMs?: number;
  origin?: ToolResultData["origin"];
  permissionStatus?: PermissionStatus;
}

export interface CompactionView {
  phase: "running" | "completed";
  trigger: CompactionStartData["trigger"];
  inputTokens: number;
  threshold: number;
  estimatedTokens: number;
  /** 上下文水位（0–1），供状态栏展示；completed 后保留最后一次触发值 */
  waterline: number;
  cutSeq?: number;
  droppedMessages?: number;
  keptMessages?: number;
}

export interface TokenUsageView {
  main: TokenUsage;
  subagent: TokenUsage;
  total: TokenUsage;
}

export type ViewModelEntry =
  | { kind: "assistant-chunk"; seq: number; chunk: StreamChunk }
  | { kind: "user-message"; seq: number; message: MessageView }
  | { kind: "assistant-message"; seq: number; message: MessageView }
  | { kind: "permission-request"; seq: number; view: PermissionView }
  | { kind: "permission-decision"; seq: number; view: PermissionView }
  | { kind: "tool-started"; seq: number; view: ToolCallView }
  | { kind: "tool-result"; seq: number; view: ToolCallView }
  | { kind: "compaction-start"; seq: number; view: CompactionView }
  | { kind: "compaction-end"; seq: number; view: CompactionView }
  | { kind: "subagent-started"; seq: number; data: SubagentStartedData }
  | { kind: "subagent-end"; seq: number; data: SubagentEndData }
  | { kind: "turn-end"; seq: number; data: TurnEndData }
  | { kind: "agent-error"; seq: number; data: AgentErrorData };

export interface ViewModel {
  session?: SessionView;
  messages: MessageView[];
  toolCalls: ToolCallView[];
  permissions: PermissionView[];
  tokenUsage: TokenUsageView;
  compaction?: CompactionView;
  entries: ViewModelEntry[];
}

function emptyUsage(): TokenUsage {
  return { inputTokens: 0, outputTokens: 0 };
}

function addUsage(target: TokenUsage, usage: Partial<TokenUsage>): void {
  target.inputTokens += usage.inputTokens ?? 0;
  target.outputTokens += usage.outputTokens ?? 0;
}

function usageSnapshot(value: TokenUsage): TokenUsage {
  return { inputTokens: value.inputTokens, outputTokens: value.outputTokens };
}

/** 纯函数构建器：同一事件数组必须得到逐字节同构的 ViewModel。 */
export function buildViewModel(events: readonly EventEnvelope[]): ViewModel {
  const entries: ViewModelEntry[] = [];
  const messages: MessageView[] = [];
  const permissions = new Map<string, PermissionView>();
  const toolCalls = new Map<string, ToolCallView>();
  const mainUsage = emptyUsage();
  const subagentUsage = emptyUsage();
  const streamedChunkSeqs = new Set(events.filter((e) => e.type === "assistant/chunk").map((e) => e.seq));

  let session: SessionView | undefined;
  let compaction: CompactionView | undefined;

  const permission = (callId: string, toolName = "unknown"): PermissionView => {
    const existing = permissions.get(callId);
    if (existing) return existing;
    const created: PermissionView = { callId, toolName, inputPreview: "", status: "pending" };
    permissions.set(callId, created);
    return created;
  };

  const toolCall = (callId: string, toolName = "unknown"): ToolCallView => {
    const existing = toolCalls.get(callId);
    if (existing) {
      if (existing.toolName === "unknown" && toolName !== "unknown") existing.toolName = toolName;
      return existing;
    }
    const created: ToolCallView = { callId, toolName, status: "pending" };
    toolCalls.set(callId, created);
    return created;
  };

  for (const event of events) {
    switch (event.type) {
      case "session/start": {
        const d = event.data as SessionStartData;
        session = {
          sessionId: d.sessionId,
          provider: d.provider,
          model: d.model,
          cwd: d.cwd,
          mode: d.mode,
        };
        break;
      }
      case "assistant/chunk": {
        entries.push({ kind: "assistant-chunk", seq: event.seq, chunk: event.data as StreamChunk });
        break;
      }
      case "user/message": {
        const { message } = event.data as UserMessageData;
        const view: MessageView = { seq: event.seq, role: "user", content: message.content, streamed: false };
        messages.push(view);
        entries.push({ kind: "user-message", seq: event.seq, message: view });
        break;
      }
      case "context/inject": {
        const { text } = event.data as ContextInjectData;
        const view: MessageView = { seq: event.seq, role: "user", content: text, streamed: false };
        messages.push(view);
        entries.push({ kind: "user-message", seq: event.seq, message: view });
        break;
      }
      case "assistant/message": {
        const d = event.data as AssistantMessageData;
        const streamed = d.sourceEventSeqs.some((seq) => streamedChunkSeqs.has(seq));
        const view: MessageView = {
          seq: event.seq,
          role: "assistant",
          content: d.message.content,
          streamed,
        };
        messages.push(view);
        entries.push({ kind: "assistant-message", seq: event.seq, message: view });
        addUsage(mainUsage, d.usage);
        if (typeof d.message.content !== "string") {
          for (const block of d.message.content) {
            if (block.type === "tool_use") {
              const call = toolCall(block.id, block.name);
              call.input = block.input;
            }
          }
        }
        break;
      }
      case "permission/request": {
        const d = event.data as PermissionRequestData;
        const view = permission(d.callId, d.toolName);
        view.toolName = d.toolName;
        view.inputPreview = d.inputPreview;
        view.status = "pending";
        entries.push({ kind: "permission-request", seq: event.seq, view });
        break;
      }
      case "permission/decision": {
        const d = event.data as PermissionDecisionData;
        const view = permission(d.callId);
        view.status = d.decision === "allow" ? "allowed" : "denied";
        view.decision = d.decision;
        view.auto = d.auto;
        view.source = d.source;
        if (d.matched !== undefined) view.matched = d.matched;
        if (d.reason !== undefined) view.reason = d.reason;
        entries.push({ kind: "permission-decision", seq: event.seq, view });
        const call = toolCalls.get(d.callId);
        if (call) call.permissionStatus = view.status;
        break;
      }
      case "tool/started": {
        const d = event.data as ToolStartedData;
        const view = toolCall(d.callId, d.toolName);
        view.input = d.input;
        view.status = "running";
        entries.push({ kind: "tool-started", seq: event.seq, view });
        break;
      }
      case "tool/result": {
        const d = event.data as ToolResultData;
        const view = toolCall(d.callId, d.toolName);
        view.result = d.content;
        view.isError = d.isError;
        view.durationMs = d.durationMs;
        view.origin = d.origin;
        view.status =
          d.origin === "cancelled" ? "cancelled"
          : d.origin === "unknown" ? "unknown"
          : d.isError ? "failed" : "succeeded";
        entries.push({ kind: "tool-result", seq: event.seq, view });
        break;
      }
      case "compaction/start": {
        const d = event.data as CompactionStartData;
        compaction = {
          phase: "running",
          trigger: d.trigger,
          inputTokens: d.inputTokens,
          threshold: d.threshold,
          estimatedTokens: d.estimatedTokens,
          waterline: d.threshold === 0 ? 0 : d.estimatedTokens / d.threshold,
        };
        entries.push({ kind: "compaction-start", seq: event.seq, view: compaction });
        break;
      }
      case "compaction/end": {
        const d = event.data as CompactionEndData;
        compaction = {
          phase: "completed",
          trigger: compaction?.trigger ?? "token-limit",
          inputTokens: compaction?.inputTokens ?? 0,
          threshold: compaction?.threshold ?? 0,
          estimatedTokens: compaction?.estimatedTokens ?? 0,
          waterline: compaction?.waterline ?? 0,
          cutSeq: d.cutSeq,
          droppedMessages: d.droppedMessages,
          keptMessages: d.keptMessages,
        };
        entries.push({ kind: "compaction-end", seq: event.seq, view: compaction });
        break;
      }
      case "subagent/started": {
        entries.push({ kind: "subagent-started", seq: event.seq, data: event.data as SubagentStartedData });
        break;
      }
      case "subagent/end": {
        const d = event.data as SubagentEndData;
        addUsage(subagentUsage, { inputTokens: d.inputTokens, outputTokens: d.outputTokens });
        entries.push({ kind: "subagent-end", seq: event.seq, data: d });
        break;
      }
      case "turn/end": {
        entries.push({ kind: "turn-end", seq: event.seq, data: event.data as TurnEndData });
        break;
      }
      case "agent/error": {
        entries.push({ kind: "agent-error", seq: event.seq, data: event.data as AgentErrorData });
        break;
      }
      default:
        break;
    }
  }

  const total = {
    inputTokens: mainUsage.inputTokens + subagentUsage.inputTokens,
    outputTokens: mainUsage.outputTokens + subagentUsage.outputTokens,
  };

  return {
    ...(session !== undefined ? { session } : {}),
    messages,
    toolCalls: [...toolCalls.values()],
    permissions: [...permissions.values()],
    tokenUsage: {
      main: usageSnapshot(mainUsage),
      subagent: usageSnapshot(subagentUsage),
      total,
    },
    ...(compaction !== undefined ? { compaction } : {}),
    entries,
  };
}
