import { describe, expect, it } from "vitest";
import { EventLog } from "../src/core/event-log.ts";
import { deriveMessages } from "../src/core/derive.ts";
import type { AssistantMessageData, UserMessageData } from "../src/core/types.ts";

function buildLog() {
  const log = new EventLog(null);
  log.append("session/start", { sessionId: "s1", provider: "anthropic-compat", model: "test", cwd: "/tmp", mode: "repl" });
  return log;
}

describe("deriveMessages", () => {
  it("完整回路：user → assistant(text+tool_use) → tool/result 折叠为 user 消息", () => {
    const log = buildLog();
    log.append("user/message", { message: { role: "user", content: "列出文件" } } satisfies UserMessageData);
    log.append("assistant/message", {
      message: { role: "assistant", content: [
        { type: "text", text: "好的" },
        { type: "tool_use", id: "t1", name: "bash", input: { command: "ls" } },
      ] },
      usage: { inputTokens: 1, outputTokens: 2 },
      stopReason: "tool_use",
      sourceEventSeqs: [],
    } satisfies AssistantMessageData);
    log.append("permission/request", { callId: "t1", toolName: "bash", inputPreview: "ls" });
    log.append("permission/decision", { callId: "t1", decision: "allow", auto: false });
    log.append("tool/result", { callId: "t1", toolName: "bash", content: "a.ts\nb.ts", isError: false, durationMs: 12 });
    log.append("turn/end", { reason: "completed" });

    const messages = deriveMessages(log.persisted());
    expect(messages).toEqual([
      { role: "user", content: "列出文件" },
      { role: "assistant", content: [
        { type: "text", text: "好的" },
        { type: "tool_use", id: "t1", name: "bash", input: { command: "ls" } },
      ] },
      { role: "user", content: [
        { type: "tool_result", toolUseId: "t1", content: "a.ts\nb.ts", isError: false },
      ] },
    ]);
  });

  it("同批多个 tool/result 折叠进同一条 user 消息，顺序保序", () => {
    const log = buildLog();
    log.append("user/message", { message: { role: "user", content: "go" } } satisfies UserMessageData);
    log.append("assistant/message", {
      message: { role: "assistant", content: [
        { type: "tool_use", id: "a", name: "bash", input: {} },
        { type: "tool_use", id: "b", name: "bash", input: {} },
      ] },
      usage: { inputTokens: 0, outputTokens: 0 },
      stopReason: "tool_use",
      sourceEventSeqs: [],
    } satisfies AssistantMessageData);
    log.append("tool/result", { callId: "a", toolName: "bash", content: "A", isError: false, durationMs: 1 });
    log.append("tool/result", { callId: "b", toolName: "bash", content: "B", isError: true, durationMs: 2 });

    const messages = deriveMessages(log.persisted());
    const last = messages.at(-1)!;
    expect(last.role).toBe("user");
    expect(last.content).toEqual([
      { type: "tool_result", toolUseId: "a", content: "A", isError: false },
      { type: "tool_result", toolUseId: "b", content: "B", isError: true },
    ]);
  });

  it("配对守卫：中断导致 tool_use 无 result 时合成 error 占位，维持协议不变量", () => {
    const log = buildLog();
    log.append("user/message", { message: { role: "user", content: "go" } } satisfies UserMessageData);
    log.append("assistant/message", {
      message: { role: "assistant", content: [
        { type: "tool_use", id: "x", name: "bash", input: { command: "sleep 9" } },
      ] },
      usage: { inputTokens: 0, outputTokens: 0 },
      stopReason: "tool_use",
      sourceEventSeqs: [],
    } satisfies AssistantMessageData);
    // 没有 tool/result —— 模拟进程在工具执行中被杀

    const messages = deriveMessages(log.persisted());
    const last = messages.at(-1)!;
    expect(last.content).toEqual([
      { type: "tool_result", toolUseId: "x", content: expect.stringContaining("interrupted"), isError: true },
    ]);
  });

  it("部分回填：只补缺失的 tool_use", () => {
    const log = buildLog();
    log.append("assistant/message", {
      message: { role: "assistant", content: [
        { type: "tool_use", id: "ok1", name: "bash", input: {} },
        { type: "tool_use", id: "miss1", name: "bash", input: {} },
      ] },
      usage: { inputTokens: 0, outputTokens: 0 },
      stopReason: "tool_use",
      sourceEventSeqs: [],
    } satisfies AssistantMessageData);
    log.append("tool/result", { callId: "ok1", toolName: "bash", content: "done", isError: false, durationMs: 3 });

    const messages = deriveMessages(log.persisted());
    expect(messages.at(-1)!.content).toEqual([
      { type: "tool_result", toolUseId: "ok1", content: "done", isError: false },
      { type: "tool_result", toolUseId: "miss1", content: expect.stringContaining("interrupted"), isError: true },
    ]);
  });

  it("context/inject 投影为 user 消息（恢复说明对模型可见）", () => {
    const log = buildLog();
    log.append("context/inject", { reason: "resume", text: "[session resumed...]" });
    log.append("assistant/message", {
      message: { role: "assistant", content: [{ type: "text", text: "好的" }] },
      usage: { inputTokens: 0, outputTokens: 0 },
      stopReason: "end_turn",
      sourceEventSeqs: [],
    } satisfies AssistantMessageData);
    const messages = deriveMessages(log.persisted());
    expect(messages[0]).toEqual({ role: "user", content: "[session resumed...]" });
  });

  it("compaction/end：seq <= cutSeq 的可见事件被摘要顶替，cut 后照常投影", () => {
    const log = buildLog();
    const old1 = log.append("user/message", { message: { role: "user", content: "旧任务 1" } } satisfies UserMessageData);
    const old2 = log.append("assistant/message", {
      message: { role: "assistant", content: [{ type: "text", text: "旧回答" }] },
      usage: { inputTokens: 0, outputTokens: 0 },
      stopReason: "end_turn",
      sourceEventSeqs: [],
    } satisfies AssistantMessageData);
    expect(old2.seq).toBeGreaterThan(old1.seq);
    log.append("compaction/start", { trigger: "token-limit", inputTokens: 999, threshold: 900 });
    log.append("compaction/end", { summary: "[compacted] 之前做了旧任务", cutSeq: old2.seq, droppedMessages: 2, keptMessages: 0 });
    log.append("user/message", { message: { role: "user", content: "新任务" } } satisfies UserMessageData);

    const messages = deriveMessages(log.persisted());
    // 摘要消息与后续新任务都是 user 角色：合并为一条（连续 user 归一，Anthropic 角色交替要求）
    expect(messages).toEqual([
      { role: "user", content: [
        { type: "text", text: "[compacted] 之前做了旧任务" },
        { type: "text", text: "新任务" },
      ] },
    ]);
  });

  it("多次压缩：最后一次决定形态（更早的压缩效应已融入其摘要输入）", () => {
    const log = buildLog();
    log.append("user/message", { message: { role: "user", content: "v1" } } satisfies UserMessageData);
    const cut1 = log.append("assistant/message", {
      message: { role: "assistant", content: [{ type: "text", text: "a1" }] },
      usage: { inputTokens: 0, outputTokens: 0 },
      stopReason: "end_turn",
      sourceEventSeqs: [],
    } satisfies AssistantMessageData);
    log.append("compaction/end", { summary: "摘要一", cutSeq: cut1.seq, droppedMessages: 2, keptMessages: 0 });
    const kept = log.append("user/message", { message: { role: "user", content: "压缩后保留区" } } satisfies UserMessageData);
    log.append("compaction/end", { summary: "摘要二（含摘要一）", cutSeq: kept.seq, droppedMessages: 3, keptMessages: 0 });
    log.append("user/message", { message: { role: "user", content: "最新" } } satisfies UserMessageData);

    const messages = deriveMessages(log.persisted());
    expect(messages).toEqual([
      { role: "user", content: [
        { type: "text", text: "摘要二（含摘要一）" },
        { type: "text", text: "最新" },
      ] },
    ]);
  });

  it("连续 user 归一：inject 后紧跟用户输入、abort 后再输入，合并为单条消息", () => {
    const log = buildLog();
    log.append("user/message", { message: { role: "user", content: "第一个问题" } } satisfies UserMessageData);
    // 模拟 abort：无 assistant 落盘，用户直接再输入
    log.append("user/message", { message: { role: "user", content: "换个问法" } } satisfies UserMessageData);
    const messages = deriveMessages(log.persisted());
    expect(messages).toEqual([
      { role: "user", content: [
        { type: "text", text: "第一个问题" },
        { type: "text", text: "换个问法" },
      ] },
    ]);
  });
});
