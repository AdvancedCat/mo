/**
 * SubagentTool 的进程内端到端测试：真实 EventLog（主/子都落临时文件）、
 * ScriptedProvider 按脚本吐 chunk、真实 runTurn 回路。
 * 钉住的契约：子 trace 完整可独立成会话、调度事件入主流、摘要即最终文本、
 * abort 传导、异常路径下 subagent/end 不缺角。
 */
import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventLog } from "../src/core/event-log.ts";
import { SubagentTool } from "../src/tools/agent.ts";
import { GrepTool } from "../src/tools/grep.ts";
import { AutoGate } from "../src/permissions/gate.ts";
import type { StreamChunk } from "../src/core/types.ts";
import type { GenerateRequest, ModelProvider } from "../src/provider/types.ts";

class ScriptedProvider implements ModelProvider {
  name = "mock";
  model = "mock-1";
  calls: GenerateRequest[] = [];
  constructor(private scripts: StreamChunk[][]) {}
  async *stream(request: GenerateRequest): AsyncGenerator<StreamChunk> {
    this.calls.push(request);
    const script = this.scripts.shift();
    if (!script) throw new Error("ScriptedProvider: no script left");
    for (const chunk of script) yield chunk;
  }
}

function chunksForText(text: string): StreamChunk[] {
  return [
    { type: "block-start", index: 0, blockType: "text" },
    { type: "text-delta", index: 0, text },
    { type: "block-end", index: 0 },
    { type: "usage", usage: { inputTokens: 100, outputTokens: 20 } },
    { type: "finish", reason: "end_turn" },
  ];
}

function chunksForToolUse(id: string, name: string, input: Record<string, unknown>): StreamChunk[] {
  return [
    { type: "block-start", index: 0, blockType: "tool_use", id, name },
    { type: "tool-call-delta", index: 0, argumentsDelta: JSON.stringify(input) },
    { type: "block-end", index: 0 },
    { type: "usage", usage: { inputTokens: 100, outputTokens: 20 } },
    { type: "finish", reason: "tool_use" },
  ];
}

function readTrace(path: string): Array<{ type: string; data: Record<string, unknown> }> {
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { type: string; data: Record<string, unknown> });
}

/** persisted() 的事件 data 是 unknown——测试侧统一断言成可索引形状 */
function dataOf(event: { data: unknown }): Record<string, unknown> {
  return event.data as Record<string, unknown>;
}

function setup() {
  const cwd = mkdtempSync(join(tmpdir(), "mo-agent-"));
  const mainLog = new EventLog(join(cwd, "traces", "main.jsonl"));
  mainLog.append("session/start", { sessionId: "main", provider: "mock", model: "mock-1", cwd, mode: "repl", systemPrompt: "main prompt" });
  return { cwd, mainLog };
}

describe("SubagentTool", () => {
  it("端到端：子 trace 独立成会话、调度事件入主流、摘要即最终文本", async () => {
    const { cwd, mainLog } = setup();
    try {
      const provider = new ScriptedProvider([
        chunksForToolUse("c1", "grep", { pattern: "TODO" }),
        chunksForText("Found 2 TODOs: a.ts:1, b.ts:3."),
      ]);
      const tool = new SubagentTool({
        cwd,
        sessionId: "main",
        mainLog,
        provider,
        gate: new AutoGate(),
        tools: [new GrepTool({ cwd })],
        compactAtTokens: Number.MAX_SAFE_INTEGER,
      });

      const out = await tool.invoke({ task: "find all TODOs" });
      expect(out.isError).toBeUndefined();
      expect(out.content).toContain("Found 2 TODOs: a.ts:1, b.ts:3.");

      // 主流：subagent/started 与 subagent/end 配对，且记录子 trace 路径与用量
      const mainEvents = mainLog.persisted();
      const started = mainEvents.find((e) => e.type === "subagent/started");
      const ended = mainEvents.find((e) => e.type === "subagent/end");
      expect(dataOf(started!).prompt).toBe("find all TODOs");
      expect(dataOf(started!).tools).toEqual(["grep"]);
      expect(dataOf(ended!)).toMatchObject({ reason: "completed", modelCalls: 2, inputTokens: 200, outputTokens: 40 });

      // 子 trace：真实文件，首事件 session/start(mode=subagent)，含完整回路事件
      const subPath = dataOf(started!).subTracePath as string;
      expect(existsSync(subPath)).toBe(true);
      const subEvents = readTrace(subPath);
      expect(subEvents[0]?.type).toBe("session/start");
      expect(subEvents[0]?.data.mode).toBe("subagent");
      expect((subEvents[0]?.data.systemPrompt as string).length).toBeGreaterThan(0);
      expect(subEvents.some((e) => e.type === "user/message")).toBe(true);
      expect(subEvents.some((e) => e.type === "turn/start")).toBe(true);
      expect(subEvents.some((e) => e.type === "tool/started")).toBe(true);
      expect(subEvents.some((e) => e.type === "tool/result")).toBe(true);
      expect(subEvents.some((e) => e.type === "assistant/message")).toBe(true);
      expect(subEvents.at(-1)?.type).toBe("turn/end");
      // 主流不被子会话的 user/assistant 污染（上下文隔离）
      expect(mainEvents.filter((e) => e.type === "user/message")).toHaveLength(0);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("多次派发生成不同子 trace；文件名带主会话前缀", async () => {
    const { cwd, mainLog } = setup();
    try {
      const provider = new ScriptedProvider([chunksForText("r1"), chunksForText("r2")]);
      const tool = new SubagentTool({ cwd, sessionId: "main", mainLog, provider, gate: new AutoGate(), tools: [], compactAtTokens: Number.MAX_SAFE_INTEGER });
      await tool.invoke({ task: "t1" });
      await tool.invoke({ task: "t2" });
      const paths = mainLog
        .persisted()
        .filter((e) => e.type === "subagent/started")
        .map((e) => (dataOf(e).subTracePath as string).split("/").pop());
      expect(paths[0]).toMatch(/^main-sub1-/);
      expect(paths[1]).toMatch(/^main-sub2-/);
      expect(paths[0]).not.toBe(paths[1]);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("abort 传导：signal 已中止时子会话立即以 aborted 收场", async () => {
    const { cwd, mainLog } = setup();
    try {
      const provider = new ScriptedProvider([chunksForText("never")]);
      const tool = new SubagentTool({
        cwd, sessionId: "main", mainLog, provider, gate: new AutoGate(), tools: [], compactAtTokens: Number.MAX_SAFE_INTEGER,
      });
      const controller = new AbortController();
      controller.abort();
      const out = await tool.invoke({ task: "t" }, { signal: controller.signal });
      expect(out.isError).toBe(true);
      expect(out.content).toContain("aborted");
      const ended = mainLog.persisted().find((e) => e.type === "subagent/end");
      expect(dataOf(ended!).reason).toBe("aborted");
      // abort 路径下 provider 一次都不该被调用
      expect(provider.calls).toHaveLength(0);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("completed 但无文本答案 → isError 教重派", async () => {
    const { cwd, mainLog } = setup();
    try {
      const provider = new ScriptedProvider([
        chunksForToolUse("c1", "grep", { pattern: "x" }),
        // 第二跳直接结束且无文本块（异常但合法的流形状）
        [{ type: "usage", usage: { inputTokens: 1, outputTokens: 1 } }, { type: "finish", reason: "end_turn" }] as StreamChunk[],
      ]);
      const tool = new SubagentTool({
        cwd, sessionId: "main", mainLog, provider, gate: new AutoGate(), tools: [new GrepTool({ cwd })], compactAtTokens: Number.MAX_SAFE_INTEGER,
      });
      const out = await tool.invoke({ task: "t" });
      expect(out.isError).toBe(true);
      expect(out.content).toContain("without a text answer");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("maxIterations 传导：子回合按传入上限提前收场（catalog 从 preset.loop 注入，评审轮补钉）", async () => {
    const { cwd, mainLog } = setup();
    try {
      // 脚本永远给 tool_use：若上限不生效将耗尽脚本（no script left）；
      // 上限生效则第 1 次迭代后就以 max-iterations 结束
      const provider = new ScriptedProvider([
        chunksForToolUse("c1", "grep", { pattern: "x" }),
        chunksForToolUse("c2", "grep", { pattern: "y" }),
        chunksForToolUse("c3", "grep", { pattern: "z" }),
      ]);
      const tool = new SubagentTool({
        cwd, sessionId: "main", mainLog, provider, gate: new AutoGate(), tools: [new GrepTool({ cwd })],
        compactAtTokens: Number.MAX_SAFE_INTEGER, maxIterations: 1,
      });
      const out = await tool.invoke({ task: "t" });
      expect(provider.calls).toHaveLength(1); // 上限 1：模型只被调用一次
      const ended = mainLog.persisted().find((e) => e.type === "subagent/end");
      expect(dataOf(ended!).reason).toBe("max-iterations");
      // max-iterations 收场无文本答案 → isError 如实回喂主上下文
      expect(out.isError).toBe(true);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("空 task 报错且不动事件流", async () => {
    const { cwd, mainLog } = setup();
    try {
      const tool = new SubagentTool({
        cwd, sessionId: "main", mainLog, provider: new ScriptedProvider([]), gate: new AutoGate(), tools: [],
      });
      const out = await tool.invoke({ task: "  " });
      expect(out.isError).toBe(true);
      expect(mainLog.persisted().filter((e) => e.type.startsWith("subagent/"))).toHaveLength(0);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("子 trace 可被 --replay 校验器接受（独立完整会话）", async () => {
    const { cwd, mainLog } = setup();
    try {
      const provider = new ScriptedProvider([chunksForText("结论：X 在 src/a.ts:3。")]);
      const tool = new SubagentTool({
        cwd, sessionId: "main", mainLog, provider, gate: new AutoGate(), tools: [], compactAtTokens: Number.MAX_SAFE_INTEGER,
      });
      await tool.invoke({ task: "t" });
      const subPath = dataOf(mainLog.persisted().find((e) => e.type === "subagent/started")!).subTracePath as string;
      const { replayTrace } = await import("../src/core/replay.ts");
      const report = replayTrace(subPath);
      expect(report.ok).toBe(true);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
