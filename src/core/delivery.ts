/**
 * 回合终态响应提取与交付状态分类（ADR-0011 纯领域契约，零 UI 耦合）。
 *
 * 验证三律 3（同一语义只有一个实现）：SubagentTool 与 ViewModel 共享本模块的
 * 纯分类逻辑；所有终端图标与面向用户的中文文案归 src/render/delivery-format.ts。
 */
import type {
  AgentErrorData,
  AssistantMessageData,
  DeliveryStatus,
  EventEnvelope,
  Message,
  StopReason,
  TextBlock,
  TurnEndReason,
} from "./types.ts";

export interface TerminalClassification {
  delivery: DeliveryStatus;
  terminalStopReason?: StopReason;
  /** 仅在有效最终响应（completed 且末条无 tool_use）时有值；其余场景一律为空串 */
  text: string;
}

export interface TerminalErrorInfo {
  stage: string;
  /** 受控安全摘要（仅含阶段、状态码或错误类别，不转发上游原始响应体） */
  summary: string;
}

export interface SubagentSummary extends TerminalClassification {
  modelCalls: number;
  inputTokens: number;
  outputTokens: number;
  /** 仅在 reason === "error" 且存在终态 provider/context 错误时有值 */
  terminalError?: TerminalErrorInfo;
}

/** 提取单条消息中的全部 text 块（按换行拼接并去首尾空白） */
export function extractAssistantText(content: Message["content"]): string {
  if (typeof content === "string") return content.trim();
  return content
    .filter((block): block is TextBlock => block.type === "text")
    .map((block) => block.text)
    .join("\n")
    .trim();
}

/** 判断消息内容是否包含 tool_use 块（包含则属于过程调用轮，不能作为最终正文答案） */
export function hasToolUseBlock(content: Message["content"]): boolean {
  return Array.isArray(content) && content.some((block) => block.type === "tool_use");
}

/**
 * 根据回合终止原因与末条 assistant 消息，计算统一的交付状态（ADR-0011 §3 冻结判定表）。
 * 绝不回溯更早一轮的文本，绝不把带 tool_use 的中间过程话术当作最终答案。
 */
export function classifyTerminalAssistant(
  reason: TurnEndReason,
  lastAssistant: AssistantMessageData | undefined,
): TerminalClassification {
  if (reason !== "completed") {
    return { delivery: "failed", text: "" };
  }
  if (lastAssistant === undefined || hasToolUseBlock(lastAssistant.message.content)) {
    return { delivery: "failed", text: "" };
  }
  const stopReason = lastAssistant.stopReason;
  if (stopReason === "tool_use") {
    return { delivery: "failed", terminalStopReason: "tool_use", text: "" };
  }
  const text = extractAssistantText(lastAssistant.message.content);
  if (stopReason === "max_tokens") {
    return text.length > 0
      ? { delivery: "partial", terminalStopReason: "max_tokens", text }
      : { delivery: "empty", terminalStopReason: "max_tokens", text: "" };
  }
  return text.length > 0
    ? { delivery: "complete", terminalStopReason: stopReason, text }
    : { delivery: "empty", terminalStopReason: stopReason, text: "" };
}

/** 将终态 agent/error 收敛为不含上游原始响应体的受控摘要，避免回显子工具输出或旧过程文本 */
export function formatSafeTerminalError(stage: string, message: string): string {
  const safeStage = stage === "provider" || stage === "context" ? stage : "runtime";
  const retryHttp = message.match(/重试\s+\d+\s+次后仍失败.*?\bAPI\s+(\d{3})\b/);
  if (retryHttp !== null) return `${safeStage} error (HTTP ${retryHttp[1]} after retries; see subagent trace)`;
  const http = message.match(/\bAPI\s+(\d{3})\b/);
  if (http !== null) return `${safeStage} error (HTTP ${http[1]}; see subagent trace)`;
  if (message.includes("网络错误")) return `${safeStage} network error (see subagent trace)`;
  if (/API 流错误|SSE|流中断|响应无 body/.test(message)) return `${safeStage} stream error (see subagent trace)`;
  return `${safeStage} error (see subagent trace)`;
}

/** 汇总子流用量，并按统一判定表提取末条有效最终答案（同一时刻、同一投影） */
export function summarizeSubagentLog(
  events: readonly EventEnvelope[],
  reason: TurnEndReason,
): SubagentSummary {
  let modelCalls = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let lastAssistant: AssistantMessageData | undefined;
  let lastTerminalError: AgentErrorData | undefined;

  for (const event of events) {
    if (event.type === "assistant/message") {
      modelCalls += 1;
      const data = event.data as AssistantMessageData;
      inputTokens += data.usage.inputTokens;
      outputTokens += data.usage.outputTokens;
      lastAssistant = data;
      // 已产出后续有效响应，清空早先任何错误
      lastTerminalError = undefined;
    } else if (event.type === "tool/result") {
      lastTerminalError = undefined;
    } else if (event.type === "agent/error") {
      const data = event.data as AgentErrorData;
      // 仅采信真正会终止 runTurn 的终态错误阶段（排除可恢复的 compaction 错误）
      if (data.stage === "provider" || data.stage === "context") {
        lastTerminalError = data;
      }
    }
  }

  const classified = classifyTerminalAssistant(reason, lastAssistant);
  const terminalError =
    reason === "error" && lastTerminalError !== undefined
      ? {
          stage: lastTerminalError.stage,
          summary: formatSafeTerminalError(lastTerminalError.stage, lastTerminalError.message),
        }
      : undefined;
  return {
    ...classified,
    modelCalls,
    inputTokens,
    outputTokens,
    ...(terminalError !== undefined ? { terminalError } : {}),
  };
}
