/** M7 P3：resume / fork 打开即完整历史的事件同构回归。 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Terminal } from "@earendil-works/pi-tui";
import { EventLog } from "../src/core/event-log.ts";
import { forkToFile, resumeSession } from "../src/core/resume.ts";
import type { AssistantMessageData, EventEnvelope } from "../src/core/types.ts";
import { TuiFrontend } from "../src/frontend/tui.ts";
import { HistoryStreamComponent } from "../src/render/tui.ts";
import { buildViewModel } from "../src/render/view-model.ts";

class FakeTerminal implements Terminal {
  columns = 80;
  rows = 24;
  started = false;
  stopped = false;
  writes: string[] = [];
  private onInput?: (data: string) => void;
  private onResize?: () => void;

  start(onInput: (data: string) => void, onResize: () => void): void {
    this.onInput = onInput;
    this.onResize = onResize;
    this.started = true;
  }

  stop(): void {
    delete this.onInput;
    delete this.onResize;
    this.stopped = true;
  }

  async drainInput(): Promise<void> {}

  write(data: string): void {
    this.writes.push(data);
  }

  input(data: string): void {
    this.onInput?.(data);
  }

  resize(): void {
    this.onResize?.();
  }

  get kittyProtocolActive(): boolean {
    return false;
  }

  moveBy(): void {}
  hideCursor(): void {}
  showCursor(): void {}
  clearLine(): void {}
  clearFromCursor(): void {}
  clearScreen(): void {}
  setTitle(): void {}
  setProgress(): void {}
}

const startup = {
  model: "test-model",
  presetName: "standard",
  traceFile: "/tmp/mo/trace.jsonl",
  resumeBanner: "已恢复会话 s-orig",
};

function makeTraceEvents(tail: "resume" | "fork-after"): EventEnvelope[] {
  const events: EventEnvelope[] = [];
  const push = (type: string, data: unknown): void => {
    events.push({ type, seq: events.length + 1, time: `2026-09-06T00:00:00Z`, data });
  };

  push("session/start", {
    sessionId: "s-orig",
    provider: "p",
    model: "test-model",
    cwd: "/tmp",
    mode: "repl",
    systemPrompt: "ORIGINAL PROMPT",
  });
  push("user/message", { message: { role: "user", content: "跑一个长任务" } });
  push("assistant/message", {
    message: { role: "assistant", content: "我先读取文件并压缩上下文。" },
    usage: { inputTokens: 10, outputTokens: 5 },
    stopReason: "end_turn",
    sourceEventSeqs: [],
  } satisfies AssistantMessageData);
  push("permission/request", { callId: "call-1", toolName: "bash", inputPreview: "{\"command\":\"ls\"}" });
  push("permission/decision", { callId: "call-1", decision: "allow", auto: false, source: "user" });
  push("tool/started", { callId: "call-1", toolName: "bash", input: { command: "ls" } });
  push("tool/result", {
    callId: "call-1",
    toolName: "bash",
    content: "子 agent 摘要：修复了导入并补了测试。",
    isError: false,
    durationMs: 12,
    origin: "executed",
  });
  push("compaction/start", { trigger: "token-limit", inputTokens: 180, threshold: 200, estimatedTokens: 190 });
  push("compaction/end", { summary: "旧上下文摘要", cutSeq: 7, droppedMessages: 4, keptMessages: 2 });
  push("subagent/started", { prompt: "修复测试", subTracePath: "/tmp/sub.jsonl", model: "sub-model", tools: ["read"] });
  push("subagent/end", { reason: "completed", modelCalls: 2, inputTokens: 3, outputTokens: 4 });
  push("turn/end", { reason: "completed" });
  if (tail === "fork-after") push("user/message", { message: { role: "user", content: "切点后的新输入" } });
  return events;
}

function createFrontend(log: EventLog): TuiFrontend {
  return new TuiFrontend({
    log,
    runTurn: async () => "completed",
    createTerminal: () => new FakeTerminal(),
  });
}

describe("TUI resume / fork 历史重建", () => {
  it("resume 打开即呈现完整历史，启动横幅在恢复历史之前", () => {
    const log = new EventLog(null);
    for (const event of makeTraceEvents("resume")) log.append(event.type, event.data);
    resumeSession(log, { reason: "resume" });

    const frontend = createFrontend(log);
    frontend.renderer.configure(startup);
    const text = frontend.renderer.history.render(80).join("\n");
    const viewModel = buildViewModel(log.persisted());

    expect(text).toContain("mo 已启动");
    expect(text).toContain("已恢复会话 s-orig");
    expect(text).toContain("你 › 跑一个长任务");
    expect(text).toContain("mo › 我先读取文件并压缩上下文。");
    expect(text).toContain("⟐ 权限请求 bash");
    expect(text).toContain("⟐ 权限决策 allow");
    expect(text).toContain("✓ bash (12ms)");
    expect(text).toContain("⇩ 上下文压缩开始：水位 95%");
    expect(text).toContain("⇩ 上下文压缩完成：丢弃 4 条 / 保留 2 条");
    expect(text).toContain("↳ 子 agent 启动：sub-model");
    expect(text).toContain("↳ 子 agent 结束：completed");
    expect(text).toContain("resumed from the event log");
    expect(text.indexOf("mo 已启动")).toBeLessThan(text.indexOf("你 › 跑一个长任务"));

    // 同一事件数组重建的期望历史必须与前端 prime 结果一致，避免“只展示新事件”的隐性回退。
    const expected = new HistoryStreamComponent();
    for (const entry of viewModel.entries) expected.appendEntry(entry);
    expect(frontend.renderer.history.render(80).slice(3)).toEqual(expected.render(80));
  });

  it("fork 只重建切点前历史，不重放切点后事件", () => {
    const dir = mkdtempSync(join(tmpdir(), "mo-tui-fork-"));
    try {
      const source = join(dir, "source.jsonl");
      const sourceLog = new EventLog(source);
      for (const event of makeTraceEvents("fork-after")) sourceLog.append(event.type, event.data);

      const target = join(dir, "target.jsonl");
      forkToFile(source, target, 3);
      const log = new EventLog(target, { load: true });
      resumeSession(log, { reason: "fork", forkAtSeq: 3 });
      const frontend = createFrontend(log);
      frontend.renderer.configure({ ...startup, resumeBanner: "已分叉新会话" });

      const text = frontend.renderer.history.render(80).join("\n");
      expect(text).toContain("你 › 跑一个长任务");
      expect(text).toContain("mo › 我先读取文件并压缩上下文。");
      expect(text).not.toContain("切点后的新输入");
      expect(text).not.toContain("⇩ 上下文压缩");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
