/** M7 P2：pi-tui 历史流 / 状态栏 / 权限确认组件的纯渲染回归。 */
import { describe, expect, it, vi } from "vitest";
import { CURSOR_MARKER, Editor, TuiMainScreen, visibleWidth, type Terminal } from "@earendil-works/pi-tui";
import type { EventEnvelope, StreamChunk } from "../src/core/types.ts";
import { buildViewModel, type ViewModel } from "../src/render/view-model.ts";
import {
  HistoryStreamComponent,
  PermissionConfirmationComponent,
  ToolResultOverlayComponent,
  SharedTerminal,
  StatusBarComponent,
  TuiRenderer,
} from "../src/render/tui.ts";

function event(type: string, data: unknown, seq: number): EventEnvelope {
  return { type, seq, time: `2026-09-06T00:00:${String(seq).padStart(2, "0")}Z`, data };
}

class FakeTerminal implements Terminal {
  columns = 100;
  rows = 20;
  started = false;
  stopped = false;
  startCount = 0;
  writes: string[] = [];
  private onInput?: (data: string) => void;
  private onResize?: () => void;

  start(onInput: (data: string) => void, onResize: () => void): void {
    this.onInput = onInput;
    this.onResize = onResize;
    this.started = true;
    this.stopped = false;
    this.startCount += 1;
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

function chunk(seq: number, data: StreamChunk): EventEnvelope {
  return event("assistant/chunk", data, seq);
}

function streamedModel(): ViewModel {
  return buildViewModel([
    event("user/message", { message: { role: "user", content: "查看中文文件" } }, 1),
    chunk(2, { type: "block-start", index: 0, blockType: "text" }),
    chunk(3, { type: "text-delta", index: 0, text: "我先" }),
    chunk(4, { type: "text-delta", index: 0, text: "读取。" }),
    event("assistant/message", {
      message: { role: "assistant", content: "我先读取。" },
      usage: { inputTokens: 10, outputTokens: 5 },
      stopReason: "end_turn",
      sourceEventSeqs: [2, 3, 4],
    }, 5),
    event("turn/end", { reason: "completed" }, 6),
    event("compaction/start", { trigger: "token-limit", inputTokens: 180, threshold: 200, estimatedTokens: 190 }, 7),
    event("compaction/end", { summary: "旧上下文摘要", cutSeq: 6, droppedMessages: 4, keptMessages: 2 }, 8),
  ]);
}

describe("HistoryStreamComponent", () => {
  it("流式文本只输出一次，CJK 宽度换行不超宽", () => {
    const history = new HistoryStreamComponent();
    for (const entry of streamedModel().entries) history.appendEntry(entry);
    const lines = history.render(10);

    expect(lines).toEqual(expect.arrayContaining(["mo › 我先", "读取。"]));
    expect(lines.some((line) => visibleWidth(line) > 10)).toBe(false);
    expect(lines).toContain("你 › 查看");
    expect(lines).toContain("中文文件");
  });

  it("按宽度增量换行缓存与全量重排逐行等价（流式末行追加、换行、resize、invalidate、reset）", () => {
    const cached = new HistoryStreamComponent();
    const fresh = () => {
      const ref = new HistoryStreamComponent();
      for (const e of fed) ref.appendEntry(e);
      return ref;
    };
    const fed: ReturnType<typeof streamedModel>["entries"] = [
      { kind: "user-message", seq: 1, message: { seq: 1, role: "user", content: "中文长行测试一二三四五六七八九十", streamed: false } },
      { kind: "assistant-chunk", seq: 2, chunk: { type: "text-delta", index: 0, text: "第一段" } },
    ];
    for (const e of fed) cached.appendEntry(e);
    expect(cached.render(16)).toEqual(fresh().render(16));

    // 活跃末行增量追加中文与换行
    const more: ReturnType<typeof streamedModel>["entries"] = [
      { kind: "assistant-chunk", seq: 3, chunk: { type: "text-delta", index: 0, text: "继续拼接中文宽度字符\n第二行内容" } },
      { kind: "assistant-chunk", seq: 4, chunk: { type: "text-delta", index: 0, text: "收尾。" } },
    ];
    for (const e of more) {
      fed.push(e);
      cached.appendEntry(e);
      expect(cached.render(16)).toEqual(fresh().render(16));
    }

    // 终端 resize（窄屏 ↔ 宽屏）与显式 invalidate
    for (const w of [10, 40, 12]) {
      expect(cached.render(w)).toEqual(fresh().render(w));
    }
    cached.invalidate();
    expect(cached.render(12)).toEqual(fresh().render(12));

    // reset 清空缓存
    cached.reset();
    expect(cached.render(12)).toEqual([]);
  });

});

describe("ToolResultOverlayComponent", () => {
  it("展示全文、CJK 不超宽，并支持翻页与结果切换", () => {
    const closed: boolean[] = [];
    const overlay = new ToolResultOverlayComponent({
      onClose: () => closed.push(true),
      visibleLines: 3,
    });
    overlay.update([
      { callId: "call-1", toolName: "bash", status: "succeeded", result: Array.from({ length: 12 }, (_, i) => `第${i + 1}行中文内容`).join("\n"), durationMs: 12 },
      { callId: "call-2", toolName: "read", status: "failed", result: "第二个结果", isError: true, durationMs: 20 },
    ]);
    expect(overlay.open()).toBe(true);

    // open 打开最近结果；left 回到上一条。
    let text = overlay.render(40).join("\n");
    expect(text).toContain("read");
    expect(text).toContain("第二个结果");
    overlay.handleInput("\x1b[D");
    text = overlay.render(40).join("\n");
    expect(text).toContain("bash");
    expect(text).toContain("第1行中文内容");
    expect(text).not.toContain("第4行中文内容");
    expect(overlay.render(20).every((line) => visibleWidth(line) <= 20)).toBe(true);

    overlay.handleInput("\x1b[6~");
    text = overlay.render(40).join("\n");
    expect(text).toContain("第4行中文内容");
    expect(text).not.toContain("第1行中文内容");

    overlay.handleInput("\x1b[H");
    text = overlay.render(40).join("\n");
    expect(text).toContain("第1行中文内容");
    overlay.handleInput("\x1b[F");
    text = overlay.render(40).join("\n");
    expect(text).toContain("第10行中文内容");
    expect(text).not.toContain("第1行中文内容");

    overlay.handleInput("\x1b[C");
    text = overlay.render(40).join("\n");
    expect(text).toContain("read");
    expect(text).toContain("第二个结果");

    overlay.handleInput("\x1b");
    expect(closed).toEqual([true]);
    expect(overlay.open()).toBe(true);
    overlay.handleInput("\x0f");
    expect(closed).toEqual([true, true]);

    // 缓存失效验证：先固定宽度 40 独立验证同 callId 经 upsertCall / update 替换正文能正确失效旧缓存
    expect(overlay.render(40).join("\n")).toContain("第二个结果");
    overlay.upsertCall({ callId: "call-2", toolName: "read", status: "succeeded", result: "经 upsertCall 替换的正文", durationMs: 25 });
    const afterUpsert = overlay.render(40).join("\n");
    expect(afterUpsert).toContain("经 upsertCall 替换的正文");
    expect(afterUpsert).not.toContain("第二个结果");

    overlay.update([
      { callId: "call-1", toolName: "bash", status: "succeeded", result: "第一条", durationMs: 12 },
      { callId: "call-2", toolName: "read", status: "succeeded", result: "经 update 替换的长中文内容一二三四五六七八", durationMs: 30 },
    ]);
    const afterUpdate = overlay.render(40).join("\n");
    expect(afterUpdate).toContain("经 update 替换的长中文内容一二三四五六");
    expect(afterUpdate).toContain("七八");
    expect(afterUpdate).not.toContain("经 upsertCall 替换的正文");

    // 再单独验证宽度变更与显式 invalidate
    const narrow = overlay.render(16);
    expect(narrow.join("\n")).toContain("经 update 替换");
    expect(narrow.every((line) => visibleWidth(line) <= 16)).toBe(true);
    overlay.invalidate();
    expect(overlay.render(16)).toEqual(narrow);
  });
});

describe("StatusBarComponent", () => {
  it("展示模型、token、压缩水位与 trace 路径", () => {
    const status = new StatusBarComponent();
    status.setStartup({ model: "test-model", presetName: "standard", traceFile: "/tmp/mo/trace.jsonl" });
    status.update(streamedModel());
    const lines = status.render(60);

    expect(lines[0]).toContain("test-model");
    expect(lines[0]).toContain("token 10/5");
    expect(lines[0]).toContain("压缩 95%");
    expect(lines[1]).toContain("/tmp/mo/trace.jsonl");
    expect(lines.every((line) => visibleWidth(line) <= 60)).toBe(true);
  });
});

describe("PermissionConfirmationComponent", () => {
  it("y 允许，Enter 拒绝；渲染宽度受控且包含光标标记", async () => {
    const confirmation = new PermissionConfirmationComponent();
    confirmation.focused = true;
    const allow = confirmation.ask("执行 bash ls");
    const rendered = confirmation.render(24);
    expect(rendered.join("\n")).toContain(CURSOR_MARKER);
    expect(rendered.every((line) => visibleWidth(line) <= 24)).toBe(true);
    confirmation.handleInput("y");
    await expect(allow).resolves.toBe(true);

    const deny = confirmation.ask("执行 bash rm");
    confirmation.handleInput("\r");
    await expect(deny).resolves.toBe(false);
    expect(confirmation.render(40)).toEqual([]);
  });
});


describe("TuiRenderer 工具全文查看器", () => {
  it("全文只写入临时 alternate screen，退出后恢复行内主屏", async () => {
    const terminal = new FakeTerminal();
    const sharedTerminal = new SharedTerminal(terminal);
    const tui = new TuiMainScreen(sharedTerminal);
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
    const result = Array.from({ length: 20 }, (_, index) => `FULL_UNIQUE_LINE_${index + 1}`).join("\n");
    renderer.configure({ model: "test-model", presetName: "standard", traceFile: "/tmp/mo/trace.jsonl" });
    renderer.prime(buildViewModel([
      event("user/message", { message: { role: "user", content: "查看工具结果" } }, 1),
      event("tool/result", {
        callId: "call-full",
        toolName: "bash",
        content: result,
        isError: false,
        durationMs: 12,
        origin: "executed",
      }, 2),
    ]));
    renderer.start();
    await vi.waitFor(() => expect(terminal.writes.join("")).toContain("mo 已启动"));
    expect(terminal.startCount).toBe(1);

    renderer.toggleToolResult();
    await vi.waitFor(() => expect(terminal.writes.join("")).toContain("FULL_UNIQUE_LINE_17"));
    const openedRaw = terminal.writes.join("");
    const enterAlt = openedRaw.indexOf("\x1b[?1049h");
    const fullText = openedRaw.indexOf("FULL_UNIQUE_LINE_17");
    expect(enterAlt).toBeGreaterThanOrEqual(0);
    expect(openedRaw.slice(0, enterAlt)).not.toContain("FULL_UNIQUE_LINE_17");
    expect(fullText).toBeGreaterThan(enterAlt);

    terminal.input("\x1b");
    await vi.waitFor(() => expect(renderer.toolResultActive).toBe(false));
    const closedRaw = terminal.writes.join("");
    const exitAlt = closedRaw.indexOf("\x1b[?1049l", enterAlt);
    expect(exitAlt).toBeGreaterThan(fullText);
    expect(closedRaw.slice(exitAlt)).not.toContain("FULL_UNIQUE_LINE_17");
    expect(terminal.startCount).toBe(1);
    renderer.stop();
    expect(terminal.stopped).toBe(true);
    expect(terminal.startCount).toBe(1);
  });
});
