/**
 * ADR-0011 离线 replay 子任务交付契约校验测试（Stack 3/4）。
 *
 * 覆盖：agent 工具名配对、started/end 配对与 seq 顺序、防重复事件、delivery 与 isError 一致性、
 * 窗口关闭后缺失结果（含 resume 合成后仍拒绝）、真实尾部崩溃窗口（恢复前后均合法）与旧 v1 兼容。
 */
import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventLog } from "../src/core/event-log.ts";
import { replayTrace } from "../src/core/replay.ts";
import { resumeSession } from "../src/core/resume.ts";

function createBaseLog(dir: string, name: string, toolUses: Array<{ id: string; name: string; input: Record<string, unknown> }>) {
  const filePath = join(dir, `${name}.jsonl`);
  const log = new EventLog(filePath);
  log.append("session/start", { sessionId: `s-${name}`, provider: "m", model: "m", cwd: dir, mode: "repl", systemPrompt: "sys" });
  log.append("user/message", { message: { role: "user", content: "hi" } });
  log.append("assistant/message", {
    message: {
      role: "assistant",
      content: toolUses.map((u) => ({ type: "tool_use" as const, ...u })),
    },
    usage: { inputTokens: 1, outputTokens: 1 },
    stopReason: "tool_use",
    sourceEventSeqs: [],
  });
  return { filePath, log };
}

describe("replayTrace 子任务交付契约一致性（ADR-0011）", () => {
  it("合法的新式 complete / partial / empty 轨迹通过校验，旧 v1 trace 保持兼容", () => {
    const dir = mkdtempSync(join(tmpdir(), "mo-a2-replay-ok-"));
    try {
      const { filePath, log } = createBaseLog(dir, "valid", [
        { id: "P1", name: "agent", input: { task: "t1" } },
        { id: "P2", name: "agent", input: { task: "t2" } },
      ]);
      log.append("tool/started", { callId: "P1", toolName: "agent", input: { task: "t1" } });
      log.append("subagent/started", { callId: "P1", prompt: "t1", subTracePath: "/tmp/s1.jsonl", model: "m", tools: [] });
      log.append("subagent/end", { callId: "P1", reason: "completed", terminalStopReason: "end_turn", delivery: "complete", summaryTruncated: false, modelCalls: 1, inputTokens: 1, outputTokens: 1 });
      log.append("tool/result", { callId: "P1", toolName: "agent", content: "ok", isError: false, durationMs: 1, origin: "executed" });
      log.append("tool/started", { callId: "P2", toolName: "agent", input: { task: "t2" } });
      log.append("subagent/started", { callId: "P2", prompt: "t2", subTracePath: "/tmp/s2.jsonl", model: "m", tools: [] });
      log.append("subagent/end", { callId: "P2", reason: "completed", terminalStopReason: "max_tokens", delivery: "partial", summaryTruncated: false, modelCalls: 2, inputTokens: 1, outputTokens: 8192 });
      log.append("tool/result", { callId: "P2", toolName: "agent", content: "[SUBAGENT_PARTIAL stop_reason=max_tokens]\nhalf", isError: true, durationMs: 1, origin: "executed" });
      expect(replayTrace(filePath).ok).toBe(true);

      // 旧 v1 trace（无 callId / delivery）继续通过
      const legacy = createBaseLog(dir, "legacy", [{ id: "P3", name: "agent", input: { task: "t" } }]);
      legacy.log.append("subagent/started", { prompt: "t", subTracePath: "/tmp/s.jsonl", model: "m", tools: [] });
      legacy.log.append("subagent/end", { reason: "completed", modelCalls: 1, inputTokens: 1, outputTokens: 1 });
      legacy.log.append("tool/result", { callId: "P3", toolName: "agent", content: "legacy err", isError: true, durationMs: 1, origin: "executed" });
      expect(replayTrace(legacy.filePath).ok).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("拒绝错配到非 agent 工具、重复 started/end/result 以及 delivery 与 isError 矛盾", () => {
    const dir = mkdtempSync(join(tmpdir(), "mo-a2-replay-reject-"));
    try {
      // 1. subagent/end 错配到 bash
      const mis = createBaseLog(dir, "mismatch", [{ id: "B1", name: "bash", input: { command: "ls" } }]);
      mis.log.append("subagent/started", { callId: "B1", prompt: "t", subTracePath: "/tmp/s.jsonl", model: "m", tools: [] });
      mis.log.append("subagent/end", { callId: "B1", reason: "completed", terminalStopReason: "end_turn", delivery: "complete", modelCalls: 1, inputTokens: 1, outputTokens: 1 });
      mis.log.append("tool/result", { callId: "B1", toolName: "bash", content: "ok", isError: false, durationMs: 1, origin: "executed" });
      expect(replayTrace(mis.filePath).ok).toBe(false);

      // 2. 重复 subagent/started
      const dupStart = createBaseLog(dir, "dup-start", [{ id: "P1", name: "agent", input: { task: "t" } }]);
      dupStart.log.append("subagent/started", { callId: "P1", prompt: "t", subTracePath: "/tmp/s1.jsonl", model: "m", tools: [] });
      dupStart.log.append("subagent/started", { callId: "P1", prompt: "t", subTracePath: "/tmp/s2.jsonl", model: "m", tools: [] });
      dupStart.log.append("subagent/end", { callId: "P1", reason: "completed", terminalStopReason: "end_turn", delivery: "complete", modelCalls: 1, inputTokens: 1, outputTokens: 1 });
      dupStart.log.append("tool/result", { callId: "P1", toolName: "agent", content: "ok", isError: false, durationMs: 1, origin: "executed" });
      expect(replayTrace(dupStart.filePath).ok).toBe(false);

      // 3. 重复 tool/result
      const dupRes = createBaseLog(dir, "dup-res", [{ id: "P1", name: "agent", input: { task: "t" } }]);
      dupRes.log.append("subagent/started", { callId: "P1", prompt: "t", subTracePath: "/tmp/s.jsonl", model: "m", tools: [] });
      dupRes.log.append("subagent/end", { callId: "P1", reason: "completed", terminalStopReason: "end_turn", delivery: "complete", modelCalls: 1, inputTokens: 1, outputTokens: 1 });
      dupRes.log.append("tool/result", { callId: "P1", toolName: "agent", content: "ok1", isError: false, durationMs: 1, origin: "executed" });
      dupRes.log.append("tool/result", { callId: "P1", toolName: "agent", content: "ok2", isError: false, durationMs: 1, origin: "executed" });
      expect(replayTrace(dupRes.filePath).ok).toBe(false);

      // 4. delivery=partial 却 isError=false
      const badErr = createBaseLog(dir, "bad-err", [{ id: "P2", name: "agent", input: { task: "t" } }]);
      badErr.log.append("subagent/started", { callId: "P2", prompt: "t", subTracePath: "/tmp/s.jsonl", model: "m", tools: [] });
      badErr.log.append("subagent/end", { callId: "P2", reason: "completed", terminalStopReason: "max_tokens", delivery: "partial", modelCalls: 1, inputTokens: 1, outputTokens: 1 });
      badErr.log.append("tool/result", { callId: "P2", toolName: "agent", content: "partial", isError: false, durationMs: 1, origin: "executed" });
      expect(replayTrace(badErr.filePath).ok).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("区分窗口关闭坏流（即使 resume 后仍拒绝）与尾部真实崩溃窗口（恢复前后均合法）", () => {
    const dir = mkdtempSync(join(tmpdir(), "mo-a2-replay-window-"));
    try {
      // 1. subagent/end -> turn/end 缺失 tool/result：窗口已关闭，恢复合成 unknown 也不能掩盖坏流
      const closed = createBaseLog(dir, "closed-window", [{ id: "P1", name: "agent", input: { task: "t" } }]);
      closed.log.append("tool/started", { callId: "P1", toolName: "agent", input: { task: "t" } });
      closed.log.append("subagent/started", { callId: "P1", prompt: "t", subTracePath: "/tmp/s.jsonl", model: "m", tools: [] });
      closed.log.append("subagent/end", { callId: "P1", reason: "completed", terminalStopReason: "end_turn", delivery: "complete", modelCalls: 1, inputTokens: 1, outputTokens: 1 });
      closed.log.append("turn/end", { reason: "aborted" });
      expect(replayTrace(closed.filePath).ok).toBe(false);
      resumeSession(closed.log, { reason: "resume" });
      expect(replayTrace(closed.filePath).ok).toBe(false);

      // 2. 尾部真实 kill -9 开放窗口（无 turn/end、无后续事件）：恢复前后均合法
      const tail = createBaseLog(dir, "tail-crash", [{ id: "P1", name: "agent", input: { task: "t" } }]);
      tail.log.append("tool/started", { callId: "P1", toolName: "agent", input: { task: "t" } });
      tail.log.append("subagent/started", { callId: "P1", prompt: "t", subTracePath: "/tmp/s.jsonl", model: "m", tools: [] });
      tail.log.append("subagent/end", { callId: "P1", reason: "completed", terminalStopReason: "end_turn", delivery: "complete", modelCalls: 1, inputTokens: 1, outputTokens: 1 });
      expect(replayTrace(tail.filePath).ok).toBe(true);
      const outcome = resumeSession(tail.log, { reason: "resume" });
      expect(outcome.unknownResults).toEqual(["P1"]);
      expect(replayTrace(tail.filePath).ok).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
