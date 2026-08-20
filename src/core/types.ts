/**
 * 内核中性协议：消息形状、流式 chunk、事件信封。
 *
 * 设计依据（docs/notes/m0-notes.md §二 的数据流蓝图）：
 * - 内容块采 Anthropic 风格（text / tool_use / tool_result），dsh 的中性协议同构——
 *   块数组让 tool_use↔tool_result 配对不变量长在数据结构上，derive 与校验都干净。
 * - 字段命名用 camelCase；与 wire 格式（snake_case）的互转收敛在 provider 层（ADR-0006）。
 * - 不自造第三种协议：选中主流 API 的形状，其官方文档即我们的格式文档。
 */

// ===== 消息形状 =====

export interface TextBlock {
  type: "text";
  text: string;
}

/** 模型发起的工具调用；input 为流结束后 parse 出的对象 */
export interface ToolUseBlock {
  type: "tool_use";
  id: string;
  name: string;
  input: Record<string, unknown>;
  /** 参数 JSON 解析失败时记录原因，loop 据此拒绝执行（pi 规则：坏参数不执行、直接回喂错误） */
  inputError?: string;
}

/** 工具结果块：挂在 user 角色消息里，toolUseId 必须与某个 tool_use.id 成对 */
export interface ToolResultBlock {
  type: "tool_result";
  toolUseId: string;
  content: string;
  isError: boolean;
}

export type ContentBlock = TextBlock | ToolUseBlock | ToolResultBlock;

export type Role = "user" | "assistant";

export interface Message {
  role: Role;
  content: string | ContentBlock[];
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

export type StopReason = "end_turn" | "tool_use" | "max_tokens" | "stop_sequence";

// ===== 流式 chunk（dsh 式中性协议）=====
// provider 把 wire 流式事件翻译成这些 chunk；内存广播给渲染层，M1 不落盘
// （ADR-0003 落地修正 1：日志从 message 级起步）。thinking 类增量块 M1 忽略。

export type StreamChunk =
  | {
      type: "block-start";
      index: number;
      blockType: "text" | "tool_use" | "thinking";
      id?: string | undefined;
      name?: string | undefined;
    }
  | { type: "text-delta"; index: number; text: string }
  | { type: "tool-call-delta"; index: number; argumentsDelta: string }
  | { type: "block-end"; index: number }
  | { type: "usage"; usage: Partial<TokenUsage> }
  | { type: "finish"; reason: StopReason };

// ===== 事件日志（append-only JSONL，唯一事实来源，ADR-0003）=====

/** 事件信封：seq 全局单调递增（瞬态 chunk 也消耗 seq 但不写盘，故文件内 seq 可能有空洞） */
export interface EventEnvelope<T = unknown> {
  type: string;
  seq: number;
  time: string; // ISO 8601
  data: T;
}

export type TurnEndReason = "completed" | "max-iterations" | "aborted" | "error";

export interface SessionStartData {
  sessionId: string;
  provider: string;
  model: string;
  cwd: string;
  mode: "repl" | "print";
  /**
   * 本次会话使用的系统提示词原文（ADR-0003：系统提示词属于必须入流的信息）。
   * 内含日期与 git 快照等会话期信息，事后无法从代码重建——replay/resume 的硬前提。
   */
  systemPrompt: string;
}

export interface UserMessageData {
  message: Message;
}

export interface AssistantMessageData {
  message: Message;
  usage: TokenUsage;
  stopReason: StopReason;
  /** 派生关系占位（ADR-0003 落地修正 3）：本条消息由哪些（未落盘的）chunk seq 组装而来 */
  sourceEventSeqs: number[];
}

export interface PermissionRequestData {
  callId: string;
  toolName: string;
  inputPreview: string;
}

export interface PermissionDecisionData {
  callId: string;
  decision: "allow" | "deny";
  /** true = --yes 自动放行等非人工决策，仍走同一通道入日志（审计不缺位） */
  auto: boolean;
  reason?: string;
}

export interface ToolResultData {
  callId: string;
  toolName: string;
  content: string;
  isError: boolean;
  durationMs: number;
}

export interface TurnEndData {
  reason: TurnEndReason;
}

export interface AgentErrorData {
  stage: string;
  message: string;
}
