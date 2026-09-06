/** M7 P2：pi-tui 历史流 / 状态栏 / 权限确认组件的纯渲染回归。 */
import { describe, expect, it } from "vitest";
import { CURSOR_MARKER, visibleWidth } from "@earendil-works/pi-tui";
import type { EventEnvelope, StreamChunk } from "../src/core/types.ts";
import { buildViewModel, type ViewModel } from "../src/render/view-model.ts";
import {
  HistoryStreamComponent,
  PermissionConfirmationComponent,
  ToolResultOverlayComponent,
  StatusBarComponent,
} from "../src/render/tui.ts";

function event(type: string, data: unknown, seq: number): EventEnvelope {
  return { type, seq, time: `2026-09-06T00:00:${String(seq).padStart(2, "0")}Z`, data };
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
