/**
 * Issue #6 / ADR-0011 端到端回归测试（Stack 2/4）：SubagentTool 交付契约。
 *
 * 覆盖 M8 A2 DoD 4 类场景（正常非空、max_tokens 有/无正文、正常空答、取消/异常/超迭代/协议异常）、
 * 禁止旧过程文本、16k 跨切点凭证脱敏与 provider 错误体防回显。
 */
import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventLog } from "../src/core/event-log.ts";
import { ContextManager } from "../src/core/context-manager.ts";
import { runTurn } from "../src/core/loop.ts";
import type { EventEnvelope, StreamChunk, ToolResultBlock } from "../src/core/types.ts";
import type { GenerateRequest, ModelProvider } from "../src/provider/types.ts";
import { AutoGate } from "../src/permissions/gate.ts";
import { SubagentTool } from "../src/tools/agent.ts";
import type { Tool, ToolOutput } from "../src/tools/types.ts";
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

function chunksText(
  text: string,
  reason: "end_turn" | "max_tokens" | "stop_sequence" | "tool_use" = "end_turn",
  outputTokens = 20,
): StreamChunk[] {
  return [
    { type: "block-start", index: 0, blockType: "text" },
    { type: "text-delta", index: 0, text },
    { type: "block-end", index: 0 },
    { type: "usage", usage: { inputTokens: 100, outputTokens } },
    { type: "finish", reason },
  ];
}

function chunksTool(id: string, name: string, input: Record<string, unknown>, narration?: string): StreamChunk[] {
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

async function runParentChild(
  subScripts: Array<StreamChunk[] | (() => never)>,
  opts: {
    maxIterations?: number;
    signal?: AbortSignal;
    redactor?: ReturnType<typeof createCredentialRedactor>;
    onSubToolRun?: () => void;
  } = {},
) {
  const cwd = mkdtempSync(join(tmpdir(), "mo-a2-sub-"));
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
  let subToolRuns = 0;
  const probeTool: Tool = {
    name: "probe",
    description: "test side-effect tool",
    parameters: { type: "object", properties: { step: { type: "string" } } },
    async invoke(input: Record<string, unknown>): Promise<ToolOutput> {
      subToolRuns += 1;
      opts.onSubToolRun?.();
      return { content: `SUB_TOOL_OUT_${String(input.step ?? subToolRuns)}` };
    },
  };

  const agentTool = new SubagentTool({
    cwd,
    sessionId: "main-a2",
    mainLog,
    provider: subProvider,
    gate: new AutoGate(),
    tools: [probeTool],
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
    mainLog,
    parentProvider,
    subToolRuns,
    turnReason,
    cleanup: () => rmSync(cwd, { recursive: true, force: true }),
  };
}

describe("SubagentTool 交付契约（ADR-0011 / Issue #6）", () => {
  it("场景 1：正常返回非空正文（ID 配对、仅收到一次、不污染主上下文）", async () => {
    const run = await runParentChild([
      chunksTool("C1", "probe", { step: "1" }, "PROCESS_NARRATION_1"),
      chunksText("FINAL_REPORT: src/a.ts:12"),
    ]);
    try {
      const events = run.mainLog.persisted();
      expect(dataOf(events.find((e) => e.type === "subagent/started")).callId).toBe("P1");
      expect(dataOf(events.find((e) => e.type === "subagent/end"))).toMatchObject({
        callId: "P1",
        reason: "completed",
        terminalStopReason: "end_turn",
        delivery: "complete",
        summaryTruncated: false,
        modelCalls: 2,
      });
      const reqResults = extractToolResults(run.parentProvider.calls[1]!);
      expect(reqResults).toEqual([{ type: "tool_result", toolUseId: "P1", isError: false, content: "FINAL_REPORT: src/a.ts:12" }]);
      expect(JSON.stringify(run.parentProvider.calls[1]!.messages)).not.toContain("SUB_TOOL_OUT_1");
      expect(run.subToolRuns).toBe(1);
    } finally {
      run.cleanup();
    }
  });

  it("场景 2a/2b/2c：max_tokens 空答与部分正文、以及正常超 16k 摘要裁剪解耦", async () => {
    const emptyRun = await runParentChild([
      chunksTool("C1", "probe", { step: "1" }, "NARRATION_1"),
      chunksThinkingOnlyMaxTokens(),
    ]);
    try {
      const events = emptyRun.mainLog.persisted();
      const ended = events.find((e) => e.type === "subagent/end");
      const res = events.find((e) => e.type === "tool/result" && dataOf(e).callId === "P1");
      expect(dataOf(ended)).toMatchObject({ callId: "P1", reason: "completed", terminalStopReason: "max_tokens", delivery: "empty", modelCalls: 2 });
      expect(dataOf(ended).text).toBeUndefined();
      expect(dataOf(res).isError).toBe(true);
      expect(String(dataOf(res).content)).toMatch(/^\[SUBAGENT_EMPTY stop_reason=max_tokens\]/);
      expect(String(dataOf(res).content)).not.toContain("NARRATION_1");
      expect(emptyRun.subToolRuns).toBe(1);
    } finally {
      emptyRun.cleanup();
    }

    const partialRun = await runParentChild([
      chunksTool("C1", "probe", { step: "1" }, "NARRATION_2"),
      chunksText("PARTIAL_FINDING: module A", "max_tokens", 8192),
    ]);
    try {
      const events = partialRun.mainLog.persisted();
      expect(dataOf(events.find((e) => e.type === "subagent/end"))).toMatchObject({
        callId: "P1",
        terminalStopReason: "max_tokens",
        delivery: "partial",
      });
      const content = String(dataOf(events.find((e) => e.type === "tool/result" && dataOf(e).callId === "P1")).content);
      expect(content).toMatch(/^\[SUBAGENT_PARTIAL stop_reason=max_tokens\]/);
      expect(content).toContain("Do NOT blindly re-run");
      expect(content).toContain("PARTIAL_FINDING: module A");
      expect(content).not.toContain("NARRATION_2");
    } finally {
      partialRun.cleanup();
    }

    const longRun = await runParentChild([chunksText("A".repeat(18_000), "end_turn", 4000)]);
    try {
      const events = longRun.mainLog.persisted();
      expect(dataOf(events.find((e) => e.type === "subagent/end"))).toMatchObject({
        delivery: "complete",
        terminalStopReason: "end_turn",
        summaryTruncated: true,
      });
      const res = events.find((e) => e.type === "tool/result" && dataOf(e).callId === "P1");
      expect(dataOf(res).isError).toBe(false);
      expect(String(dataOf(res).content)).toContain("summary truncated");
    } finally {
      longRun.cleanup();
    }
  });

  it("场景 3/4b：正常停止空正文与 stopReason=tool_use 协议异常明确区分", async () => {
    const emptyEnd = await runParentChild([
      chunksTool("C1", "probe", { step: "1" }, "NARRATION_3"),
      chunksText("  \n\t ", "end_turn", 5),
    ]);
    try {
      const events = emptyEnd.mainLog.persisted();
      expect(dataOf(events.find((e) => e.type === "subagent/end"))).toMatchObject({
        reason: "completed",
        terminalStopReason: "end_turn",
        delivery: "empty",
      });
      const content = String(dataOf(events.find((e) => e.type === "tool/result" && dataOf(e).callId === "P1")).content);
      expect(content).toMatch(/^\[SUBAGENT_EMPTY stop_reason=end_turn\]/);
      expect(content).not.toContain("max_tokens");
    } finally {
      emptyEnd.cleanup();
    }

    const protoErr = await runParentChild([chunksText("claiming tool without block", "tool_use", 10)]);
    try {
      const events = protoErr.mainLog.persisted();
      expect(dataOf(events.find((e) => e.type === "subagent/end"))).toMatchObject({
        reason: "completed",
        terminalStopReason: "tool_use",
        delivery: "failed",
      });
      expect(String(dataOf(events.find((e) => e.type === "tool/result" && dataOf(e).callId === "P1")).content)).toMatch(
        /^\[SUBAGENT_FAILED stop_reason=tool_use\]/,
      );
    } finally {
      protoErr.cleanup();
    }
  });

  it("场景 4a：provider 异常（防回显子工具输出）、超迭代与运行中取消均不泄漏旧过程文本", async () => {
    const errRun = await runParentChild([
      chunksTool("C1", "probe", { step: "1" }, "OLD_NARRATION_ERR"),
      () => {
        throw new Error("API 400: invalid tool_result: SUB_TOOL_OUT_1");
      },
    ]);
    try {
      const events = errRun.mainLog.persisted();
      expect(dataOf(events.find((e) => e.type === "subagent/end"))).toMatchObject({ callId: "P1", reason: "error", delivery: "failed" });
      const content = String(dataOf(events.find((e) => e.type === "tool/result" && dataOf(e).callId === "P1")).content);
      expect(content).toMatch(/^\[SUBAGENT_FAILED reason=error\]/);
      expect(content).toContain("HTTP 400");
      expect(content).not.toContain("OLD_NARRATION_ERR");
      expect(content).not.toContain("SUB_TOOL_OUT_1");
      expect(JSON.stringify(errRun.parentProvider.calls[1]!.messages)).not.toContain("SUB_TOOL_OUT_1");
    } finally {
      errRun.cleanup();
    }

    const iterRun = await runParentChild(
      [
        chunksTool("C1", "probe", { step: "1" }, "OLD_NARRATION_ITER"),
        chunksTool("C2", "probe", { step: "2" }, "NEVER_RUN"),
      ],
      { maxIterations: 1 },
    );
    try {
      const events = iterRun.mainLog.persisted();
      expect(dataOf(events.find((e) => e.type === "subagent/end"))).toMatchObject({ callId: "P1", reason: "max-iterations", delivery: "failed" });
      const content = String(dataOf(events.find((e) => e.type === "tool/result" && dataOf(e).callId === "P1")).content);
      expect(content).toMatch(/^\[SUBAGENT_FAILED reason=max-iterations\]/);
      expect(content).not.toContain("OLD_NARRATION_ITER");
    } finally {
      iterRun.cleanup();
    }

    const ac = new AbortController();
    const abortRun = await runParentChild(
      [chunksTool("C1", "probe", { step: "1" }, "OLD_NARRATION_ABORT"), chunksText("NEVER")],
      { signal: ac.signal, onSubToolRun: () => ac.abort() },
    );
    try {
      const events = abortRun.mainLog.persisted();
      expect(abortRun.turnReason).toBe("aborted");
      expect(dataOf(events.find((e) => e.type === "subagent/end"))).toMatchObject({ callId: "P1", reason: "aborted", delivery: "failed" });
      const content = String(dataOf(events.find((e) => e.type === "tool/result" && dataOf(e).callId === "P1")).content);
      expect(content).toMatch(/^\[SUBAGENT_FAILED reason=aborted\]/);
      expect(content).not.toContain("OLD_NARRATION_ABORT");
    } finally {
      abortRun.cleanup();
    }
  });

  it("跨 16k 切点的超长 partial 正文先脱敏再裁剪，主子日志与父层下轮请求均无半截凭证残留", async () => {
    const fakeSecret = "FAKE_A2_SECRET_SPLIT_9988776655";
    const redactor = createCredentialRedactor({ explicitValues: [fakeSecret] });
    const longPartial = `${"X".repeat(7990)}${fakeSecret}${"Y".repeat(9000)}`;
    const run = await runParentChild([chunksText(longPartial, "max_tokens", 8192)], { redactor });
    try {
      const mainJson = JSON.stringify(run.mainLog.persisted());
      const nextReqJson = JSON.stringify(run.parentProvider.calls[1]!.messages);
      for (const payload of [mainJson, nextReqJson]) {
        expect(payload).not.toContain(fakeSecret);
        expect(payload).not.toContain(fakeSecret.slice(0, 12));
        expect(payload).not.toContain(fakeSecret.slice(12));
        expect(payload).toContain("[REDACTED]");
        expect(payload).toContain("summary truncated");
      }
      expect(dataOf(run.mainLog.persisted().find((e) => e.type === "subagent/end"))).toMatchObject({
        delivery: "partial",
        summaryTruncated: true,
      });
    } finally {
      run.cleanup();
    }
  });
});
