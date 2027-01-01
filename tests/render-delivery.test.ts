/**
 * ADR-0011 统一渲染与恢复视图测试（Stack 4/4）。
 *
 * 覆盖：ViewModel 状态优先级（origin=unknown > delivery > isError）、非 agent 元数据隔离、
 * CLI / TUI（历史与 Ctrl+O 详情）⚠ partial 展示、主会话单独截断提示、fork/resume 横幅汇总与旧 v1 兼容。
 */
import { describe, expect, it, vi, afterEach } from "vitest";
import { EventEmitter } from "node:events";
import type { Interface } from "node:readline/promises";
import { EventLog } from "../src/core/event-log.ts";
import { resumeSession } from "../src/core/resume.ts";
import type { EventEnvelope } from "../src/core/types.ts";
import { buildViewModel, summarizeResumeDeliveryIssues } from "../src/render/view-model.ts";
import { CliRenderer } from "../src/render/cli.ts";
import { HistoryStreamComponent, ToolResultOverlayComponent } from "../src/render/tui.ts";

describe("ADR-0011 统一展示、主会话截断与恢复横幅", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("中断恢复：subagent/end(complete) 后缺 tool/result → resume 合成 unknown 且优先级高于 delivery", () => {
    const log = new EventLog(null);
    log.append("session/start", { sessionId: "s-crash", provider: "mock", model: "mock-1", cwd: "/tmp", mode: "repl", systemPrompt: "sys" });
    log.append("user/message", { message: { role: "user", content: "run subagent" } });
    log.append("assistant/message", {
      message: { role: "assistant", content: [{ type: "tool_use", id: "P-crash", name: "agent", input: { task: "t" } }] },
      usage: { inputTokens: 10, outputTokens: 10 },
      stopReason: "tool_use",
      sourceEventSeqs: [],
    });
    log.append("tool/started", { callId: "P-crash", toolName: "agent", input: { task: "t" } });
    log.append("subagent/started", { callId: "P-crash", prompt: "t", subTracePath: "/tmp/sub.jsonl", model: "mock-1", tools: [] });
    log.append("subagent/end", { callId: "P-crash", reason: "completed", terminalStopReason: "end_turn", delivery: "complete", modelCalls: 1, inputTokens: 10, outputTokens: 10 });

    const outcome = resumeSession(log, { reason: "resume" });
    expect(outcome.unknownResults).toEqual(["P-crash"]);
    const vm = buildViewModel(log.persisted());
    expect(vm.toolCalls.find((c) => c.callId === "P-crash")?.status).toBe("unknown");
  });

  it("CLI / TUI（历史与 Ctrl+O 详情）一致以 ⚠ 展示 partial，并独立展示主会话截断提示", () => {
    const events: EventEnvelope[] = [
      { type: "session/start", seq: 1, time: "2027-01-01T00:00:01Z", data: { sessionId: "s-ui", provider: "mock", model: "mock-1", cwd: "/tmp", mode: "repl", systemPrompt: "sys" } },
      { type: "user/message", seq: 2, time: "2027-01-01T00:00:02Z", data: { message: { role: "user", content: "go" } } },
      { type: "assistant/message", seq: 3, time: "2027-01-01T00:00:03Z", data: { message: { role: "assistant", content: [{ type: "tool_use", id: "P-part", name: "agent", input: { task: "t" } }] }, usage: { inputTokens: 10, outputTokens: 10 }, stopReason: "tool_use", sourceEventSeqs: [] } },
      { type: "tool/started", seq: 4, time: "2027-01-01T00:00:04Z", data: { callId: "P-part", toolName: "agent", input: { task: "t" } } },
      { type: "subagent/started", seq: 5, time: "2027-01-01T00:00:05Z", data: { callId: "P-part", prompt: "t", subTracePath: "/tmp/sub.jsonl", model: "mock-1", tools: ["grep"] } },
      { type: "subagent/end", seq: 6, time: "2027-01-01T00:00:06Z", data: { callId: "P-part", reason: "completed", terminalStopReason: "max_tokens", delivery: "partial", modelCalls: 2, inputTokens: 100, outputTokens: 8192 } },
      { type: "tool/result", seq: 7, time: "2027-01-01T00:00:07Z", data: { callId: "P-part", toolName: "agent", content: "[SUBAGENT_PARTIAL stop_reason=max_tokens]\npartial body", isError: true, durationMs: 50, origin: "executed" } },
      { type: "assistant/message", seq: 8, time: "2027-01-01T00:00:08Z", data: { message: { role: "assistant", content: [{ type: "text", text: "main partial" }] }, usage: { inputTokens: 100, outputTokens: 8192 }, stopReason: "max_tokens", sourceEventSeqs: [] } },
      { type: "turn/end", seq: 9, time: "2027-01-01T00:00:09Z", data: { reason: "completed" } },
    ];

    const vm = buildViewModel(events);
    expect(vm.toolCalls.find((c) => c.callId === "P-part")).toMatchObject({
      status: "partial",
      delivery: "partial",
      terminalStopReason: "max_tokens",
    });

    const cliWrites: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation(((chunk: string) => {
      cliWrites.push(chunk);
      return true;
    }) as typeof process.stdout.write);
    new CliRenderer(new EventEmitter() as unknown as Interface).render(vm);
    const cliOut = cliWrites.join("");
    expect(cliOut).toContain("⚠");
    expect(cliOut).toContain("max_tokens");
    expect(cliOut).not.toContain("◇ 子 agent 结束（completed");
    expect(cliOut).toContain("⚠ 本回合达到输出上限（max_tokens）");

    const history = new HistoryStreamComponent();
    for (const entry of vm.entries) history.appendEntry(entry);
    const tuiText = history.render(120).join("\n");
    expect(tuiText).toContain("⚠");
    expect(tuiText).not.toContain("↳ 子 agent 结束：completed");
    expect(tuiText).toContain("⚠ 本回合达到输出上限（max_tokens）");

    const overlay = new ToolResultOverlayComponent({ onClose: () => {} });
    overlay.update(vm.toolCalls);
    expect(overlay.open()).toBe(true);
    expect(overlay.render(100).join("\n")).toContain("⚠");
  });

  it("主会话单独截断（无子任务干扰）在 CLI 与 TUI 均输出截断提示", () => {
    const events: EventEnvelope[] = [
      { type: "session/start", seq: 1, time: "2027-01-01T00:00:01Z", data: { sessionId: "s-main", provider: "mock", model: "mock-1", cwd: "/tmp", mode: "repl", systemPrompt: "sys" } },
      { type: "user/message", seq: 2, time: "2027-01-01T00:00:02Z", data: { message: { role: "user", content: "long doc" } } },
      { type: "assistant/message", seq: 3, time: "2027-01-01T00:00:03Z", data: { message: { role: "assistant", content: [{ type: "text", text: "truncated" }] }, usage: { inputTokens: 100, outputTokens: 8192 }, stopReason: "max_tokens", sourceEventSeqs: [] } },
      { type: "turn/end", seq: 4, time: "2027-01-01T00:00:04Z", data: { reason: "completed" } },
    ];
    const vm = buildViewModel(events);
    const cliWrites: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation(((chunk: string) => {
      cliWrites.push(chunk);
      return true;
    }) as typeof process.stdout.write);
    new CliRenderer(new EventEmitter() as unknown as Interface).render(vm);
    expect(cliWrites.join("")).toContain("⚠ 本回合达到输出上限（max_tokens）");

    const history = new HistoryStreamComponent();
    for (const entry of vm.entries) history.appendEntry(entry);
    expect(history.render(120).join("\n")).toContain("⚠ 本回合达到输出上限（max_tokens）");
  });

  it("隔离非 agent 工具元数据、fork 未知优先核查副作用、同轮多调用不遮蔽前置异常且兼容旧 v1", () => {
    // 1. bash 工具不得挂载误配的 subagent 元数据
    const bashEvents: EventEnvelope[] = [
      { type: "assistant/message", seq: 1, time: "2027-01-01T00:00:01Z", data: { message: { role: "assistant", content: [{ type: "tool_use", id: "B1", name: "bash", input: { command: "ls" } }] }, usage: { inputTokens: 1, outputTokens: 1 }, stopReason: "tool_use", sourceEventSeqs: [] } },
      { type: "subagent/end", seq: 2, time: "2027-01-01T00:00:02Z", data: { callId: "B1", reason: "completed", terminalStopReason: "end_turn", delivery: "complete", modelCalls: 1, inputTokens: 1, outputTokens: 1 } },
      { type: "tool/result", seq: 3, time: "2027-01-01T00:00:03Z", data: { callId: "B1", toolName: "bash", content: "ok", isError: false, durationMs: 1, origin: "executed" } },
    ];
    expect(buildViewModel(bashEvents).toolCalls.find((c) => c.callId === "B1")?.delivery).toBeUndefined();

    // 2. fork 在 subagent/end(empty, end_turn) 处合成 unknown：优先提示核查副作用，不给重派建议
    const forkLog = new EventLog(null);
    forkLog.append("session/start", { sessionId: "s-fork", provider: "m", model: "m", cwd: "/tmp", mode: "repl", systemPrompt: "sys" });
    forkLog.append("user/message", { message: { role: "user", content: "do work" } });
    forkLog.append("assistant/message", { message: { role: "assistant", content: [{ type: "tool_use", id: "P-unk", name: "agent", input: { task: "t" } }] }, usage: { inputTokens: 1, outputTokens: 1 }, stopReason: "tool_use", sourceEventSeqs: [] });
    forkLog.append("tool/started", { callId: "P-unk", toolName: "agent", input: { task: "t" } });
    forkLog.append("subagent/started", { callId: "P-unk", prompt: "t", subTracePath: "/tmp/s.jsonl", model: "m", tools: ["bash"] });
    forkLog.append("subagent/end", { callId: "P-unk", reason: "completed", terminalStopReason: "end_turn", delivery: "empty", modelCalls: 2, inputTokens: 10, outputTokens: 10 });
    expect(resumeSession(forkLog, { reason: "fork" }).unknownResults).toEqual(["P-unk"]);
    const forkBanner = summarizeResumeDeliveryIssues(forkLog.persisted()).join("\n");
    expect(forkBanner).toContain("P-unk");
    expect(forkBanner).toContain("结果未知");
    expect(forkBanner).not.toContain("可明确要求输出最终报告后重派");

    // 3. 同轮先 empty 后 complete：不遮蔽前置异常
    const multiEvents: EventEnvelope[] = [
      { type: "user/message", seq: 1, time: "2027-01-01T00:00:01Z", data: { message: { role: "user", content: "two tasks" } } },
      { type: "assistant/message", seq: 2, time: "2027-01-01T00:00:02Z", data: { message: { role: "assistant", content: [{ type: "tool_use", id: "P-empty", name: "agent", input: { task: "t1" } }, { type: "tool_use", id: "P-ok", name: "agent", input: { task: "t2" } }] }, usage: { inputTokens: 1, outputTokens: 1 }, stopReason: "tool_use", sourceEventSeqs: [] } },
      { type: "subagent/end", seq: 3, time: "2027-01-01T00:00:03Z", data: { callId: "P-empty", reason: "completed", terminalStopReason: "max_tokens", delivery: "empty", modelCalls: 2, inputTokens: 10, outputTokens: 8192 } },
      { type: "tool/result", seq: 4, time: "2027-01-01T00:00:04Z", data: { callId: "P-empty", toolName: "agent", content: "[SUBAGENT_EMPTY stop_reason=max_tokens]", isError: true, durationMs: 10, origin: "executed" } },
      { type: "subagent/end", seq: 5, time: "2027-01-01T00:00:05Z", data: { callId: "P-ok", reason: "completed", terminalStopReason: "end_turn", delivery: "complete", modelCalls: 1, inputTokens: 10, outputTokens: 10 } },
      { type: "tool/result", seq: 6, time: "2027-01-01T00:00:06Z", data: { callId: "P-ok", toolName: "agent", content: "ok", isError: false, durationMs: 10, origin: "executed" } },
      { type: "turn/end", seq: 7, time: "2027-01-01T00:00:07Z", data: { reason: "completed" } },
    ];
    expect(summarizeResumeDeliveryIssues(multiEvents).some((l) => l.includes("P-empty") && l.includes("max_tokens"))).toBe(true);

    // 4. 旧 v1 事件缺少 callId / delivery 时不臆测状态
    const legacyEvents: EventEnvelope[] = [
      { type: "assistant/message", seq: 1, time: "2026-09-01T00:00:01Z", data: { message: { role: "assistant", content: [{ type: "tool_use", id: "L1", name: "agent", input: { task: "old" } }] }, usage: { inputTokens: 1, outputTokens: 1 }, stopReason: "tool_use", sourceEventSeqs: [] } },
      { type: "subagent/end", seq: 2, time: "2026-09-01T00:00:02Z", data: { reason: "completed", modelCalls: 1, inputTokens: 1, outputTokens: 1 } },
      { type: "tool/result", seq: 3, time: "2026-09-01T00:00:03Z", data: { callId: "L1", toolName: "agent", content: "old err", isError: true, durationMs: 1 } },
    ];
    expect(buildViewModel(legacyEvents).toolCalls.find((c) => c.callId === "L1")?.delivery).toBeUndefined();
    expect(summarizeResumeDeliveryIssues(legacyEvents)).toEqual([]);
  });
});
