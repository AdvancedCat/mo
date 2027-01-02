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
  DeliveryStatus,
  EventEnvelope,
  Message,
  PermissionDecisionData,
  PermissionRequestData,
  SessionStartData,
  StopReason,
  StreamChunk,
  SubagentEndData,
  SubagentStartedData,
  TokenUsage,
  ToolResultData,
  ToolStartedData,
  TurnEndData,
  TurnEndReason,
  UserMessageData,
} from "../core/types.ts";
import { describeMainTurnNotice, describeSubagentDelivery, type TurnNotice } from "./delivery-format.ts";

export type PermissionStatus = "pending" | "allowed" | "denied";
export type ToolCallStatus = "pending" | "running" | "succeeded" | "partial" | "failed" | "cancelled" | "unknown";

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
  /** 仅 assistant/message 携带，供主会话截断/空答诊断使用（ADR-0011） */
  stopReason?: StopReason;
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
  /** 已按 callId 关联的子任务交付元数据（ADR-0011；旧日志或普通工具缺省） */
  delivery?: DeliveryStatus;
  terminalStopReason?: StopReason;
  summaryTruncated?: boolean;
  subagentReason?: TurnEndReason;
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
  | { kind: "turn-end"; seq: number; data: TurnEndData; notice?: TurnNotice }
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

export interface ViewModelDelta {
  /** 本次事件新增的展示条目（空数组表示无新条目，例如 session/start 或 turn/start） */
  entries: ViewModelEntry[];
  /** 仅在 token 用量发生变化时提供最新快照 */
  tokenUsage?: TokenUsageView;
  /** 仅在压缩状态发生变化时提供最新快照 */
  compaction?: CompactionView;
  /** 仅在工具调用结果新增或更新时提供该条调用快照 */
  updatedToolCall?: ToolCallView;
}

export interface ViewModelProjectorOptions {
  /** 是否在消息结束/取消/错误后继续保留原始 assistant-chunk 条目（纯函数 buildViewModel 为 true，实时 Store 为 false） */
  retainCompletedChunks?: boolean;
  /** buildViewModel 全量扫描时可预置全部 chunk 序号，保住乱序合成输入的既有语义 */
  preseededChunkSeqs?: ReadonlySet<number>;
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

/**
 * 唯一的事件流 → ViewModel 投影状态机（验证三律：同一语义只有一个实现）。
 *
 * `buildViewModel(events)` 从空状态依次喂入事件生成快照；`ViewModelStore` 持有同一实例
 * 逐事件增量推进并在消息完成、取消或出错时释放已结束的瞬态 chunk 条目。
 */
export class ViewModelProjector {
  private readonly retainCompletedChunks: boolean;
  private readonly entries: ViewModelEntry[] = [];
  private pendingChunkEntries: ViewModelEntry[] = [];
  private readonly messages: MessageView[] = [];
  private readonly permissions = new Map<string, PermissionView>();
  private readonly toolCalls = new Map<string, ToolCallView>();
  private readonly subagentEndsByCallId = new Map<string, SubagentEndData>();
  private readonly activeChunkSeqs: Set<number>;
  private readonly mainUsage = emptyUsage();
  private readonly subagentUsage = emptyUsage();

  private session: SessionView | undefined;
  private compaction: CompactionView | undefined;
  private lastTurnAssistant: AssistantMessageData | undefined;

  constructor(options: ViewModelProjectorOptions = {}) {
    this.retainCompletedChunks = options.retainCompletedChunks ?? true;
    this.activeChunkSeqs = new Set(options.preseededChunkSeqs);
  }

  private getOrCreatePermission(callId: string, toolName = "unknown"): PermissionView {
    const existing = this.permissions.get(callId);
    if (existing) return existing;
    const created: PermissionView = { callId, toolName, inputPreview: "", status: "pending" };
    this.permissions.set(callId, created);
    return created;
  }

  private getOrCreateToolCall(callId: string, toolName = "unknown"): ToolCallView {
    const existing = this.toolCalls.get(callId);
    if (existing) {
      if (existing.toolName === "unknown" && toolName !== "unknown") existing.toolName = toolName;
      return existing;
    }
    const created: ToolCallView = { callId, toolName, status: "pending" };
    this.toolCalls.set(callId, created);
    return created;
  }

  private releasePendingChunks(): void {
    if (this.retainCompletedChunks) return;
    if (this.pendingChunkEntries.length > 0) this.pendingChunkEntries = [];
    if (this.activeChunkSeqs.size > 0) this.activeChunkSeqs.clear();
  }

  /** 当前内部仍持有的在途瞬态 chunk 数量（同时涵盖条目与序号集合，均清空时为 0） */
  get retainedChunkCount(): number {
    return Math.max(this.pendingChunkEntries.length, this.activeChunkSeqs.size);
  }

  private tokenUsageSnapshot(): TokenUsageView {
    return {
      main: usageSnapshot(this.mainUsage),
      subagent: usageSnapshot(this.subagentUsage),
      total: {
        inputTokens: this.mainUsage.inputTokens + this.subagentUsage.inputTokens,
        outputTokens: this.mainUsage.outputTokens + this.subagentUsage.outputTokens,
      },
    };
  }

  apply(event: EventEnvelope): ViewModelDelta {
    let deltaEntry: ViewModelEntry | undefined;
    let tokenUsageChanged = false;
    let compactionChanged = false;
    let updatedToolCall: ToolCallView | undefined;

    switch (event.type) {
      case "session/start": {
        const d = event.data as SessionStartData;
        this.session = {
          sessionId: d.sessionId,
          provider: d.provider,
          model: d.model,
          cwd: d.cwd,
          mode: d.mode,
        };
        break;
      }
      case "assistant/chunk": {
        this.activeChunkSeqs.add(event.seq);
        const entry: ViewModelEntry = { kind: "assistant-chunk", seq: event.seq, chunk: event.data as StreamChunk };
        if (this.retainCompletedChunks) this.entries.push(entry);
        else this.pendingChunkEntries.push(entry);
        deltaEntry = entry;
        break;
      }
      case "turn/start": {
        this.lastTurnAssistant = undefined;
        this.releasePendingChunks();
        break;
      }
      case "user/message": {
        this.lastTurnAssistant = undefined;
        this.releasePendingChunks();
        const { message } = event.data as UserMessageData;
        const view: MessageView = { seq: event.seq, role: "user", content: message.content, streamed: false };
        this.messages.push(view);
        deltaEntry = { kind: "user-message", seq: event.seq, message: view };
        this.entries.push(deltaEntry);
        break;
      }
      case "context/inject": {
        const { text } = event.data as ContextInjectData;
        const view: MessageView = { seq: event.seq, role: "user", content: text, streamed: false };
        this.messages.push(view);
        deltaEntry = { kind: "user-message", seq: event.seq, message: view };
        this.entries.push(deltaEntry);
        break;
      }
      case "assistant/message": {
        const d = event.data as AssistantMessageData;
        this.lastTurnAssistant = d;
        const streamed = d.sourceEventSeqs.some((seq) => this.activeChunkSeqs.has(seq));
        this.releasePendingChunks();
        const view: MessageView = {
          seq: event.seq,
          role: "assistant",
          content: d.message.content,
          streamed,
          stopReason: d.stopReason,
        };
        this.messages.push(view);
        deltaEntry = { kind: "assistant-message", seq: event.seq, message: view };
        this.entries.push(deltaEntry);
        addUsage(this.mainUsage, d.usage);
        tokenUsageChanged = true;
        if (typeof d.message.content !== "string") {
          for (const block of d.message.content) {
            if (block.type === "tool_use") {
              const call = this.getOrCreateToolCall(block.id, block.name);
              call.input = block.input;
            }
          }
        }
        break;
      }
      case "permission/request": {
        const d = event.data as PermissionRequestData;
        const view = this.getOrCreatePermission(d.callId, d.toolName);
        view.toolName = d.toolName;
        view.inputPreview = d.inputPreview;
        view.status = "pending";
        this.entries.push({ kind: "permission-request", seq: event.seq, view });
        deltaEntry = { kind: "permission-request", seq: event.seq, view: { ...view } };
        break;
      }
      case "permission/decision": {
        const d = event.data as PermissionDecisionData;
        const view = this.getOrCreatePermission(d.callId);
        view.status = d.decision === "allow" ? "allowed" : "denied";
        view.decision = d.decision;
        view.auto = d.auto;
        view.source = d.source;
        if (d.matched !== undefined) view.matched = d.matched;
        if (d.reason !== undefined) view.reason = d.reason;
        this.entries.push({ kind: "permission-decision", seq: event.seq, view });
        deltaEntry = { kind: "permission-decision", seq: event.seq, view: { ...view } };
        const call = this.toolCalls.get(d.callId);
        if (call) call.permissionStatus = view.status;
        break;
      }
      case "tool/started": {
        const d = event.data as ToolStartedData;
        const view = this.getOrCreateToolCall(d.callId, d.toolName);
        view.input = d.input;
        view.status = "running";
        this.entries.push({ kind: "tool-started", seq: event.seq, view });
        deltaEntry = { kind: "tool-started", seq: event.seq, view: { ...view } };
        break;
      }
      case "tool/result": {
        const d = event.data as ToolResultData;
        const view = this.getOrCreateToolCall(d.callId, d.toolName);
        view.result = d.content;
        view.isError = d.isError;
        view.durationMs = d.durationMs;
        view.origin = d.origin;
        // 仅在目标工具确为 agent 时关联子任务交付元数据，防止异常日志把子任务状态误挂到 bash 等工具上
        const subEnd = d.toolName === "agent" ? this.subagentEndsByCallId.get(d.callId) : undefined;
        if (subEnd !== undefined) {
          if (subEnd.delivery !== undefined) view.delivery = subEnd.delivery;
          if (subEnd.terminalStopReason !== undefined) view.terminalStopReason = subEnd.terminalStopReason;
          if (subEnd.summaryTruncated !== undefined) view.summaryTruncated = subEnd.summaryTruncated;
          view.subagentReason = subEnd.reason;
        }
        // ADR-0011 状态优先级：恢复/取消 origin > 已关联子任务交付状态 > 通用 isError
        view.status =
          d.origin === "cancelled" ? "cancelled"
          : d.origin === "unknown" ? "unknown"
          : subEnd?.delivery === "partial" ? "partial"
          : subEnd?.delivery === "complete" ? "succeeded"
          : subEnd?.delivery === "empty" || subEnd?.delivery === "failed" ? "failed"
          : d.isError ? "failed" : "succeeded";
        this.entries.push({ kind: "tool-result", seq: event.seq, view });
        updatedToolCall = { ...view };
        deltaEntry = { kind: "tool-result", seq: event.seq, view: updatedToolCall };
        break;
      }
      case "compaction/start": {
        const d = event.data as CompactionStartData;
        this.compaction = {
          phase: "running",
          trigger: d.trigger,
          inputTokens: d.inputTokens,
          threshold: d.threshold,
          estimatedTokens: d.estimatedTokens,
          waterline: d.threshold === 0 ? 0 : d.estimatedTokens / d.threshold,
        };
        deltaEntry = { kind: "compaction-start", seq: event.seq, view: this.compaction };
        this.entries.push(deltaEntry);
        compactionChanged = true;
        break;
      }
      case "compaction/end": {
        const d = event.data as CompactionEndData;
        this.compaction = {
          phase: "completed",
          trigger: this.compaction?.trigger ?? "token-limit",
          inputTokens: this.compaction?.inputTokens ?? 0,
          threshold: this.compaction?.threshold ?? 0,
          estimatedTokens: this.compaction?.estimatedTokens ?? 0,
          waterline: this.compaction?.waterline ?? 0,
          cutSeq: d.cutSeq,
          droppedMessages: d.droppedMessages,
          keptMessages: d.keptMessages,
        };
        deltaEntry = { kind: "compaction-end", seq: event.seq, view: this.compaction };
        this.entries.push(deltaEntry);
        compactionChanged = true;
        break;
      }
      case "subagent/started": {
        deltaEntry = { kind: "subagent-started", seq: event.seq, data: event.data as SubagentStartedData };
        this.entries.push(deltaEntry);
        break;
      }
      case "subagent/end": {
        const d = event.data as SubagentEndData;
        addUsage(this.subagentUsage, { inputTokens: d.inputTokens, outputTokens: d.outputTokens });
        tokenUsageChanged = true;
        if (d.callId !== undefined) {
          this.subagentEndsByCallId.set(d.callId, d);
          const call = this.toolCalls.get(d.callId);
          if (call !== undefined && (call.toolName === "agent" || call.toolName === "unknown")) {
            if (d.delivery !== undefined) call.delivery = d.delivery;
            if (d.terminalStopReason !== undefined) call.terminalStopReason = d.terminalStopReason;
            if (d.summaryTruncated !== undefined) call.summaryTruncated = d.summaryTruncated;
            call.subagentReason = d.reason;
            if (call.result !== undefined) updatedToolCall = { ...call };
          }
        }
        deltaEntry = { kind: "subagent-end", seq: event.seq, data: d };
        this.entries.push(deltaEntry);
        break;
      }
      case "turn/end": {
        const d = event.data as TurnEndData;
        const notice = describeMainTurnNotice(d.reason, this.lastTurnAssistant);
        this.lastTurnAssistant = undefined;
        this.releasePendingChunks();
        deltaEntry = { kind: "turn-end", seq: event.seq, data: d, ...(notice !== null ? { notice } : {}) };
        this.entries.push(deltaEntry);
        break;
      }
      case "agent/error": {
        this.releasePendingChunks();
        deltaEntry = { kind: "agent-error", seq: event.seq, data: event.data as AgentErrorData };
        this.entries.push(deltaEntry);
        break;
      }
      default:
        break;
    }

    return {
      entries: deltaEntry !== undefined ? [deltaEntry] : [],
      ...(tokenUsageChanged ? { tokenUsage: this.tokenUsageSnapshot() } : {}),
      ...(compactionChanged && this.compaction !== undefined ? { compaction: { ...this.compaction } } : {}),
      ...(updatedToolCall !== undefined ? { updatedToolCall } : {}),
    };
  }

  /** 按需物化隔离快照：后续 apply() 的内部状态变更不会污染已返回的旧快照。 */
  snapshot(): ViewModel {
    const permCopies = new Map<string, PermissionView>();
    for (const [id, view] of this.permissions) permCopies.set(id, { ...view });
    const toolCopies = new Map<string, ToolCallView>();
    for (const [id, view] of this.toolCalls) toolCopies.set(id, { ...view });

    const materializeEntry = (entry: ViewModelEntry): ViewModelEntry => {
      switch (entry.kind) {
        case "permission-request":
        case "permission-decision":
          return { ...entry, view: permCopies.get(entry.view.callId) ?? { ...entry.view } };
        case "tool-started":
        case "tool-result":
          return { ...entry, view: toolCopies.get(entry.view.callId) ?? { ...entry.view } };
        default:
          return entry;
      }
    };

    const entries = this.entries.map(materializeEntry);
    if (this.pendingChunkEntries.length > 0) entries.push(...this.pendingChunkEntries);

    return {
      ...(this.session !== undefined ? { session: { ...this.session } } : {}),
      messages: [...this.messages],
      toolCalls: [...toolCopies.values()],
      permissions: [...permCopies.values()],
      tokenUsage: this.tokenUsageSnapshot(),
      ...(this.compaction !== undefined ? { compaction: { ...this.compaction } } : {}),
      entries,
    };
  }
}

/** 纯函数构建器：同一事件数组必须得到逐字节同构的 ViewModel。 */
export function buildViewModel(events: readonly EventEnvelope[]): ViewModel {
  const preseededChunkSeqs = new Set<number>();
  for (const event of events) {
    if (event.type === "assistant/chunk") preseededChunkSeqs.add(event.seq);
  }
  const projector = new ViewModelProjector({ retainCompletedChunks: true, preseededChunkSeqs });
  for (const event of events) projector.apply(event);
  return projector.snapshot();
}

/**
 * 提取恢复会话时值得在行式横幅提示的最近一轮交付异常（ADR-0011）：
 * - 按最后一条真实 user/message 界定最近一轮，收集该轮内所有异常或结果未知的子任务调用（不因末个调用成功而遮蔽前置异常）；
 * - 严格遵守 origin="unknown" 高于 subagent/end.delivery 的优先级，结果未知时优先提示核查副作用，不给盲目重派建议。
 */
export function summarizeResumeDeliveryIssues(events: readonly EventEnvelope[]): string[] {
  const vm = buildViewModel(events);
  const lines: string[] = [];

  let lastUserSeq = 0;
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i]!.type === "user/message") {
      lastUserSeq = events[i]!.seq;
      break;
    }
  }

  const toolCallById = new Map(vm.toolCalls.map((call) => [call.callId, call]));
  const reportedCallIds = new Set<string>();

  for (const entry of vm.entries) {
    if (entry.seq <= lastUserSeq) continue;

    if (entry.kind === "subagent-end") {
      const callId = entry.data.callId;
      const call = callId !== undefined ? toolCallById.get(callId) : undefined;
      const idTag = callId !== undefined ? `[${callId}] ` : "";
      const info = describeSubagentDelivery(entry.data);

      if (call !== undefined && (call.origin === "unknown" || call.status === "unknown")) {
        const subNote = info !== null ? `；子任务终态：${info.label}` : "";
        lines.push(`最近子任务结果未知：${idTag}? 父层尚未收到工具结果（请先核查已执行副作用，勿盲目重派${subNote}）`);
        if (callId !== undefined) reportedCallIds.add(callId);
        continue;
      }
      if (entry.data.delivery !== undefined && entry.data.delivery !== "complete" && info !== null) {
        const step = info.nextStep !== undefined ? `（${info.nextStep}）` : "";
        lines.push(`最近子任务异常：${idTag}${info.icon} ${info.label}${step}`);
        if (callId !== undefined) reportedCallIds.add(callId);
      }
    } else if (
      entry.kind === "tool-result" &&
      entry.view.toolName === "agent" &&
      (entry.view.origin === "unknown" || entry.view.status === "unknown") &&
      !reportedCallIds.has(entry.view.callId)
    ) {
      lines.push(`最近子任务结果未知：[${entry.view.callId}] ? 父层尚未收到工具结果（请先核查已执行副作用，勿盲目重派）`);
      reportedCallIds.add(entry.view.callId);
    }
  }

  for (let i = vm.entries.length - 1; i >= 0; i--) {
    const entry = vm.entries[i]!;
    if (entry.seq <= lastUserSeq) break;
    if (entry.kind === "turn-end") {
      if (entry.notice !== undefined) lines.push(entry.notice.text);
      break;
    }
  }

  return lines;
}
