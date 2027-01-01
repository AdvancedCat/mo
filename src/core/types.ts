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

/**
 * 事件 schema 版本。演进规则（docs/decisions/2026-08-20-m2-kickoff-decisions.md §3）：
 * - 新增事件类型不 bump——旧读取代码对未知类型透明跳过（derive 已是 default-跳过）；
 * - 修改已有事件的 data 形状才 bump，读取层按 v 分派解析。
 * v1 = M1 事件形状 + M2 新增类型。
 */
export const EVENT_SCHEMA_VERSION = 1;

/**
 * 事件信封：seq 全局单调递增（瞬态 chunk 也消耗 seq 但不写盘，故文件内 seq 可能有空洞）。
 * v 缺省读作 1（M1 文件兼容）。
 */
export interface EventEnvelope<T = unknown> {
  type: string;
  seq: number;
  time: string; // ISO 8601
  v?: number;
  data: T;
}

/**
 * 事件类型全集（活文档——新增类型在此登记并写用途）：
 *
 * 会话生命周期：
 * - session/start    会话启动（含 systemPrompt 全文，replay 硬前提）
 * - session/resume   从事件流恢复会话（记录加载条数、合成未知结果数）
 * - session/fork     从既有流分叉（记录来源与切点 atSeq）
 * - state/reset      工具内部状态重置的如实记录（bash 冷 shell、viewedFiles 清空）
 * - context/inject   对模型可见的上下文注入（投影为 user 消息；resume 提示等）
 *
 * 回合与消息：
 * - user/message        用户输入
 * - assistant/message   模型完整消息（message 级粒度；chunk 瞬态不落盘）
 * - assistant/chunk     流式 chunk（瞬态，仅广播，消耗 seq 不落盘）
 * - turn/start | turn/end   回合边界
 * - agent/error         provider/装配层错误
 *
 * 工具管线：
 * - tool/started        工具开始执行（含完整 input——「未知结果」窗口判定与审计）
 * - tool/result         工具结果（含 cancelled/unknown 语义的合成结果）
 * - permission/request | permission/decision   权限审计
 *
 * 上下文管理：
 * - compaction/start | compaction/end   压缩边界；end 携带 summary 与 cutSeq，
 *                                       投影在 cutSeq 处替换（dsh surfaceOp: replace 语义）
 *
 * 子 agent 调度（M3；ADR-0011 扩展交付契约）：
 * - subagent/started   子 agent 会话启动（调用 ID、任务 prompt、子 trace 路径、模型、工具集）
 * - subagent/end       子 agent 会话结束（调用 ID、turn 原因、末次模型停止原因、交付状态、摘要裁剪标记、模型调用数、token 用量）
 *   两者只入主流供观测与审计，derive 不投影——模型经 agent 工具的 tool/result 读摘要
 */

export type TurnEndReason = "completed" | "max-iterations" | "aborted" | "error";

/** 最终交付可用性状态（ADR-0011）：与执行终止 TurnEndReason 及恢复合成 origin 正交 */
export type DeliveryStatus = "complete" | "partial" | "empty" | "failed";

export interface SessionStartData {
  sessionId: string;
  provider: string;
  model: string;
  cwd: string;
  /** repl=交互；print=一次性（eval）；subagent=agent 工具派生的子会话（M3 加法演进，
   *  旧流不含该值，读取端无分支消费——扩展枚举不改既有形状，不 bump v） */
  mode: "repl" | "print" | "subagent";
  /**
   * 本次会话使用的系统提示词原文（ADR-0003：系统提示词属于必须入流的信息）。
   * 内含日期与 git 快照等会话期信息，事后无法从代码重建——replay/resume 的硬前提。
   */
  systemPrompt: string;
  /** provider 端点（M2 round6 记录、M3 补上）：显式 --base-url 与原值不同时
   *  resume/fork 明确拒绝。旧流无此字段 = 未记录，不拒绝（加法演进，不 bump v） */
  baseUrl?: string;
  /** 运行形态快照（M4）：工具名单是模型行为的绑定环境，resume/fork 按名单
   *  校验沿用（要么沿用、要么显式拒绝——M2 恢复清单模式）。
   *  prompt 变体不入快照：systemPrompt 全文已落盘，变体只影响新建会话的生成。
   *  旧流无此字段 = 未记录，不拒绝；子会话不记录（子工具集在 subagent/started） */
  preset?: SessionPresetSnapshot;
  /** 已知凭证保护策略版本标记（ADR-0010，加法演进不 bump v；不存任何凭证本身）。
   *  旧流无此字段 = 创建于凭证保护启用前，恢复时视为保护状态未知并提示 */
  credentialProtection?: { version: number };
}

/** session/start.preset 的形状（M4）——preset/assemble.ts 负责从 PresetConfig 投影 */
export interface SessionPresetSnapshot {
  /** preset 名（内置 minimal/standard 或 --config 声明的自定义名） */
  name: string;
  /** 主工具集名单（模型可见名） */
  tools: string[];
  /** 子 agent 工具集名单 */
  subagentTools: string[];
}

/** 子 agent 调度起点（M3；ADR-0011 加法扩展 callId，不 bump schema） */
export interface SubagentStartedData {
  /** 父层对应的 tool_use.id（旧日志与直接调用允许缺省） */
  callId?: string;
  /** 派发给子 agent 的任务原文（与 agent 工具 tool/started.input 同步出现） */
  prompt: string;
  /** 子会话的独立 trace 文件路径（完整事件流，可单独 --replay） */
  subTracePath: string;
  model: string;
  /** 子 agent 可用的工具名（不含 agent 自身——递归派生被装配层禁止） */
  tools: string[];
}

/** 子 agent 调度终点（M3；ADR-0011 加法扩展交付字段，不 bump schema）：
 *  reason 与 runTurn 一致；delivery / terminalStopReason 与父层 tool/result 由同一分类器生成；
 *  用量从子流 assistant/message.usage 累加，绝不夹带正文或原始异常 */
export interface SubagentEndData {
  /** 父层对应的 tool_use.id（旧日志与直接调用允许缺省） */
  callId?: string;
  reason: TurnEndReason;
  /** 有效末次模型响应的 stopReason（异常提前终止或无终态响应时缺省） */
  terminalStopReason?: StopReason;
  /** 实际交付是否可用（旧日志缺省视为未记录） */
  delivery?: DeliveryStatus;
  /** 摘要是否触发了本地 16k 裁剪（独立于模型 max_tokens 截断） */
  summaryTruncated?: boolean;
  modelCalls: number;
  inputTokens: number;
  outputTokens: number;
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
  /** 决策来源（M5，可选加法不 bump schema）：rule=规则引擎 / mode=模式规则 / user=人工 / yes=--yes */
  source?: "rule" | "mode" | "user" | "yes";
  /** 命中的规则 id（M5）：如 danger:pipe-to-interpreter、allowlist:readonly */
  matched?: string;
  reason?: string;
}

export interface ToolResultData {
  callId: string;
  toolName: string;
  content: string;
  isError: boolean;
  durationMs: number;
  /** 结果来源标记（M2）：executed=真实执行；unknown=恢复时合成（副作用是否发生不可判定）；
   *  cancelled=回合取消未执行。派生层不消费，仅供审计与回看区分语义 */
  origin?: "executed" | "unknown" | "cancelled";
}

export interface ToolStartedData {
  callId: string;
  toolName: string;
  /** 完整调用参数原文：恢复时判定「已开始但无结果」的未知窗口，与审计 */
  input: Record<string, unknown>;
}

export interface SessionResumeData {
  /** 被恢复的原会话 id（来自被加载流的 session/start） */
  originalSessionId: string;
  /** 恢复时从文件加载的事件条数 */
  eventsLoaded: number;
  /** 恢复时合成的「结果未知」result 数量 */
  unknownResults: number;
}

export interface SessionForkData {
  forkedFromSessionId: string;
  /** 分叉切点：源文件中 seq <= atSeq 的前缀被拷贝为本流起点 */
  atSeq: number;
}

export interface StateResetData {
  /** 被重置的工具内部状态（bash 持久 shell 的 cwd/env；editor 的 viewedFiles） */
  scope: "bash-shell" | "editor-viewedFiles";
  reason: "resume" | "fork";
}

export interface ContextInjectData {
  /** 注入原因；文本投影为 user 消息（对模型可见） */
  reason: "resume" | "fork";
  text: string;
}

export interface CompactionStartData {
  trigger: "token-limit";
  /** 触发时上次响应报告的 inputTokens（GLM 端点语义不可靠，仅对账记录）与阈值 */
  inputTokens: number;
  threshold: number;
  /** 触发时派生上下文的估算 tokens（JSON 字符数/3）——实际触发依据 */
  estimatedTokens: number;
}

export interface CompactionEndData {
  /** 压缩摘要全文（模型生成的旧上下文要点） */
  summary: string;
  /** 投影替换点：seq <= cutSeq 的可见事件从派生中移除，由 summary 顶替。
   *  原事件仍留在日志里（可审计被丢弃了什么——DoD 3） */
  cutSeq: number;
  droppedMessages: number;
  keptMessages: number;
}

export interface TurnEndData {
  reason: TurnEndReason;
}

export interface AgentErrorData {
  stage: string;
  message: string;
}
