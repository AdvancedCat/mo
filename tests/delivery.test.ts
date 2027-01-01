/**
 * ADR-0011 纯领域交付分类器单测（Stack 1/4）。
 *
 * 逐行校验冻结判定表（classifyTerminalAssistant）、子流汇总与防旧过程文本不变量
 * （summarizeSubagentLog）、以及终态错误脱敏摘要（formatSafeTerminalError）。
 */
import { describe, expect, it } from "vitest";
import {
  classifyTerminalAssistant,
  extractAssistantText,
  formatSafeTerminalError,
  hasToolUseBlock,
  summarizeSubagentLog,
} from "../src/core/delivery.ts";
import type { AssistantMessageData, EventEnvelope, StopReason } from "../src/core/types.ts";

function assistantData(
  content: AssistantMessageData["message"]["content"],
  stopReason: StopReason,
  inputTokens = 10,
  outputTokens = 20,
): AssistantMessageData {
  return {
    message: { role: "assistant", content },
    usage: { inputTokens, outputTokens },
    stopReason,
    sourceEventSeqs: [],
  };
}

describe("ADR-0011 纯交付分类判定表（classifyTerminalAssistant）", () => {
  it("completed + end_turn/stop_sequence + 非空正文 → complete", () => {
    expect(
      classifyTerminalAssistant("completed", assistantData("  final answer  ", "end_turn")),
    ).toEqual({ delivery: "complete", terminalStopReason: "end_turn", text: "final answer" });

    expect(
      classifyTerminalAssistant(
        "completed",
        assistantData(
          [
            { type: "text", text: "line 1" },
            { type: "text", text: "line 2" },
          ],
          "stop_sequence",
        ),
      ),
    ).toEqual({ delivery: "complete", terminalStopReason: "stop_sequence", text: "line 1\nline 2" });
  });

  it("completed + max_tokens：有正文 → partial；无正文/仅空白 → empty", () => {
    expect(
      classifyTerminalAssistant("completed", assistantData("half report", "max_tokens")),
    ).toEqual({ delivery: "partial", terminalStopReason: "max_tokens", text: "half report" });

    expect(
      classifyTerminalAssistant("completed", assistantData([], "max_tokens")),
    ).toEqual({ delivery: "empty", terminalStopReason: "max_tokens", text: "" });

    expect(
      classifyTerminalAssistant("completed", assistantData("  \n\t ", "max_tokens")),
    ).toEqual({ delivery: "empty", terminalStopReason: "max_tokens", text: "" });
  });

  it("completed + end_turn/stop_sequence + 空正文 → empty（与 max_tokens 区分）", () => {
    expect(
      classifyTerminalAssistant("completed", assistantData("   ", "end_turn")),
    ).toEqual({ delivery: "empty", terminalStopReason: "end_turn", text: "" });
  });

  it("协议异常（stopReason=tool_use 但无工具块）、含 tool_use 块或缺失末条消息 → failed", () => {
    expect(
      classifyTerminalAssistant("completed", assistantData("claiming tool", "tool_use")),
    ).toEqual({ delivery: "failed", terminalStopReason: "tool_use", text: "" });

    expect(
      classifyTerminalAssistant(
        "completed",
        assistantData(
          [
            { type: "text", text: "narration" },
            { type: "tool_use", id: "t1", name: "grep", input: {} },
          ],
          "tool_use",
        ),
      ),
    ).toEqual({ delivery: "failed", text: "" });

    expect(classifyTerminalAssistant("completed", undefined)).toEqual({
      delivery: "failed",
      text: "",
    });
  });

  it("非 completed 终止（aborted / error / max-iterations）一律 failed 且强制清空正文", () => {
    const validMsg = assistantData("should not leak", "end_turn");
    for (const reason of ["aborted", "error", "max-iterations"] as const) {
      expect(classifyTerminalAssistant(reason, validMsg)).toEqual({
        delivery: "failed",
        text: "",
      });
    }
  });

  it("辅助函数 extractAssistantText / hasToolUseBlock 覆盖 string 与块数组", () => {
    expect(extractAssistantText("  hi  ")).toBe("hi");
    expect(hasToolUseBlock("plain")).toBe(false);
    expect(hasToolUseBlock([{ type: "tool_use", id: "1", name: "bash", input: {} }])).toBe(true);
  });
});

describe("summarizeSubagentLog 与 formatSafeTerminalError", () => {
  it("全流累计用量，但仅采信末条消息且绝不回溯旧过程文本", () => {
    const events: EventEnvelope[] = [
      {
        type: "assistant/message",
        seq: 1,
        time: "2027-01-01T00:00:01Z",
        data: assistantData(
          [
            { type: "text", text: "OLD_PROCESS_NARRATION" },
            { type: "tool_use", id: "c1", name: "grep", input: {} },
          ],
          "tool_use",
          100,
          30,
        ),
      },
      {
        type: "assistant/message",
        seq: 2,
        time: "2027-01-01T00:00:02Z",
        data: assistantData([], "max_tokens", 200, 8192),
      },
    ];
    expect(summarizeSubagentLog(events, "completed")).toEqual({
      delivery: "empty",
      terminalStopReason: "max_tokens",
      text: "",
      modelCalls: 2,
      inputTokens: 300,
      outputTokens: 8222,
    });
  });

  it("terminalError 仅在 reason=error 且为 provider/context 终态错误时生成，排除 compaction 与已恢复错误", () => {
    const withCompaction: EventEnvelope[] = [
      { type: "agent/error", seq: 1, time: "2027-01-01T00:00:01Z", data: { stage: "compaction", message: "STALE_COMPACTION" } },
    ];
    expect(summarizeSubagentLog(withCompaction, "error").terminalError).toBeUndefined();

    const withProviderErr: EventEnvelope[] = [
      {
        type: "agent/error",
        seq: 1,
        time: "2027-01-01T00:00:01Z",
        data: { stage: "provider", message: "API 400: invalid tool_result: LEAKED_SECRET" },
      },
    ];
    expect(summarizeSubagentLog(withProviderErr, "aborted").terminalError).toBeUndefined();
    const errSummary = summarizeSubagentLog(withProviderErr, "error");
    expect(errSummary.terminalError).toEqual({
      stage: "provider",
      summary: "provider error (HTTP 400; see subagent trace)",
    });

    // 后续出现 tool/result 或 assistant/message 时清空早先错误
    const recovered: EventEnvelope[] = [
      ...withProviderErr,
      { type: "tool/result", seq: 2, time: "2027-01-01T00:00:02Z", data: { callId: "c1", toolName: "bash", content: "ok", isError: false, durationMs: 1 } },
    ];
    expect(summarizeSubagentLog(recovered, "error").terminalError).toBeUndefined();
  });

  it("formatSafeTerminalError 覆盖重试 HTTP、单次 HTTP、网络、SSE 流与兜底分支且不回显原文", () => {
    expect(formatSafeTerminalError("provider", "重试 3 次后仍失败：API 503 overloaded body")).toBe(
      "provider error (HTTP 503 after retries; see subagent trace)",
    );
    expect(formatSafeTerminalError("provider", "网络错误: ECONNRESET raw")).toBe(
      "provider network error (see subagent trace)",
    );
    expect(formatSafeTerminalError("provider", "SSE 流中断 raw payload")).toBe(
      "provider stream error (see subagent trace)",
    );
    expect(formatSafeTerminalError("unknown-stage", "raw detail")).toBe(
      "runtime error (see subagent trace)",
    );
  });
});
