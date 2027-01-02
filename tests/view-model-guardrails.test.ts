/**
 * B1（Issue #7）三层等价性与行为护栏测试：
 * 1. 纯投影：覆盖中文流式、权限、工具、子任务交付、压缩、中途取消/报错无最终消息，逐前缀对比与快照隔离；
 * 2. 渲染消费：补齐实时 chunk → assistant/message 交接、ADR-0009 恢复、不输出 tool-call-delta 与中途取消衔接；
 * 3. 前端生命周期：-p 同步刷新与退出码、TUI 流式中断与退出无残留输出。
 */
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { Interface } from "node:readline/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Editor, TuiMainScreen, type Terminal } from "@earendil-works/pi-tui";
import { EventLog } from "../src/core/event-log.ts";
import type { EventEnvelope, StreamChunk } from "../src/core/types.ts";
import { LineFrontend } from "../src/frontend/line.ts";
import { TuiFrontend } from "../src/frontend/tui.ts";
import { CliRenderer } from "../src/render/cli.ts";
import { TuiRenderer } from "../src/render/tui.ts";
import type { Renderer } from "../src/render/types.ts";
import { ViewModelStore } from "../src/render/view-model-store.ts";
import { buildViewModel, summarizeResumeDeliveryIssues, type ViewModel } from "../src/render/view-model.ts";

const ev = (type: string, data: unknown, seq: number): EventEnvelope => ({ type, seq, time: "", data });
const chunk = (seq: number, data: StreamChunk): EventEnvelope => ev("assistant/chunk", data, seq);
const noopRenderer: Renderer = { prime() {}, render() {}, ask: async () => false };
const fakeRl = (): Interface => new EventEmitter() as unknown as Interface;

class FakeTerminal implements Terminal {
  columns = 80; rows = 24; started = false; stopped = false; writes: string[] = [];
  private onInput?: (data: string) => void;
  start(onInput: (data: string) => void): void { this.onInput = onInput; this.started = true; this.stopped = false; }
  stop(): void { delete this.onInput; this.stopped = true; }
  async drainInput(): Promise<void> {}
  write(data: string): void { this.writes.push(data); }
  input(data: string): void { this.onInput?.(data); }
  get kittyProtocolActive(): boolean { return false; }
  moveBy(): void {} hideCursor(): void {} showCursor(): void {} clearLine(): void {}
  clearFromCursor(): void {} clearScreen(): void {} setTitle(): void {} setProgress(): void {}
}

function makeTuiRenderer(terminal = new FakeTerminal()): TuiRenderer {
  const tui = new TuiMainScreen(terminal);
  const editor = new Editor(tui, {
    borderColor: (t) => t,
    selectList: { selectedPrefix: (t) => t, selectedText: (t) => t, description: (t) => t, scrollInfo: (t) => t, noMatch: (t) => t },
  });
  return new TuiRenderer({ tui, editor });
}

function makeComprehensiveStream(): EventEnvelope[] {
  return [
    ev("session/start", { sessionId: "s-guard", provider: "p", model: "m", cwd: "/tmp", mode: "repl", systemPrompt: "sys" }, 1),
    ev("user/message", { message: { role: "user", content: "检查中文流式与子任务" } }, 2),
    chunk(3, { type: "block-start", index: 0, blockType: "text" }),
    chunk(4, { type: "text-delta", index: 0, text: "先看" }),
    chunk(5, { type: "text-delta", index: 0, text: "配置。" }),
    chunk(6, { type: "block-start", index: 1, blockType: "tool_use", id: "call-agent", name: "agent" }),
    chunk(7, { type: "tool-call-delta", index: 1, argumentsDelta: "{\"secret\":\"DO_NOT_SHOW\"}" }),
    ev("assistant/message", {
      message: { role: "assistant", content: [{ type: "text", text: "先看配置。" }, { type: "tool_use", id: "call-agent", name: "agent", input: { task: "scan" } }] },
      usage: { inputTokens: 100, outputTokens: 20 }, stopReason: "tool_use", sourceEventSeqs: [3, 4, 5, 6, 7],
    }, 8),
    ev("permission/request", { callId: "call-agent", toolName: "agent", inputPreview: "{\"task\":\"scan\"}" }, 9),
    ev("permission/decision", { callId: "call-agent", decision: "allow", auto: false, source: "user" }, 10),
    ev("tool/started", { callId: "call-agent", toolName: "agent", input: { task: "scan" } }, 11),
    ev("subagent/started", { callId: "call-agent", prompt: "scan", subTracePath: "/tmp/sub.jsonl", model: "m", tools: ["read"] }, 12),
    ev("subagent/end", { callId: "call-agent", reason: "completed", delivery: "partial", terminalStopReason: "max_tokens", summaryTruncated: true, modelCalls: 2, inputTokens: 40, outputTokens: 15 }, 13),
    ev("tool/result", { callId: "call-agent", toolName: "agent", content: "部分结论", isError: true, durationMs: 30, origin: "executed" }, 14),
    ev("compaction/start", { trigger: "token-limit", inputTokens: 180, threshold: 200, estimatedTokens: 190 }, 15),
    ev("compaction/end", { summary: "摘要", cutSeq: 14, droppedMessages: 2, keptMessages: 1 }, 16),
    chunk(17, { type: "text-delta", index: 0, text: "已截断答复" }),
    ev("assistant/message", {
      message: { role: "assistant", content: "已截断答复" },
      usage: { inputTokens: 50, outputTokens: 10 }, stopReason: "max_tokens", sourceEventSeqs: [17],
    }, 18),
    ev("turn/end", { reason: "completed" }, 19),
    // 第二轮：流式输出后中途取消（无 assistant/message）
    ev("user/message", { message: { role: "user", content: "继续分析" } }, 20),
    chunk(21, { type: "text-delta", index: 0, text: "中途部分正文" }),
    ev("turn/end", { reason: "aborted" }, 22),
    // 第三轮：流式输出后 provider 报错（无 assistant/message）
    ev("user/message", { message: { role: "user", content: "重试" } }, 23),
    chunk(24, { type: "text-delta", index: 0, text: "报错前文本" }),
    ev("agent/error", { stage: "provider", message: "timeout" }, 25),
    ev("turn/end", { reason: "error" }, 26),
  ];
}

function stableProjection(vm: ViewModel) {
  return {
    session: vm.session,
    messages: vm.messages,
    toolCalls: vm.toolCalls,
    permissions: vm.permissions,
    tokenUsage: vm.tokenUsage,
    compaction: vm.compaction,
    nonChunkEntries: vm.entries.filter((e) => e.kind !== "assistant-chunk"),
  };
}

describe("B1 护栏 · Layer 1：纯投影逐前缀等价与快照隔离", () => {
  it("每个事件前缀的状态与 buildViewModel 一致且满足独立黄金预期", () => {
    const stream = makeComprehensiveStream();
    const store = new ViewModelStore(noopRenderer);
    for (let i = 0; i < stream.length; i++) {
      store.append(stream[i]!);
      expect(stableProjection(store.snapshot())).toEqual(stableProjection(buildViewModel(stream.slice(0, i + 1))));
    }
    const finalVm = store.snapshot();
    expect(finalVm.tokenUsage).toEqual({
      main: { inputTokens: 150, outputTokens: 30 },
      subagent: { inputTokens: 40, outputTokens: 15 },
      total: { inputTokens: 190, outputTokens: 45 },
    });
    expect(finalVm.toolCalls[0]).toMatchObject({ callId: "call-agent", status: "partial", permissionStatus: "allowed", delivery: "partial" });
    expect(finalVm.compaction).toMatchObject({ phase: "completed", waterline: 0.95, droppedMessages: 2, keptMessages: 1 });
    expect(summarizeResumeDeliveryIssues(stream.slice(0, 19).filter((e) => e.type !== "assistant/chunk")).length).toBeGreaterThanOrEqual(2);
  });

  it("保留旧 snapshot 后继续 append 不污染旧快照状态", () => {
    const store = new ViewModelStore(noopRenderer);
    store.append(ev("permission/request", { callId: "c1", toolName: "bash", inputPreview: "ls" }, 1));
    store.append(ev("tool/started", { callId: "c1", toolName: "bash", input: { command: "ls" } }, 2));
    const before = store.snapshot();
    store.append(ev("permission/decision", { callId: "c1", decision: "allow", auto: false, source: "user" }, 3));
    store.append(ev("tool/result", { callId: "c1", toolName: "bash", content: "ok", isError: false, durationMs: 4, origin: "executed" }, 4));
    expect(before.permissions[0]?.status).toBe("pending");
    expect(before.toolCalls[0]?.status).toBe("running");
    expect(store.snapshot().permissions[0]?.status).toBe("allowed");
    expect(store.snapshot().toolCalls[0]?.status).toBe("succeeded");
  });

  it("消息完成、中途取消与报错收尾后释放已结束 chunk，并兼容未实现 renderDelta 的旧渲染器", () => {
    const deltaCalls: number[] = [];
    const renderCalls: number[] = [];
    const deltaRenderer: Renderer = {
      prime() {},
      render() { renderCalls.push(1); },
      renderDelta(d) { deltaCalls.push(d.entries.length); },
      ask: async () => false,
    };
    const store = new ViewModelStore(deltaRenderer);
    store.append(chunk(1, { type: "text-delta", index: 0, text: "在途" }));
    expect(store.retainedChunkCount).toBe(1);
    expect(store.snapshot().entries.filter((e) => e.kind === "assistant-chunk")).toHaveLength(1);
    store.append(ev("assistant/message", {
      message: { role: "assistant", content: "在途" },
      usage: { inputTokens: 1, outputTokens: 1 }, stopReason: "end_turn", sourceEventSeqs: [1],
    }, 2));
    expect(store.retainedChunkCount).toBe(0);
    expect(store.snapshot().entries.filter((e) => e.kind === "assistant-chunk")).toHaveLength(0);
    expect(store.snapshot().messages[0]?.streamed).toBe(true);
    // 折叠后的 snapshot 直接交给全新 TuiRenderer.prime() 也不漏正文且不重复
    const freshTui = makeTuiRenderer();
    const collapsedSnap = store.snapshot();
    freshTui.prime(collapsedSnap);
    freshTui.render(collapsedSnap);
    expect(freshTui.history.render(80).join("\n").match(/在途/g)).toHaveLength(1);
    // 中途取消后释放
    store.append(chunk(3, { type: "text-delta", index: 0, text: "中断前" }));
    expect(store.retainedChunkCount).toBe(1);
    store.append(ev("turn/end", { reason: "aborted" }, 4));
    expect(store.retainedChunkCount).toBe(0);
    expect(store.snapshot().entries.filter((e) => e.kind === "assistant-chunk")).toHaveLength(0);
    // 报错后释放
    store.append(chunk(5, { type: "text-delta", index: 0, text: "报错前" }));
    expect(store.retainedChunkCount).toBe(1);
    store.append(ev("agent/error", { stage: "provider", message: "boom" }, 6));
    expect(store.retainedChunkCount).toBe(0);
    expect(store.snapshot().entries.filter((e) => e.kind === "assistant-chunk")).toHaveLength(0);
    expect(deltaCalls.length).toBe(6);
    expect(renderCalls.length).toBe(0);

    // 未实现 renderDelta 的旧 Renderer 自动回退 render(snapshot())
    const legacySnaps: ViewModel[] = [];
    const legacyStore = new ViewModelStore({ prime() {}, render(vm) { legacySnaps.push(vm); }, ask: async () => false });
    legacyStore.append(chunk(1, { type: "text-delta", index: 0, text: "兼容" }));
    expect(legacySnaps).toHaveLength(1);
    expect(legacySnaps[0]!.entries.some((e) => e.kind === "assistant-chunk")).toBe(true);
  });
});

describe("B1 护栏 · Layer 2：双 Renderer 实时交接、恢复与中途取消", () => {
  afterEach(() => vi.restoreAllMocks());

  it("CliRenderer：prime 不重放旧历史，实时 chunk→最终消息不重复，不打印 tool-call-delta，取消/报错后可续接", () => {
    const stream = makeComprehensiveStream();
    const persisted = stream.slice(0, 2); // session/start + user/message
    const writes: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation(((s: string) => { writes.push(s); return true; }) as typeof process.stdout.write);

    const store = new ViewModelStore(new CliRenderer(fakeRl()), persisted);
    expect(writes).toEqual([]);
    for (const e of stream.slice(2)) store.append(e);
    const out = writes.join("");

    expect(out.match(/先看配置。/g)).toHaveLength(1);
    expect(out.match(/已截断答复/g)).toHaveLength(1);
    expect(out).not.toContain("DO_NOT_SHOW");
    expect(out).toContain("中途部分正文");
    expect(out).toContain("— turn 结束：aborted");
    expect(out).toContain("报错前文本");
    expect(out).toContain("[error·provider] timeout");
  });

  it("TuiRenderer：prime 重建历史，实时 chunk→最终消息不重复，中途取消/报错后新回合不粘连", () => {
    const stream = makeComprehensiveStream();
    const renderer = makeTuiRenderer();
    const store = new ViewModelStore(renderer, stream.slice(0, 2));
    for (const e of stream.slice(2)) store.append(e);
    const text = renderer.history.render(100).join("\n");

    expect(text).toContain("你 › 检查中文流式与子任务");
    expect(text.match(/先看配置。/g)).toHaveLength(1);
    expect(text.match(/已截断答复/g)).toHaveLength(1);
    expect(text).not.toContain("DO_NOT_SHOW");
    expect(text).toContain("mo › 中途部分正文");
    expect(text).toContain("— turn 结束：aborted");
    expect(text).toContain("mo › 报错前文本");
    expect(text).toContain("[error·provider] timeout");
  });
});

describe("B1 护栏 · Layer 3：前端生命周期（print 同步顺序与 TUI 中止退出）", () => {
  afterEach(() => vi.restoreAllMocks());

  it("LineFrontend -p 模式在流式输出后同步落出正文且严格早于 trace 收尾，退出码不变", async () => {
    const timeline: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation(((s: string) => { timeline.push(`stdout:${s}`); return true; }) as typeof process.stdout.write);
    const output = new PassThrough();
    output.on("data", (b: Buffer) => timeline.push(`footer:${b.toString()}`));
    const log = new EventLog(null);
    const frontend = new LineFrontend({
      log, input: new PassThrough(), output,
      createRenderer: (rl) => new CliRenderer(rl),
      runTurn: async () => {
        const s1 = log.broadcast("assistant/chunk", { type: "text-delta", index: 0, text: "流式回答" }).seq;
        log.append("assistant/message", { message: { role: "assistant", content: "流式回答" }, usage: { inputTokens: 1, outputTokens: 1 }, stopReason: "end_turn", sourceEventSeqs: [s1] });
        log.append("turn/end", { reason: "completed" });
        return "completed";
      },
    });
    await expect(frontend.run({ mode: "print", prompt: "hi", model: "m", presetName: "min", traceFile: "t.jsonl" })).resolves.toBe(0);
    const bodyIdx = timeline.findIndex((item) => item.includes("stdout:流式回答"));
    const footerIdx = timeline.findIndex((item) => item.includes("footer:") && item.includes("turn: completed"));
    expect(bodyIdx).toBeGreaterThanOrEqual(0);
    expect(footerIdx).toBeGreaterThan(bodyIdx);
    expect(timeline.filter((item) => item.startsWith("stdout:")).join("").match(/流式回答/g)).toHaveLength(1);
  });

  it("TuiFrontend 流式期间 Ctrl-C 立即触发 AbortSignal 且退出并等待一个绘制周期后不再写入终端", async () => {
    const terminal = new FakeTerminal();
    const log = new EventLog(null);
    let signal: AbortSignal | undefined;
    const frontend = new TuiFrontend({
      log, createTerminal: () => terminal, stdin: { isTTY: true }, stdout: { isTTY: true },
      runTurn: async (_t, s) => {
        signal = s;
        log.broadcast("assistant/chunk", { type: "text-delta", index: 0, text: "输出中" });
        return await new Promise<"aborted">((resolve) => s.addEventListener("abort", () => { log.append("turn/end", { reason: "aborted" }); resolve("aborted"); }, { once: true }));
      },
    });
    const running = frontend.run({ model: "m", presetName: "std", traceFile: "t.jsonl" });
    await vi.waitFor(() => expect(terminal.started).toBe(true));
    terminal.input("开始");
    terminal.input("\r");
    await vi.waitFor(() => expect(signal).toBeDefined());
    terminal.input("\x03");
    await vi.waitFor(() => expect(signal?.aborted).toBe(true));
    await new Promise((r) => setImmediate(r));
    terminal.input("/exit");
    terminal.input("\r");
    await expect(running).resolves.toBe(0);
    const writesAfterStop = terminal.writes.length;
    log.broadcast("assistant/chunk", { type: "text-delta", index: 0, text: "晚到片段" });
    await new Promise((r) => setTimeout(r, 25));
    expect(terminal.writes.length).toBe(writesAfterStop);
  });
});
