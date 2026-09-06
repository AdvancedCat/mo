/**
 * M7 P1：事件派生 ViewModel 与行式渲染数据源切换的回归。
 *
 * 验证三件事：
 * - ViewModel 是纯函数：同一事件数组（含瞬态 chunk）得到同构快照；
 * - 界面聚合能表达消息块、工具状态、权限状态、token 用量与压缩水位；
 * - 行式渲染器 prime 历史后只消费新增 entry，resume 不重放旧输出、流式文本不重复。
 */
import { describe, expect, it, vi, afterEach } from "vitest";
import { EventEmitter } from "node:events";
import type { Interface } from "node:readline/promises";
import type { EventEnvelope, StreamChunk } from "../src/core/types.ts";
import { buildViewModel } from "../src/render/view-model.ts";
import { ViewModelStore } from "../src/render/view-model-store.ts";
import { CliRenderer } from "../src/render/cli.ts";

function event(type: string, data: unknown, seq: number): EventEnvelope {
  return { type, seq, time: `2026-09-06T00:00:${String(seq).padStart(2, "0")}Z`, data };
}

function chunkEvent(seq: number, chunk: StreamChunk): EventEnvelope {
  return event("assistant/chunk", chunk, seq);
}

function events(): EventEnvelope[] {
  return [
    event("session/start", {
      sessionId: "s1",
      provider: "test-provider",
      model: "test-model",
      cwd: "/tmp/mo",
      mode: "repl",
      systemPrompt: "system prompt",
    }, 1),
    event("user/message", { message: { role: "user", content: "查看文件" } }, 2),
    chunkEvent(3, { type: "block-start", index: 0, blockType: "text" }),
    chunkEvent(4, { type: "text-delta", index: 0, text: "我先" }),
    chunkEvent(5, { type: "text-delta", index: 0, text: "读取。" }),
    event("assistant/message", {
      message: { role: "assistant", content: "我先读取。" },
      usage: { inputTokens: 10, outputTokens: 5 },
      stopReason: "end_turn",
      sourceEventSeqs: [3, 4, 5],
    }, 6),
    chunkEvent(7, { type: "block-start", index: 0, blockType: "tool_use", id: "call-1", name: "bash" }),
    event("assistant/message", {
      message: {
        role: "assistant",
        content: [
          { type: "tool_use", id: "call-1", name: "bash", input: { command: "ls" } },
        ],
      },
      usage: { inputTokens: 20, outputTokens: 7 },
      stopReason: "tool_use",
      sourceEventSeqs: [7],
    }, 8),
    event("permission/request", { callId: "call-1", toolName: "bash", inputPreview: "{\"command\":\"ls\"}" }, 9),
    event("permission/decision", {
      callId: "call-1",
      decision: "allow",
      auto: false,
      source: "user",
    }, 10),
    event("tool/started", { callId: "call-1", toolName: "bash", input: { command: "ls" } }, 11),
    event("tool/result", {
      callId: "call-1",
      toolName: "bash",
      content: "file-a\nfile-b",
      isError: false,
      durationMs: 12,
      origin: "executed",
    }, 12),
    event("compaction/start", {
      trigger: "token-limit",
      inputTokens: 180,
      threshold: 200,
      estimatedTokens: 190,
    }, 13),
    event("compaction/end", {
      summary: "旧上下文摘要",
      cutSeq: 12,
      droppedMessages: 4,
      keptMessages: 2,
    }, 14),
    event("subagent/end", {
      reason: "completed",
      modelCalls: 2,
      inputTokens: 3,
      outputTokens: 4,
    }, 15),
  ];
}

function fakeRl(): Interface {
  return new EventEmitter() as unknown as Interface;
}

describe("buildViewModel", () => {
  it("聚合消息、工具、权限、用量与压缩水位", () => {
    const model = buildViewModel(events());

    expect(model.session).toMatchObject({ sessionId: "s1", model: "test-model", mode: "repl" });
    expect(model.messages).toHaveLength(3);
    expect(model.messages.map((m) => m.role)).toEqual(["user", "assistant", "assistant"]);
    expect(model.messages[1]).toMatchObject({ content: "我先读取。", streamed: true });

    expect(model.toolCalls).toEqual([
      expect.objectContaining({
        callId: "call-1",
        toolName: "bash",
        status: "succeeded",
        permissionStatus: "allowed",
        durationMs: 12,
      }),
    ]);
    expect(model.permissions[0]).toMatchObject({ callId: "call-1", status: "allowed", source: "user" });
    expect(model.tokenUsage).toEqual({
      main: { inputTokens: 30, outputTokens: 12 },
      subagent: { inputTokens: 3, outputTokens: 4 },
      total: { inputTokens: 33, outputTokens: 16 },
    });
    expect(model.compaction).toMatchObject({
      phase: "completed",
      threshold: 200,
      estimatedTokens: 190,
      waterline: 0.95,
      droppedMessages: 4,
      keptMessages: 2,
    });
  });

  it("同一事件数组派生结果同构（trace → snapshot 回归）", () => {
    const source = events();
    expect(buildViewModel(source)).toEqual(buildViewModel([...source].reverse().sort((a, b) => a.seq - b.seq)));
    // sourceEventSeqs 指向本数组中的 chunk：完整消息不能在行式渲染里二次输出
    expect(buildViewModel(source).messages[1]!.streamed).toBe(true);
  });

  it("恢复历史中的 assistant/message 没有 chunk，标记为未流式输出", () => {
    const persisted = events().filter((e) => e.type !== "assistant/chunk");
    const model = buildViewModel(persisted);
    expect(model.messages.filter((m) => m.role === "assistant").every((m) => !m.streamed)).toBe(true);
  });
});

describe("ViewModelStore + CliRenderer", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("prime 吞掉恢复历史；后续快照只输出新增内容且不重复流式文本", () => {
    const source = events();
    const history = source.slice(0, 8).filter((e) => e.type !== "assistant/chunk"); // persisted 前缀不含瞬态 chunk
    const later = source.slice(8);

    const writes: string[] = [];
    const write = vi.spyOn(process.stdout, "write").mockImplementation(((chunk: string) => {
      writes.push(chunk);
      return true;
    }) as typeof process.stdout.write);
    const renderer = new CliRenderer(fakeRl());
    const store = new ViewModelStore(renderer, history);
    expect(writes).toEqual([]);

    for (const e of later) store.append(e);
    const output = writes.join("");

    // assistant/message(seq=8) 已在历史中 prime，后续 permission/result/compaction 只输出一次
    expect(output).toContain("⟐ 权限请求 bash");
    expect(output).toContain("⟐ 权限决策 ✓ allow");
    expect(output).toContain("✓ bash (12ms)");
    expect(output).toContain("⇩ 上下文压缩：4 条消息");
    expect(output.match(/⟐ 权限请求 bash/g)).toHaveLength(1);
    expect(output).not.toContain("我先读取。"); // 历史文本不重放
  });
});
