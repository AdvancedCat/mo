/** M7 P2：TuiFrontend 输入循环与 Ctrl-C 三态的驱动器回归。 */
import { describe, expect, it, vi } from "vitest";
import { Editor, TuiMainScreen } from "@earendil-works/pi-tui";
import type { Terminal } from "@earendil-works/pi-tui";
import { EventLog } from "../src/core/event-log.ts";
import { TuiFrontend } from "../src/frontend/tui.ts";
import type { TurnRunner } from "../src/frontend/line.ts";
import { TuiRenderer } from "../src/render/tui.ts";
import { buildViewModel } from "../src/render/view-model.ts";
import type { EventEnvelope } from "../src/core/types.ts";

class FakeTerminal implements Terminal {
  started = false;
  stopped = false;
  drainCount = 0;
  lifecycle: string[] = [];
  writes: string[] = [];
  private onInput?: (data: string) => void;
  private onResize?: () => void;
  columns = 80;
  rows = 24;

  start(onInput: (data: string) => void, onResize: () => void): void {
    this.lifecycle.push("start");
    this.onInput = onInput;
    this.onResize = onResize;
    this.started = true;
    this.stopped = false;
  }

  stop(): void {
    this.lifecycle.push("stop");
    this.stopped = true;
    delete this.onInput;
    delete this.onResize;
  }

  async drainInput(): Promise<void> {
    this.drainCount += 1;
    this.lifecycle.push("drain");
  }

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
};

function setup(runTurn: TurnRunner) {
  const terminal = new FakeTerminal();
  const log = new EventLog(null);
  const frontend = new TuiFrontend({
    log,
    runTurn,
    createTerminal: () => terminal,
    stdin: { isTTY: true },
    stdout: { isTTY: true },
  });
  return { terminal, frontend, log };
}

describe("TuiFrontend", () => {
  it("Editor 提交驱动回合，/exit 退出并恢复终端", async () => {
    const seen: string[] = [];
    const { terminal, frontend } = setup(async (text) => {
      seen.push(text);
      return "completed";
    });
    const running = frontend.run(startup);
    await vi.waitFor(() => expect(terminal.started).toBe(true));

    terminal.input("你");
    terminal.input("好");
    terminal.input("\r");
    await vi.waitFor(() => expect(seen).toEqual(["你好"]));

    terminal.input("/exit");
    terminal.input("\r");
    await expect(running).resolves.toBe(0);
    expect(terminal.stopped).toBe(true);
  });

  it("Ctrl-O 展开最近工具结果，Esc 收起且不改动历史行", async () => {
    const { terminal, frontend, log } = setup(async () => "completed");
    const running = frontend.run(startup);
    await vi.waitFor(() => expect(terminal.started).toBe(true));

    log.append("tool/result", {
      callId: "call-1",
      toolName: "bash",
      content: Array.from({ length: 30 }, (_, i) => `结果第${i + 1}行`).join("\n"),
      isError: false,
      durationMs: 12,
      origin: "executed",
    });
    await vi.waitFor(() => expect(terminal.started).toBe(true));
    terminal.input("\x0f");
    await vi.waitFor(() => expect(frontend.renderer.toolResultActive).toBe(true));
    const historyBeforeClose = frontend.renderer.history.render(80).join("\n");

    terminal.input("\x1b[6~");
    await new Promise((resolve) => setImmediate(resolve));
    expect(frontend.renderer.toolResultOverlay.render(60).join("\n")).toContain("结果第");

    terminal.input("\x1b");
    await vi.waitFor(() => expect(frontend.renderer.toolResultActive).toBe(false));
    expect(frontend.renderer.history.render(80).join("\n")).toBe(historyBeforeClose);

    terminal.input("/exit");
    terminal.input("\r");
    await expect(running).resolves.toBe(0);
  });

  it("最终退出前先吸收晚到输入，再恢复终端回显", async () => {
    const { terminal, frontend } = setup(async () => "completed");
    const running = frontend.run(startup);
    await vi.waitFor(() => expect(terminal.started).toBe(true));

    terminal.input("/exit");
    terminal.input("\r");
    await expect(running).resolves.toBe(0);

    expect(terminal.drainCount).toBe(1);
    expect(terminal.lifecycle.filter((item) => item !== "start")).toEqual(["drain", "stop"]);
  });

  it("Ctrl-D 沿用 readline 语义：输入非空不退出，清空后才 EOF", async () => {
    const { terminal, frontend } = setup(async () => "completed");
    const running = frontend.run(startup);
    await vi.waitFor(() => expect(terminal.started).toBe(true));

    terminal.input("x");
    terminal.input("\x04");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(terminal.stopped).toBe(false);

    terminal.input("\x7f");
    terminal.input("\x04");
    await expect(running).resolves.toBe(0);
  });

  it("权限确认中 Ctrl-C 拒绝且 fail-closed，不触发空闲退出", async () => {
    const { terminal, frontend } = setup(async () => "completed");
    const running = frontend.run(startup);
    await vi.waitFor(() => expect(terminal.started).toBe(true));

    const decision = frontend.renderer.ask({
      toolName: "bash",
      inputPreview: "{\"command\":\"rm -rf /tmp/x\"}",
      input: { command: "rm -rf /tmp/x" },
    });
    await new Promise((resolve) => setImmediate(resolve));
    terminal.input("\x03");
    await expect(decision).resolves.toBe(false);
    await new Promise((resolve) => setImmediate(resolve));
    expect(terminal.stopped).toBe(false);
    expect(frontend.renderer.confirmation.render(60)).toEqual([]);

    terminal.input("/exit");
    terminal.input("\r");
    await expect(running).resolves.toBe(0);
  });

  it("绕过装配层直接启动且非 TTY 时 fail-fast，不进入 raw terminal", async () => {
    const terminal = new FakeTerminal();
    const frontend = new TuiFrontend({
      log: new EventLog(null),
      runTurn: async () => "completed",
      createTerminal: () => terminal,
      stdin: { isTTY: false },
      stdout: { isTTY: true },
    });
    await expect(frontend.run(startup)).rejects.toThrow(/TUI 需要交互终端/);
    expect(terminal.started).toBe(false);
  });

  it("空闲 Ctrl-C 直接退出；执行中 Ctrl-C 中止当前回合", async () => {
    const idle = setup(async () => "completed");
    const idleRunning = idle.frontend.run(startup);
    await vi.waitFor(() => expect(idle.terminal.started).toBe(true));
    idle.terminal.input("\x03");
    await expect(idleRunning).resolves.toBe(0);
    expect(idle.frontend.renderer.history.render(80)).toContain("再见");

    let signal: AbortSignal | undefined;
    let release!: () => void;
    const turnFinished = new Promise<void>((resolve) => (release = resolve));
    const busy = setup(async (_text, abortSignal) => {
      signal = abortSignal;
      return await new Promise<"aborted">((resolve) => {
        abortSignal.addEventListener("abort", () => {
          resolve("aborted");
          release();
        }, { once: true });
      });
    });
    const busyRunning = busy.frontend.run(startup);
    await vi.waitFor(() => expect(busy.terminal.started).toBe(true));
    busy.terminal.input("任务");
    busy.terminal.input("\r");
    await vi.waitFor(() => expect(signal).toBeDefined());
    busy.terminal.input("\x03");
    await turnFinished;
    await new Promise((resolve) => setImmediate(resolve));
    busy.terminal.input("/exit");
    busy.terminal.input("\r");
    await expect(busyRunning).resolves.toBe(0);
    expect(signal?.aborted).toBe(true);
  });
});

describe("TuiRenderer", () => {
  it("prime 后重复快照不重放流式 assistant 文本；权限确认恢复输入焦点", async () => {
    const terminal = new FakeTerminal();
    const tui = new TuiMainScreen(terminal);
    const editor = new Editor(tui, {
      borderColor: (text) => text,
      selectList: {
        selectedPrefix: (text) => text,
        selectedText: (text) => text,
        description: (text) => text,
        scrollInfo: (text) => text,
        noMatch: (text) => text,
      },
    });
    const renderer = new TuiRenderer({ tui, editor });
    const event = (type: string, data: unknown, seq: number): EventEnvelope => ({
      type,
      seq,
      time: "",
      data,
    });
    const events: EventEnvelope[] = [
      event("assistant/chunk", { type: "text-delta", index: 0, text: "我先" }, 1),
      event("assistant/chunk", { type: "text-delta", index: 0, text: "读取。" }, 2),
      event("assistant/message", {
        message: { role: "assistant", content: "我先读取。" },
        usage: { inputTokens: 1, outputTokens: 1 },
        stopReason: "end_turn",
        sourceEventSeqs: [1, 2],
      }, 3),
    ];
    const viewModel = buildViewModel(events);
    renderer.prime(viewModel);
    renderer.render(viewModel);
    expect(renderer.history.render(80).filter((line) => line === "mo › 我先读取。")).toHaveLength(1);

    const decision = renderer.ask(
      { toolName: "bash", inputPreview: "{\"command\":\"ls\"}", input: { command: "ls" } },
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(editor.disableSubmit).toBe(true);
    renderer.confirmation.handleInput("n");
    await expect(decision).resolves.toBe(false);
    await new Promise((resolve) => setImmediate(resolve));
    expect(editor.disableSubmit).toBe(false);
    renderer.stop();
  });
});
