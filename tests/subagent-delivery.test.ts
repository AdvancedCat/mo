/**
 * Issue #6 / ADR-0011 回归测试：子任务终止原因与实际交付契约（复现先行）。
 *
 * 覆盖 M8 A2 DoD 全部 4 类场景 + 禁止旧过程文本 + 16k 摘要裁剪分离 +
 * 双前端/恢复视图一致 + 主会话截断提示 + 旧 v1 trace 兼容 + 中断恢复/replay。
 */
import { describe, expect, it, vi, afterEach } from "vitest";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Interface } from "node:readline/promises";
import { EventLog } from "../src/core/event-log.ts";
import { ContextManager } from "../src/core/context-manager.ts";
import { runTurn } from "../src/core/loop.ts";
import { replayTrace } from "../src/core/replay.ts";
import { resumeSession } from "../src/core/resume.ts";
import type { EventEnvelope, StreamChunk, ToolResultBlock } from "../src/core/types.ts";
import type { GenerateRequest, ModelProvider } from "../src/provider/types.ts";
import { AutoGate } from "../src/permissions/gate.ts";
import { SubagentTool } from "../src/tools/agent.ts";
import type { Tool, ToolOutput } from "../src/tools/types.ts";
import { buildViewModel, summarizeResumeDeliveryIssues } from "../src/render/view-model.ts";
import { CliRenderer } from "../src/render/cli.ts";
import { HistoryStreamComponent, ToolResultOverlayComponent } from "../src/render/tui.ts";
import { createCredentialRedactor } from "../src/security/credentials.ts";

class ScriptedProvider implements ModelProvider {
  name = "mock";
  model = "mock-1";
  calls: GenerateRequest[] = [];
  constructor(private scripts: Array<StreamChunk[] | (() => never)>) {}
  async *stream(request: GenerateRequest): AsyncGenerator<StreamChunk> {
    this.calls.push(request);
    const next = this.scripts.shift();
    if (!next) throw new Error("ScriptedProvider: no script left");
    if (typeof next === "function") {
      next();
      return;
    }
    for (const chunk of next) yield chunk;
  }
}

function chunksText(text: string, reason: "end_turn" | "max_tokens" | "stop_sequence" = "end_turn", outputTokens = 20): StreamChunk[] {
  return [
    { type: "block-start", index: 0, blockType: "text" },
    { type: "text-delta", index: 0, text },
    { type: "block-end", index: 0 },
    { type: "usage", usage: { inputTokens: 100, outputTokens } },
    { type: "finish", reason },
  ];
}

function chunksTool(
  id: string,
  name: string,
  input: Record<string, unknown>,
  narration?: string,
): StreamChunk[] {
  const chunks: StreamChunk[] = [];
  let idx = 0;
  if (narration !== undefined) {
    chunks.push(
      { type: "block-start", index: idx, blockType: "text" },
      { type: "text-delta", index: idx, text: narration },
      { type: "block-end", index: idx },
    );
    idx += 1;
  }
  chunks.push(
    { type: "block-start", index: idx, blockType: "tool_use", id, name },
    { type: "tool-call-delta", index: idx, argumentsDelta: JSON.stringify(input) },
    { type: "block-end", index: idx },
    { type: "usage", usage: { inputTokens: 100, outputTokens: 30 } },
    { type: "finish", reason: "tool_use" },
  );
  return chunks;
}

function chunksThinkingOnlyMaxTokens(): StreamChunk[] {
  return [
    { type: "block-start", index: 0, blockType: "thinking" },
    { type: "block-end", index: 0 },
    { type: "usage", usage: { inputTokens: 500, outputTokens: 8192 } },
    { type: "finish", reason: "max_tokens" },
  ];
}

function dataOf(event: EventEnvelope | undefined): Record<string, unknown> {
  return (event?.data ?? {}) as Record<string, unknown>;
}

function createCountingTool(name: string): { tool: Tool; count: () => number } {
  let runs = 0;
  const tool: Tool = {
    name,
    description: "test side-effect tool",
    parameters: { type: "object", properties: { step: { type: "string" } } },
    async invoke(input: Record<string, unknown>): Promise<ToolOutput> {
      runs += 1;
      return { content: `SUB_TOOL_OUT_${String(input.step ?? runs)}` };
    },
  };
  return { tool, count: () => runs };
}

function extractToolResults(request: GenerateRequest): ToolResultBlock[] {
  const results: ToolResultBlock[] = [];
  for (const m of request.messages) {
    if (m.role !== "user" || typeof m.content === "string") continue;
    for (const block of m.content) {
      if (block.type === "tool_result") results.push(block);
    }
  }
  return results;
}

async function runParentChild(subScripts: Array<StreamChunk[] | (() => never)>, opts: {
  maxIterations?: number;
  signal?: AbortSignal;
  redactor?: ReturnType<typeof createCredentialRedactor>;
  onSubToolRun?: () => void;
} = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "mo-a2-"));
  const mainTrace = join(cwd, "traces", "main.jsonl");
  const mainLog = new EventLog(mainTrace, ...(opts.redactor ? [{ redactor: opts.redactor }] : []));
  mainLog.append("session/start", {
    sessionId: "main-a2",
    provider: "mock",
    model: "mock-1",
    cwd,
    mode: "repl",
    systemPrompt: "main prompt",
  });
  mainLog.append("user/message", { message: { role: "user", content: "delegate investigation" } });

  const parentProvider = new ScriptedProvider([
    chunksTool("P1", "agent", { task: "inspect repo and report findings" }),
    chunksText("Parent acknowledged."),
  ]);
  const subProvider = new ScriptedProvider(subScripts);
  const subToolBox = createCountingTool("probe");
  const wrappedSubTool: Tool = {
    ...subToolBox.tool,
    async invoke(input, ctx) {
      const res = await subToolBox.tool.invoke(input, ctx);
      opts.onSubToolRun?.();
      return res;
    },
  };

  const agentTool = new SubagentTool({
    cwd,
    sessionId: "main-a2",
    mainLog,
    provider: subProvider,
    gate: new AutoGate(),
    tools: [wrappedSubTool],
    compactAtTokens: Number.MAX_SAFE_INTEGER,
    ...(opts.maxIterations !== undefined ? { maxIterations: opts.maxIterations } : {}),
    ...(opts.redactor ? { redactor: opts.redactor } : {}),
  });

  const parentCm = new ContextManager(mainLog, {
    compactAtTokens: Number.MAX_SAFE_INTEGER,
    summarize: async () => "summary",
    ...(opts.redactor ? { redactor: opts.redactor } : {}),
  });

  const turnReason = await runTurn(
    {
      log: mainLog,
      contextManager: parentCm,
      provider: parentProvider,
      tools: [agentTool],
      gate: new AutoGate(),
      systemPrompt: "main prompt",
      ...(opts.redactor ? { redactor: opts.redactor } : {}),
    },
    opts.signal ?? new AbortController().signal,
  );

  return {
    cwd,
    mainTrace,
    mainLog,
    parentProvider,
    subProvider,
    subToolRuns: subToolBox.count(),
    turnReason,
    cleanup: () => rmSync(cwd, { recursive: true, force: true }),
  };
}

describe("Issue #6 / ADR-0011 子任务终止原因与实际交付契约", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("场景 1：正常返回非空正文（ID 配对、仅收到一次、不污染主上下文）", async () => {
    const run = await runParentChild([
      chunksTool("C1", "probe", { step: "1" }, "PROCESS_NARRATION_1"),
      chunksText("FINAL_REPORT: src/a.ts:12"),
    ]);
    try {
      const mainEvents = run.mainLog.persisted();
      const started = mainEvents.find((e) => e.type === "subagent/started");
      const ended = mainEvents.find((e) => e.type === "subagent/end");
      const results = mainEvents.filter((e) => e.type === "tool/result" && dataOf(e).callId === "P1");

      expect(dataOf(started).callId).toBe("P1");
      expect(dataOf(ended)).toMatchObject({
        callId: "P1",
        reason: "completed",
        terminalStopReason: "end_turn",
        delivery: "complete",
        summaryTruncated: false,
        modelCalls: 2,
      });
      expect(results).toHaveLength(1);
      expect(dataOf(results[0]).isError).toBe(false);
      expect(dataOf(results[0]).content).toBe("FINAL_REPORT: src/a.ts:12");

      // 父层下一轮请求：仅收到一次 P1 的 tool_result，无子工具输出
      expect(run.parentProvider.calls).toHaveLength(2);
      const nextReq = run.parentProvider.calls[1]!;
      const reqResults = extractToolResults(nextReq);
      expect(reqResults).toHaveLength(1);
      expect(reqResults[0]).toMatchObject({ toolUseId: "P1", isError: false, content: "FINAL_REPORT: src/a.ts:12" });
      expect(JSON.stringify(nextReq.messages)).not.toContain("SUB_TOOL_OUT_1");
      expect(run.subToolRuns).toBe(1);
      expect(replayTrace(run.mainTrace).ok).toBe(true);
    } finally {
      run.cleanup();
    }
  });

  it("场景 2a：max_tokens 截断且无正文（thinking-only 8192）→ 调度与交付一致，不泄漏旧过程文本，不重放工具", async () => {
    const run = await runParentChild([
      chunksTool("C1", "probe", { step: "1" }, "PROCESS_NARRATION_STEP_1"),
      chunksTool("C2", "probe", { step: "2" }, "PROCESS_NARRATION_STEP_2"),
      chunksThinkingOnlyMaxTokens(),
    ]);
    try {
      const mainEvents = run.mainLog.persisted();
      const started = mainEvents.find((e) => e.type === "subagent/started");
      const ended = mainEvents.find((e) => e.type === "subagent/end");
      const results = mainEvents.filter((e) => e.type === "tool/result" && dataOf(e).callId === "P1");

      expect(dataOf(started).callId).toBe("P1");
      expect(dataOf(ended)).toMatchObject({
        callId: "P1",
        reason: "completed",
        terminalStopReason: "max_tokens",
        delivery: "empty",
        modelCalls: 3,
      });
      // subagent/end 绝不夹带正文
      expect(dataOf(ended).text).toBeUndefined();

      expect(results).toHaveLength(1);
      expect(dataOf(results[0]).isError).toBe(true);
      const content = String(dataOf(results[0]).content);
      expect(content).toMatch(/^\[SUBAGENT_EMPTY stop_reason=max_tokens\]/);
      expect(content).not.toContain("PROCESS_NARRATION_");

      // 父层下一轮请求收到同一份诊断，且子工具未自动重放
      const nextResults = extractToolResults(run.parentProvider.calls[1]!);
      expect(nextResults).toHaveLength(1);
      expect(nextResults[0]!.isError).toBe(true);
      expect(nextResults[0]!.content).toBe(content);
      expect(run.subToolRuns).toBe(2);
      expect(replayTrace(run.mainTrace).ok).toBe(true);
    } finally {
      run.cleanup();
    }
  });

  it("场景 2b：max_tokens 截断但有部分正文 → delivery=partial、isError=true、带防盲目重跑前缀且保留部分正文", async () => {
    const run = await runParentChild([
      chunksTool("C1", "probe", { step: "1" }, "PROCESS_NARRATION_1"),
      chunksText("PARTIAL_FINDING: checked module A, continuing...", "max_tokens", 8192),
    ]);
    try {
      const mainEvents = run.mainLog.persisted();
      const ended = mainEvents.find((e) => e.type === "subagent/end");
      const result = mainEvents.find((e) => e.type === "tool/result" && dataOf(e).callId === "P1");

      expect(dataOf(ended)).toMatchObject({
        callId: "P1",
        reason: "completed",
        terminalStopReason: "max_tokens",
        delivery: "partial",
      });
      expect(dataOf(result).isError).toBe(true);
      const content = String(dataOf(result).content);
      expect(content).toMatch(/^\[SUBAGENT_PARTIAL stop_reason=max_tokens\]/);
      expect(content).toContain("Do NOT blindly re-run");
      expect(content).toContain("PARTIAL_FINDING: checked module A, continuing...");
      expect(content).not.toContain("PROCESS_NARRATION_1");
      expect(replayTrace(run.mainTrace).ok).toBe(true);
    } finally {
      run.cleanup();
    }
  });

  it("场景 2c：正常结束但超 16k 摘要裁剪 → delivery=complete 且 summaryTruncated=true，不误判为 max_tokens", async () => {
    const longAnswer = "A".repeat(18_000);
    const run = await runParentChild([chunksText(longAnswer, "end_turn", 4000)]);
    try {
      const mainEvents = run.mainLog.persisted();
      const ended = mainEvents.find((e) => e.type === "subagent/end");
      const result = mainEvents.find((e) => e.type === "tool/result" && dataOf(e).callId === "P1");

      expect(dataOf(ended)).toMatchObject({
        callId: "P1",
        reason: "completed",
        terminalStopReason: "end_turn",
        delivery: "complete",
        summaryTruncated: true,
      });
      expect(dataOf(result).isError).toBe(false);
      expect(String(dataOf(result).content)).toContain("summary truncated");
    } finally {
      run.cleanup();
    }
  });

  it("场景 3：正常停止但无正文（仅空白）→ delivery=empty 且 terminalStopReason=end_turn，与截断明确区分", async () => {
    const run = await runParentChild([
      chunksTool("C1", "probe", { step: "1" }, "PROCESS_NARRATION_1"),
      chunksText("   \n\t  ", "end_turn", 5),
    ]);
    try {
      const mainEvents = run.mainLog.persisted();
      const ended = mainEvents.find((e) => e.type === "subagent/end");
      const result = mainEvents.find((e) => e.type === "tool/result" && dataOf(e).callId === "P1");

      expect(dataOf(ended)).toMatchObject({
        callId: "P1",
        reason: "completed",
        terminalStopReason: "end_turn",
        delivery: "empty",
      });
      expect(dataOf(result).isError).toBe(true);
      const content = String(dataOf(result).content);
      expect(content).toMatch(/^\[SUBAGENT_EMPTY stop_reason=end_turn\]/);
      expect(content).not.toContain("max_tokens");
      expect(content).not.toContain("PROCESS_NARRATION_1");
    } finally {
      run.cleanup();
    }
  });

  it("场景 4a：provider 异常 / 迭代上限 / 运行中取消 → delivery=failed，绝不把上一轮过程文本回传父层", async () => {
    // 4a-1: provider 异常
    const errRun = await runParentChild([
      chunksTool("C1", "probe", { step: "1" }, "OLD_NARRATION_ERROR_CASE"),
      () => {
        throw new Error("upstream 502 boom");
      },
    ]);
    try {
      const ended = errRun.mainLog.persisted().find((e) => e.type === "subagent/end");
      const result = errRun.mainLog.persisted().find((e) => e.type === "tool/result" && dataOf(e).callId === "P1");
      expect(dataOf(ended)).toMatchObject({ callId: "P1", reason: "error", delivery: "failed" });
      expect(dataOf(result).isError).toBe(true);
      expect(String(dataOf(result).content)).toMatch(/^\[SUBAGENT_FAILED reason=error\]/);
      expect(String(dataOf(result).content)).not.toContain("OLD_NARRATION_ERROR_CASE");
    } finally {
      errRun.cleanup();
    }

    // 4a-2: max-iterations
    const iterRun = await runParentChild(
      [
        chunksTool("C1", "probe", { step: "1" }, "OLD_NARRATION_ITER_CASE"),
        chunksTool("C2", "probe", { step: "2" }, "NEVER_RUN"),
      ],
      { maxIterations: 1 },
    );
    try {
      const ended = iterRun.mainLog.persisted().find((e) => e.type === "subagent/end");
      const result = iterRun.mainLog.persisted().find((e) => e.type === "tool/result" && dataOf(e).callId === "P1");
      expect(dataOf(ended)).toMatchObject({ callId: "P1", reason: "max-iterations", delivery: "failed" });
      expect(dataOf(result).isError).toBe(true);
      expect(String(dataOf(result).content)).toMatch(/^\[SUBAGENT_FAILED reason=max-iterations\]/);
      expect(String(dataOf(result).content)).not.toContain("OLD_NARRATION_ITER_CASE");
    } finally {
      iterRun.cleanup();
    }

    // 4a-3: 运行中取消（第一轮工具执行后取消）
    const ac = new AbortController();
    const abortRun = await runParentChild(
      [
        chunksTool("C1", "probe", { step: "1" }, "OLD_NARRATION_ABORT_CASE"),
        chunksText("SHOULD_NOT_RUN"),
      ],
      { signal: ac.signal, onSubToolRun: () => ac.abort() },
    );
    try {
      const ended = abortRun.mainLog.persisted().find((e) => e.type === "subagent/end");
      const result = abortRun.mainLog.persisted().find((e) => e.type === "tool/result" && dataOf(e).callId === "P1");
      expect(abortRun.turnReason).toBe("aborted");
      expect(dataOf(ended)).toMatchObject({ callId: "P1", reason: "aborted", delivery: "failed" });
      expect(dataOf(result).isError).toBe(true);
      expect(String(dataOf(result).content)).toMatch(/^\[SUBAGENT_FAILED reason=aborted\]/);
      expect(String(dataOf(result).content)).not.toContain("OLD_NARRATION_ABORT_CASE");
    } finally {
      abortRun.cleanup();
    }
  });

  it("场景 4b：stopReason=tool_use 但无工具块（协议异常）→ delivery=failed 且 terminalStopReason=tool_use", async () => {
    const run = await runParentChild([
      [
        { type: "block-start", index: 0, blockType: "text" },
        { type: "text-delta", index: 0, text: "claiming tool call without block" },
        { type: "block-end", index: 0 },
        { type: "usage", usage: { inputTokens: 10, outputTokens: 10 } },
        { type: "finish", reason: "tool_use" },
      ],
    ]);
    try {
      const ended = run.mainLog.persisted().find((e) => e.type === "subagent/end");
      const result = run.mainLog.persisted().find((e) => e.type === "tool/result" && dataOf(e).callId === "P1");
      expect(dataOf(ended)).toMatchObject({
        callId: "P1",
        reason: "completed",
        terminalStopReason: "tool_use",
        delivery: "failed",
      });
      expect(dataOf(result).isError).toBe(true);
      expect(String(dataOf(result).content)).toMatch(/^\[SUBAGENT_FAILED stop_reason=tool_use\]/);
    } finally {
      run.cleanup();
    }
  });

  it("场景 4c：subagent/end(delivery=complete) 已落盘但 tool/result 前进程中断 → resume 仍合成 unknown", () => {
    const log = new EventLog(null);
    log.append("session/start", {
      sessionId: "s-crash",
      provider: "mock",
      model: "mock-1",
      cwd: "/tmp",
      mode: "repl",
      systemPrompt: "sys",
    });
    log.append("user/message", { message: { role: "user", content: "run subagent" } });
    log.append("assistant/message", {
      message: {
        role: "assistant",
        content: [{ type: "tool_use", id: "P-crash", name: "agent", input: { task: "t" } }],
      },
      usage: { inputTokens: 10, outputTokens: 10 },
      stopReason: "tool_use",
      sourceEventSeqs: [],
    });
    log.append("tool/started", { callId: "P-crash", toolName: "agent", input: { task: "t" } });
    log.append("subagent/started", { callId: "P-crash", prompt: "t", subTracePath: "/tmp/sub.jsonl", model: "mock-1", tools: [] });
    log.append("subagent/end", {
      callId: "P-crash",
      reason: "completed",
      terminalStopReason: "end_turn",
      delivery: "complete",
      modelCalls: 1,
      inputTokens: 10,
      outputTokens: 10,
    });

    const outcome = resumeSession(log, { reason: "resume" });
    expect(outcome.unknownResults).toEqual(["P-crash"]);
    const vm = buildViewModel(log.persisted());
    const call = vm.toolCalls.find((c) => c.callId === "P-crash");
    // origin=unknown 优先级高于 subagent/end.delivery=complete
    expect(call?.status).toBe("unknown");
  });

  it("展示一致性：partial 展示为 ⚠、empty 区分 max_tokens/end_turn、主会话截断可见提示", () => {
    const events: EventEnvelope[] = [
      {
        type: "session/start",
        seq: 1,
        time: "2027-01-01T00:00:01Z",
        data: { sessionId: "s-ui", provider: "mock", model: "mock-1", cwd: "/tmp", mode: "repl", systemPrompt: "sys" },
      },
      { type: "user/message", seq: 2, time: "2027-01-01T00:00:02Z", data: { message: { role: "user", content: "go" } } },
      {
        type: "assistant/message",
        seq: 3,
        time: "2027-01-01T00:00:03Z",
        data: {
          message: { role: "assistant", content: [{ type: "tool_use", id: "P-part", name: "agent", input: { task: "t" } }] },
          usage: { inputTokens: 10, outputTokens: 10 },
          stopReason: "tool_use",
          sourceEventSeqs: [],
        },
      },
      { type: "tool/started", seq: 4, time: "2027-01-01T00:00:04Z", data: { callId: "P-part", toolName: "agent", input: { task: "t" } } },
      {
        type: "subagent/started",
        seq: 5,
        time: "2027-01-01T00:00:05Z",
        data: { callId: "P-part", prompt: "t", subTracePath: "/tmp/sub.jsonl", model: "mock-1", tools: ["grep"] },
      },
      {
        type: "subagent/end",
        seq: 6,
        time: "2027-01-01T00:00:06Z",
        data: {
          callId: "P-part",
          reason: "completed",
          terminalStopReason: "max_tokens",
          delivery: "partial",
          modelCalls: 2,
          inputTokens: 100,
          outputTokens: 8192,
        },
      },
      {
        type: "tool/result",
        seq: 7,
        time: "2027-01-01T00:00:07Z",
        data: {
          callId: "P-part",
          toolName: "agent",
          content: "[SUBAGENT_PARTIAL stop_reason=max_tokens]\npartial body",
          isError: true,
          durationMs: 50,
          origin: "executed",
        },
      },
      // 主会话最终回复也遇到 max_tokens 截断
      {
        type: "assistant/message",
        seq: 8,
        time: "2027-01-01T00:00:08Z",
        data: {
          message: { role: "assistant", content: [{ type: "text", text: "main partial reply" }] },
          usage: { inputTokens: 100, outputTokens: 8192 },
          stopReason: "max_tokens",
          sourceEventSeqs: [],
        },
      },
      { type: "turn/end", seq: 9, time: "2027-01-01T00:00:09Z", data: { reason: "completed" } },
    ];

    const vm = buildViewModel(events);
    const call = vm.toolCalls.find((c) => c.callId === "P-part");
    expect(call?.status).toBe("partial");
    expect(call?.delivery).toBe("partial");
    expect(call?.terminalStopReason).toBe("max_tokens");

    // CLI 渲染检查
    const cliWrites: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation(((chunk: string) => {
      cliWrites.push(chunk);
      return true;
    }) as typeof process.stdout.write);
    const cli = new CliRenderer(new EventEmitter() as unknown as Interface);
    cli.render(vm);
    const cliOut = cliWrites.join("");
    expect(cliOut).toContain("⚠");
    expect(cliOut).toContain("max_tokens");
    expect(cliOut).not.toContain("◇ 子 agent 结束（completed");
    expect(cliOut).toContain("输出上限");

    // TUI 历史与 Ctrl+O 详情检查
    const history = new HistoryStreamComponent();
    for (const entry of vm.entries) history.appendEntry(entry);
    const tuiText = history.render(100).join("\n");
    expect(tuiText).toContain("⚠");
    expect(tuiText).toContain("max_tokens");
    expect(tuiText).not.toContain("↳ 子 agent 结束：completed");
    expect(tuiText).toContain("输出上限");

    const overlay = new ToolResultOverlayComponent({ onClose: () => {} });
    overlay.update(vm.toolCalls);
    expect(overlay.open()).toBe(true);
    expect(overlay.render(100).join("\n")).toContain("⚠");
  });

  it("主会话单独截断展示（无子任务干扰）：CLI 与 TUI 均独立输出主回合截断提示", () => {
    const events: EventEnvelope[] = [
      {
        type: "session/start",
        seq: 1,
        time: "2027-01-01T00:00:01Z",
        data: { sessionId: "s-main-only", provider: "mock", model: "mock-1", cwd: "/tmp", mode: "repl", systemPrompt: "sys" },
      },
      { type: "user/message", seq: 2, time: "2027-01-01T00:00:02Z", data: { message: { role: "user", content: "write long doc" } } },
      {
        type: "assistant/message",
        seq: 3,
        time: "2027-01-01T00:00:03Z",
        data: {
          message: { role: "assistant", content: [{ type: "text", text: "main partial only" }] },
          usage: { inputTokens: 100, outputTokens: 8192 },
          stopReason: "max_tokens",
          sourceEventSeqs: [],
        },
      },
      { type: "turn/end", seq: 4, time: "2027-01-01T00:00:04Z", data: { reason: "completed" } },
    ];

    const vm = buildViewModel(events);
    const cliWrites: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation(((chunk: string) => {
      cliWrites.push(chunk);
      return true;
    }) as typeof process.stdout.write);
    const cli = new CliRenderer(new EventEmitter() as unknown as Interface);
    cli.render(vm);
    expect(cliWrites.join("")).toContain("⚠ 本回合达到输出上限（max_tokens）");

    const history = new HistoryStreamComponent();
    for (const entry of vm.entries) history.appendEntry(entry);
    expect(history.render(120).join("\n")).toContain("⚠ 本回合达到输出上限（max_tokens）");
  });

  it("凭证安全与脱敏边界：已知凭证跨越 8000 字符切点的超长 partial 正文，主子日志与父层下轮请求均无整段或半截残留", async () => {
    const fakeSecret = "FAKE_A2_SECRET_SPLIT_9988776655";
    const leftHalf = fakeSecret.slice(0, 12);
    const rightHalf = fakeSecret.slice(12);
    const redactor = createCredentialRedactor({ explicitValues: [fakeSecret] });
    // 构造精确跨越 16k truncateMiddle（头 8000 / 尾 8000）切点的超长正文
    const longPartial = `${"X".repeat(7990)}${fakeSecret}${"Y".repeat(9000)}`;
    const run = await runParentChild(
      [chunksText(longPartial, "max_tokens", 8192)],
      { redactor },
    );
    try {
      const mainJson = JSON.stringify(run.mainLog.persisted());
      const nextReqJson = JSON.stringify(run.parentProvider.calls[1]!.messages);
      for (const payload of [mainJson, nextReqJson]) {
        expect(payload).not.toContain(fakeSecret);
        expect(payload).not.toContain(leftHalf);
        expect(payload).not.toContain(rightHalf);
        expect(payload).toContain("[REDACTED]");
        expect(payload).toContain("summary truncated");
      }
      const ended = run.mainLog.persisted().find((e) => e.type === "subagent/end");
      expect(dataOf(ended)).toMatchObject({ delivery: "partial", summaryTruncated: true });
      expect(JSON.stringify(ended)).not.toContain("XXXX");
    } finally {
      run.cleanup();
    }
  });

  it("审查回归 #3：provider 错误体回显子工具输出时不透传父上下文，且陈旧压缩错误不串入后续取消/超迭代", async () => {
    // 3a: provider 错误体回显 SUB_TOOL_OUT_1
    const echoRun = await runParentChild([
      chunksTool("C1", "probe", { step: "1" }, "NARRATION_ECHO"),
      () => {
        throw new Error("API 400: invalid tool_result: SUB_TOOL_OUT_1");
      },
    ]);
    try {
      const result = echoRun.mainLog.persisted().find((e) => e.type === "tool/result" && dataOf(e).callId === "P1");
      const content = String(dataOf(result).content);
      expect(content).toMatch(/^\[SUBAGENT_FAILED reason=error\]/);
      expect(content).toContain("HTTP 400");
      expect(content).not.toContain("SUB_TOOL_OUT_1");
      expect(content).not.toContain("invalid tool_result");
      const nextReqJson = JSON.stringify(echoRun.parentProvider.calls[1]!.messages);
      expect(nextReqJson).not.toContain("SUB_TOOL_OUT_1");
    } finally {
      echoRun.cleanup();
    }

    // 3b: 子流早先有可恢复的 compaction 错误，后续以 max-iterations 退出时不得夹带该陈旧错误
    const { summarizeSubagentLog } = await import("../src/core/delivery.ts");
    const subEvents: EventEnvelope[] = [
      { type: "agent/error", seq: 1, time: "2027-01-01T00:00:01Z", data: { stage: "compaction", message: "STALE_COMPACTION_ERROR" } },
      {
        type: "assistant/message",
        seq: 2,
        time: "2027-01-01T00:00:02Z",
        data: {
          message: { role: "assistant", content: [{ type: "tool_use", id: "C1", name: "probe", input: {} }] },
          usage: { inputTokens: 10, outputTokens: 10 },
          stopReason: "tool_use",
          sourceEventSeqs: [],
        },
      },
    ];
    const summaryAbort = summarizeSubagentLog(subEvents, "aborted");
    expect(summaryAbort.terminalError).toBeUndefined();
    const summaryErr = summarizeSubagentLog(subEvents, "error");
    expect(summaryErr.terminalError).toBeUndefined();
  });

  it("审查回归 #1/#2：replay 拒绝子任务错配到 bash、重复 started、缺 started、以及窗口关闭后仍缺 tool/result", () => {
    const dir = mkdtempSync(join(tmpdir(), "mo-a2-replay-strict-"));
    try {
      // 1a. subagent/end 错配到 bash(B1)，同时 ViewModel 不得把子任务元数据挂到 bash 上
      const misPath = join(dir, "mismatch.jsonl");
      const misLog = new EventLog(misPath);
      misLog.append("session/start", { sessionId: "s-mis", provider: "m", model: "m", cwd: dir, mode: "repl", systemPrompt: "sys" });
      misLog.append("user/message", { message: { role: "user", content: "hi" } });
      misLog.append("assistant/message", {
        message: {
          role: "assistant",
          content: [
            { type: "tool_use", id: "P1", name: "agent", input: { task: "t" } },
            { type: "tool_use", id: "B1", name: "bash", input: { command: "ls" } },
          ],
        },
        usage: { inputTokens: 1, outputTokens: 1 },
        stopReason: "tool_use",
        sourceEventSeqs: [],
      });
      misLog.append("tool/started", { callId: "P1", toolName: "agent", input: { task: "t" } });
      misLog.append("subagent/started", { callId: "P1", prompt: "t", subTracePath: "/tmp/s.jsonl", model: "m", tools: [] });
      misLog.append("tool/result", { callId: "P1", toolName: "agent", content: "ok", isError: false, durationMs: 1, origin: "executed" });
      misLog.append("tool/started", { callId: "B1", toolName: "bash", input: { command: "ls" } });
      misLog.append("subagent/end", { callId: "B1", reason: "completed", terminalStopReason: "end_turn", delivery: "complete", modelCalls: 1, inputTokens: 1, outputTokens: 1 });
      misLog.append("tool/result", { callId: "B1", toolName: "bash", content: "ok", isError: false, durationMs: 1, origin: "executed" });
      expect(replayTrace(misPath).ok).toBe(false);
      const misVm = buildViewModel(misLog.persisted());
      expect(misVm.toolCalls.find((c) => c.callId === "B1")?.delivery).toBeUndefined();

      // 1b. 重复 subagent/started
      const dupStartPath = join(dir, "dup-start.jsonl");
      const dupStartLog = new EventLog(dupStartPath);
      dupStartLog.append("session/start", { sessionId: "s-ds", provider: "m", model: "m", cwd: dir, mode: "repl", systemPrompt: "sys" });
      dupStartLog.append("user/message", { message: { role: "user", content: "hi" } });
      dupStartLog.append("assistant/message", {
        message: { role: "assistant", content: [{ type: "tool_use", id: "P1", name: "agent", input: { task: "t" } }] },
        usage: { inputTokens: 1, outputTokens: 1 },
        stopReason: "tool_use",
        sourceEventSeqs: [],
      });
      dupStartLog.append("subagent/started", { callId: "P1", prompt: "t", subTracePath: "/tmp/s1.jsonl", model: "m", tools: [] });
      dupStartLog.append("subagent/started", { callId: "P1", prompt: "t", subTracePath: "/tmp/s2.jsonl", model: "m", tools: [] });
      dupStartLog.append("subagent/end", { callId: "P1", reason: "completed", terminalStopReason: "end_turn", delivery: "complete", modelCalls: 1, inputTokens: 1, outputTokens: 1 });
      dupStartLog.append("tool/result", { callId: "P1", toolName: "agent", content: "ok", isError: false, durationMs: 1, origin: "executed" });
      expect(replayTrace(dupStartPath).ok).toBe(false);

      // 2a. subagent/end 后已经落盘 turn/end 但缺失 tool/result → 窗口已关闭，replay 必须失败
      const closedPath = join(dir, "closed-window.jsonl");
      const closedLog = new EventLog(closedPath);
      closedLog.append("session/start", { sessionId: "s-cw", provider: "m", model: "m", cwd: dir, mode: "repl", systemPrompt: "sys" });
      closedLog.append("user/message", { message: { role: "user", content: "hi" } });
      closedLog.append("assistant/message", {
        message: { role: "assistant", content: [{ type: "tool_use", id: "P1", name: "agent", input: { task: "t" } }] },
        usage: { inputTokens: 1, outputTokens: 1 },
        stopReason: "tool_use",
        sourceEventSeqs: [],
      });
      closedLog.append("tool/started", { callId: "P1", toolName: "agent", input: { task: "t" } });
      closedLog.append("subagent/started", { callId: "P1", prompt: "t", subTracePath: "/tmp/s.jsonl", model: "m", tools: [] });
      closedLog.append("subagent/end", { callId: "P1", reason: "completed", terminalStopReason: "end_turn", delivery: "complete", modelCalls: 1, inputTokens: 1, outputTokens: 1 });
      closedLog.append("turn/end", { reason: "aborted" });
      expect(replayTrace(closedPath).ok).toBe(false);
      // 即使对该坏流执行 resumeSession 补出 origin=unknown，窗口关闭在前，replay 仍必须拒绝
      resumeSession(closedLog, { reason: "resume" });
      expect(replayTrace(closedPath).ok).toBe(false);

      // 2b. 真正处于流尾部的 kill -9 开放窗口（无 turn/end、无后续事件），恢复前及恢复合成 unknown 后均合法通过
      const tailCrashPath = join(dir, "tail-crash.jsonl");
      const tailCrashLog = new EventLog(tailCrashPath);
      tailCrashLog.append("session/start", { sessionId: "s-tc", provider: "m", model: "m", cwd: dir, mode: "repl", systemPrompt: "sys" });
      tailCrashLog.append("user/message", { message: { role: "user", content: "hi" } });
      tailCrashLog.append("assistant/message", {
        message: { role: "assistant", content: [{ type: "tool_use", id: "P1", name: "agent", input: { task: "t" } }] },
        usage: { inputTokens: 1, outputTokens: 1 },
        stopReason: "tool_use",
        sourceEventSeqs: [],
      });
      tailCrashLog.append("tool/started", { callId: "P1", toolName: "agent", input: { task: "t" } });
      tailCrashLog.append("subagent/started", { callId: "P1", prompt: "t", subTracePath: "/tmp/s.jsonl", model: "m", tools: [] });
      tailCrashLog.append("subagent/end", { callId: "P1", reason: "completed", terminalStopReason: "end_turn", delivery: "complete", modelCalls: 1, inputTokens: 1, outputTokens: 1 });
      expect(replayTrace(tailCrashPath).ok).toBe(true);
      resumeSession(tailCrashLog, { reason: "resume" });
      expect(replayTrace(tailCrashPath).ok).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("审查回归 #4/#5：fork 在 subagent/end 处优先提示 unknown 核查副作用；同轮先败后成不遮蔽前置异常", () => {
    // 4. fork 在 subagent/end(delivery=empty, end_turn) 处 → 合成 origin=unknown，横幅不得给出重派建议
    const forkLog = new EventLog(null);
    forkLog.append("session/start", { sessionId: "s-fork", provider: "m", model: "m", cwd: "/tmp", mode: "repl", systemPrompt: "sys" });
    forkLog.append("user/message", { message: { role: "user", content: "do work" } });
    forkLog.append("assistant/message", {
      message: { role: "assistant", content: [{ type: "tool_use", id: "P-unk", name: "agent", input: { task: "t" } }] },
      usage: { inputTokens: 1, outputTokens: 1 },
      stopReason: "tool_use",
      sourceEventSeqs: [],
    });
    forkLog.append("tool/started", { callId: "P-unk", toolName: "agent", input: { task: "t" } });
    forkLog.append("subagent/started", { callId: "P-unk", prompt: "t", subTracePath: "/tmp/s.jsonl", model: "m", tools: ["bash"] });
    forkLog.append("subagent/end", { callId: "P-unk", reason: "completed", terminalStopReason: "end_turn", delivery: "empty", modelCalls: 2, inputTokens: 10, outputTokens: 10 });
    const forkOutcome = resumeSession(forkLog, { reason: "fork" });
    expect(forkOutcome.unknownResults).toEqual(["P-unk"]);
    const forkBanner = summarizeResumeDeliveryIssues(forkLog.persisted()).join("\n");
    expect(forkBanner).toContain("P-unk");
    expect(forkBanner).toContain("结果未知");
    expect(forkBanner).toContain("核查");
    expect(forkBanner).not.toContain("可明确要求输出最终报告后重派");

    // 5. 同轮先 P-empty 后 P-ok：最后一个 complete 不得遮蔽前面的异常
    const orderEvents: EventEnvelope[] = [
      { type: "session/start", seq: 1, time: "2027-01-01T00:00:01Z", data: { sessionId: "s-ord", provider: "m", model: "m", cwd: "/tmp", mode: "repl", systemPrompt: "sys" } },
      { type: "user/message", seq: 2, time: "2027-01-01T00:00:02Z", data: { message: { role: "user", content: "two tasks" } } },
      {
        type: "assistant/message",
        seq: 3,
        time: "2027-01-01T00:00:03Z",
        data: {
          message: {
            role: "assistant",
            content: [
              { type: "tool_use", id: "P-empty", name: "agent", input: { task: "t1" } },
              { type: "tool_use", id: "P-ok", name: "agent", input: { task: "t2" } },
            ],
          },
          usage: { inputTokens: 1, outputTokens: 1 },
          stopReason: "tool_use",
          sourceEventSeqs: [],
        },
      },
      { type: "tool/started", seq: 4, time: "2027-01-01T00:00:04Z", data: { callId: "P-empty", toolName: "agent", input: { task: "t1" } } },
      { type: "subagent/end", seq: 5, time: "2027-01-01T00:00:05Z", data: { callId: "P-empty", reason: "completed", terminalStopReason: "max_tokens", delivery: "empty", modelCalls: 2, inputTokens: 10, outputTokens: 8192 } },
      { type: "tool/result", seq: 6, time: "2027-01-01T00:00:06Z", data: { callId: "P-empty", toolName: "agent", content: "[SUBAGENT_EMPTY stop_reason=max_tokens]", isError: true, durationMs: 10, origin: "executed" } },
      { type: "tool/started", seq: 7, time: "2027-01-01T00:00:07Z", data: { callId: "P-ok", toolName: "agent", input: { task: "t2" } } },
      { type: "subagent/end", seq: 8, time: "2027-01-01T00:00:08Z", data: { callId: "P-ok", reason: "completed", terminalStopReason: "end_turn", delivery: "complete", modelCalls: 1, inputTokens: 10, outputTokens: 10 } },
      { type: "tool/result", seq: 9, time: "2027-01-01T00:00:09Z", data: { callId: "P-ok", toolName: "agent", content: "ok", isError: false, durationMs: 10, origin: "executed" } },
      { type: "assistant/message", seq: 10, time: "2027-01-01T00:00:10Z", data: { message: { role: "assistant", content: "done" }, usage: { inputTokens: 1, outputTokens: 1 }, stopReason: "end_turn", sourceEventSeqs: [] } },
      { type: "turn/end", seq: 11, time: "2027-01-01T00:00:11Z", data: { reason: "completed" } },
    ];
    const orderLines = summarizeResumeDeliveryIssues(orderEvents);
    expect(orderLines.some((l) => l.includes("P-empty") && l.includes("max_tokens"))).toBe(true);
  });

  it("replay 校验：拒绝同一 callId 重复 tool/result 与新式 delivery/isError 矛盾，兼容旧 v1 trace", () => {
    const dir = mkdtempSync(join(tmpdir(), "mo-a2-replay-"));
    try {
      // 1. 重复 tool/result
      const dupPath = join(dir, "dup.jsonl");
      const dupLog = new EventLog(dupPath);
      dupLog.append("session/start", { sessionId: "s1", provider: "m", model: "m", cwd: dir, mode: "repl", systemPrompt: "sys" });
      dupLog.append("user/message", { message: { role: "user", content: "hi" } });
      dupLog.append("assistant/message", {
        message: { role: "assistant", content: [{ type: "tool_use", id: "P1", name: "agent", input: { task: "t" } }] },
        usage: { inputTokens: 1, outputTokens: 1 },
        stopReason: "tool_use",
        sourceEventSeqs: [],
      });
      dupLog.append("subagent/started", { callId: "P1", prompt: "t", subTracePath: "/tmp/s.jsonl", model: "m", tools: [] });
      dupLog.append("subagent/end", { callId: "P1", reason: "completed", terminalStopReason: "end_turn", delivery: "complete", modelCalls: 1, inputTokens: 1, outputTokens: 1 });
      dupLog.append("tool/result", { callId: "P1", toolName: "agent", content: "ok1", isError: false, durationMs: 1, origin: "executed" });
      dupLog.append("tool/result", { callId: "P1", toolName: "agent", content: "ok2", isError: false, durationMs: 1, origin: "executed" });
      expect(replayTrace(dupPath).ok).toBe(false);

      // 2. delivery=partial 却 isError=false 的契约矛盾
      const badPath = join(dir, "bad.jsonl");
      const badLog = new EventLog(badPath);
      badLog.append("session/start", { sessionId: "s2", provider: "m", model: "m", cwd: dir, mode: "repl", systemPrompt: "sys" });
      badLog.append("user/message", { message: { role: "user", content: "hi" } });
      badLog.append("assistant/message", {
        message: { role: "assistant", content: [{ type: "tool_use", id: "P2", name: "agent", input: { task: "t" } }] },
        usage: { inputTokens: 1, outputTokens: 1 },
        stopReason: "tool_use",
        sourceEventSeqs: [],
      });
      badLog.append("subagent/started", { callId: "P2", prompt: "t", subTracePath: "/tmp/s.jsonl", model: "m", tools: [] });
      badLog.append("subagent/end", { callId: "P2", reason: "completed", terminalStopReason: "max_tokens", delivery: "partial", modelCalls: 1, inputTokens: 1, outputTokens: 1 });
      badLog.append("tool/result", { callId: "P2", toolName: "agent", content: "partial", isError: false, durationMs: 1, origin: "executed" });
      expect(replayTrace(badPath).ok).toBe(false);

      // 3. 旧 v1 trace（无 callId、无 delivery）仍然通过
      const legacyPath = join(dir, "legacy.jsonl");
      const legacyLog = new EventLog(legacyPath);
      legacyLog.append("session/start", { sessionId: "s3", provider: "m", model: "m", cwd: dir, mode: "repl", systemPrompt: "sys" });
      legacyLog.append("user/message", { message: { role: "user", content: "hi" } });
      legacyLog.append("assistant/message", {
        message: { role: "assistant", content: [{ type: "tool_use", id: "P3", name: "agent", input: { task: "t" } }] },
        usage: { inputTokens: 1, outputTokens: 1 },
        stopReason: "tool_use",
        sourceEventSeqs: [],
      });
      legacyLog.append("subagent/started", { prompt: "t", subTracePath: "/tmp/s.jsonl", model: "m", tools: [] });
      legacyLog.append("subagent/end", { reason: "completed", modelCalls: 1, inputTokens: 1, outputTokens: 1 });
      legacyLog.append("tool/result", { callId: "P3", toolName: "agent", content: "The subagent finished without a text answer", isError: true, durationMs: 1, origin: "executed" });
      expect(replayTrace(legacyPath).ok).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("行式恢复横幅与多调用关联隔离：精确区分同一轮内多个 agent 调用并保留旧 v1 兼容", () => {
    const events: EventEnvelope[] = [
      {
        type: "session/start",
        seq: 1,
        time: "2027-01-01T00:00:01Z",
        data: { sessionId: "s-multi", provider: "mock", model: "mock-1", cwd: "/tmp", mode: "repl", systemPrompt: "sys" },
      },
      { type: "user/message", seq: 2, time: "2027-01-01T00:00:02Z", data: { message: { role: "user", content: "check two" } } },
      {
        type: "assistant/message",
        seq: 3,
        time: "2027-01-01T00:00:03Z",
        data: {
          message: {
            role: "assistant",
            content: [
              { type: "tool_use", id: "P-ok", name: "agent", input: { task: "t1" } },
              { type: "tool_use", id: "P-empty", name: "agent", input: { task: "t2" } },
            ],
          },
          usage: { inputTokens: 10, outputTokens: 10 },
          stopReason: "tool_use",
          sourceEventSeqs: [],
        },
      },
      { type: "tool/started", seq: 4, time: "2027-01-01T00:00:04Z", data: { callId: "P-ok", toolName: "agent", input: { task: "t1" } } },
      { type: "subagent/end", seq: 5, time: "2027-01-01T00:00:05Z", data: { callId: "P-ok", reason: "completed", terminalStopReason: "end_turn", delivery: "complete", summaryTruncated: false, modelCalls: 1, inputTokens: 10, outputTokens: 10 } },
      { type: "tool/result", seq: 6, time: "2027-01-01T00:00:06Z", data: { callId: "P-ok", toolName: "agent", content: "done 1", isError: false, durationMs: 10, origin: "executed" } },
      { type: "tool/started", seq: 7, time: "2027-01-01T00:00:07Z", data: { callId: "P-empty", toolName: "agent", input: { task: "t2" } } },
      { type: "subagent/end", seq: 8, time: "2027-01-01T00:00:08Z", data: { callId: "P-empty", reason: "completed", terminalStopReason: "max_tokens", delivery: "empty", modelCalls: 2, inputTokens: 20, outputTokens: 8192 } },
      { type: "tool/result", seq: 9, time: "2027-01-01T00:00:09Z", data: { callId: "P-empty", toolName: "agent", content: "[SUBAGENT_EMPTY stop_reason=max_tokens]\n...", isError: true, durationMs: 20, origin: "executed" } },
      {
        type: "assistant/message",
        seq: 10,
        time: "2027-01-01T00:00:10Z",
        data: {
          message: { role: "assistant", content: [] },
          usage: { inputTokens: 30, outputTokens: 8192 },
          stopReason: "max_tokens",
          sourceEventSeqs: [],
        },
      },
      { type: "turn/end", seq: 11, time: "2027-01-01T00:00:11Z", data: { reason: "completed" } },
    ];

    const vm = buildViewModel(events);
    expect(vm.toolCalls.find((c) => c.callId === "P-ok")).toMatchObject({ status: "succeeded", delivery: "complete" });
    expect(vm.toolCalls.find((c) => c.callId === "P-empty")).toMatchObject({
      status: "failed",
      delivery: "empty",
      terminalStopReason: "max_tokens",
    });

    const bannerLines = summarizeResumeDeliveryIssues(events);
    expect(bannerLines.some((l) => l.includes("max_tokens") && l.includes("未生成正文"))).toBe(true);
    expect(bannerLines.some((l) => l.includes("本回合达到输出上限"))).toBe(true);

    // 旧 v1 事件缺少 callId / delivery 时不臆测状态、不强行按邻接关联
    const legacyEvents: EventEnvelope[] = [
      {
        type: "assistant/message",
        seq: 1,
        time: "2026-09-01T00:00:01Z",
        data: {
          message: { role: "assistant", content: [{ type: "tool_use", id: "L1", name: "agent", input: { task: "old" } }] },
          usage: { inputTokens: 1, outputTokens: 1 },
          stopReason: "tool_use",
          sourceEventSeqs: [],
        },
      },
      { type: "subagent/end", seq: 2, time: "2026-09-01T00:00:02Z", data: { reason: "completed", modelCalls: 1, inputTokens: 1, outputTokens: 1 } },
      { type: "tool/result", seq: 3, time: "2026-09-01T00:00:03Z", data: { callId: "L1", toolName: "agent", content: "old err", isError: true, durationMs: 1 } },
    ];
    const legacyVm = buildViewModel(legacyEvents);
    const legacyCall = legacyVm.toolCalls.find((c) => c.callId === "L1");
    expect(legacyCall?.status).toBe("failed");
    expect(legacyCall?.delivery).toBeUndefined();
    expect(summarizeResumeDeliveryIssues(legacyEvents)).toEqual([]);
  });
});
