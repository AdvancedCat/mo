import { describe, expect, it } from "vitest";
import { EventLog } from "../src/core/event-log.ts";
import { runTurn, type LoopDeps } from "../src/core/loop.ts";
import { deriveMessages } from "../src/core/derive.ts";
import type { StreamChunk, ToolUseBlock } from "../src/core/types.ts";
import type { GenerateRequest, ModelProvider } from "../src/provider/types.ts";
import { AutoGate } from "../src/permissions/gate.ts";
import type { PermissionDecision, PermissionGate } from "../src/permissions/gate.ts";
import type { Tool, ToolOutput } from "../src/tools/types.ts";

/** 按脚本回放的 mock provider：每次调用吐一组 chunk */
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
    { type: "usage", usage: { inputTokens: 5, outputTokens: 7 } },
    { type: "finish", reason: "end_turn" },
  ];
}

function chunksForToolUse(id: string, name: string, input: Record<string, unknown>, text = ""): StreamChunk[] {
  const chunks: StreamChunk[] = [];
  let index = 0;
  if (text.length > 0) {
    chunks.push({ type: "block-start", index, blockType: "text" }, { type: "text-delta", index, text }, { type: "block-end", index });
    index++;
  }
  chunks.push(
    { type: "block-start", index, blockType: "tool_use", id, name },
    { type: "tool-call-delta", index, argumentsDelta: JSON.stringify(input) },
    { type: "block-end", index },
    { type: "finish", reason: "tool_use" },
  );
  return chunks;
}

function echoTool(impl?: (input: Record<string, unknown>) => ToolOutput | Promise<ToolOutput>): Tool {
  return {
    name: "echo_tool",
    description: "test tool",
    parameters: { type: "object", properties: {} },
    invoke: async (input) => (impl ? await impl(input) : { content: `echo:${JSON.stringify(input)}` }),
  };
}

function makeDeps(provider: ModelProvider, tools: Tool[], gate: PermissionGate = new AutoGate(), log = new EventLog(null)) {
  const deps: LoopDeps = { log, provider, tools, gate, systemPrompt: "test system", maxIterations: 5 };
  log.append("user/message", { message: { role: "user", content: "do it" } });
  return { deps, log };
}

describe("runTurn", () => {
  it("两跳回路：工具调用 → 结果回喂 → 纯文本终止", async () => {
    const provider = new ScriptedProvider([
      chunksForToolUse("c1", "echo_tool", { x: 1 }, "先查一下"),
      chunksForText("done"),
    ]);
    const { deps, log } = makeDeps(provider, [echoTool()]);

    const reason = await runTurn(deps, new AbortController().signal);
    expect(reason).toBe("completed");

    // 事件序列完整且顺序正确
    const types = log.persisted().map((e) => e.type);
    expect(types).toEqual([
      "user/message",
      "turn/start",
      "assistant/message",
      "permission/request",
      "permission/decision",
      "tool/result",
      "assistant/message",
      "turn/end",
    ]);

    // 第二跳的请求里，工具结果已按协议回填（user 角色 + tool_result 块）
    const second = provider.calls[1]!;
    const lastOfSecond = second.messages.at(-1)!;
    expect(lastOfSecond.role).toBe("user");
    expect(lastOfSecond.content).toEqual([
      { type: "tool_result", toolUseId: "c1", content: 'echo:{"x":1}', isError: false },
    ]);

    // derive 往返：全量事件派生出的消息配对无缺
    const messages = deriveMessages(log.persisted());
    expect(messages.at(-1)).toEqual({ role: "assistant", content: [{ type: "text", text: "done" }] });
  });

  it("deny：生成面向模型的拒绝文案并作为 is_error 回喂", async () => {
    const denyGate: PermissionGate = {
      async request(): Promise<PermissionDecision> {
        return { kind: "deny", reason: "the user answered no" };
      },
    };
    const provider = new ScriptedProvider([chunksForToolUse("c1", "echo_tool", {}), chunksForText("好的，不动了")]);
    const { deps, log } = makeDeps(provider, [echoTool()], denyGate);

    const reason = await runTurn(deps, new AbortController().signal);
    expect(reason).toBe("completed");

    const result = log.persisted().find((e) => e.type === "tool/result")!;
    expect(result.data).toMatchObject({
      callId: "c1",
      isError: true,
      content: expect.stringContaining('the user rejected tool "echo_tool"'),
    });
  });

  it("未知工具：列出可用工具引导改道", async () => {
    const provider = new ScriptedProvider([chunksForToolUse("c1", "nope", {}), chunksForText("ok")]);
    const { deps, log } = makeDeps(provider, [echoTool()]);

    await runTurn(deps, new AbortController().signal);
    const result = log.persisted().find((e) => e.type === "tool/result")!;
    expect(result.data).toMatchObject({ isError: true, content: expect.stringContaining("Unknown tool") });
    expect(JSON.stringify(result.data)).toContain("echo_tool");
  });

  it("max-iterations 兜底：模型死循环调用时强制终止", async () => {
    const scripts = Array.from({ length: 10 }, (_, i) => chunksForToolUse(`c${i}`, "echo_tool", {}));
    const provider = new ScriptedProvider(scripts);
    const { deps, log } = makeDeps(provider, [echoTool()]);

    const reason = await runTurn(deps, new AbortController().signal);
    expect(reason).toBe("max-iterations");
    expect(log.persisted().at(-1)!.data).toEqual({ reason: "max-iterations" });
    // 5 次迭代 = 5 条 assistant/message
    expect(log.persisted().filter((e) => e.type === "assistant/message").length).toBe(5);
  });

  it("max_tokens 截断：tool call 不执行、错误结果回喂（pi 规则）", async () => {
    const provider = new ScriptedProvider([
      [
        { type: "block-start", index: 0, blockType: "tool_use", id: "c1", name: "echo_tool" },
        { type: "tool-call-delta", index: 0, argumentsDelta: '{"x": 1' }, // 被截断的参数
        { type: "finish", reason: "max_tokens" },
      ],
      chunksForText("重新发一次"),
    ]);
    const { deps, log } = makeDeps(provider, [echoTool()]);

    const reason = await runTurn(deps, new AbortController().signal);
    expect(reason).toBe("completed");

    // 不应出现任何权限事件（没执行）
    expect(log.persisted().some((e) => e.type.startsWith("permission/"))).toBe(false);
    const result = log.persisted().find((e) => e.type === "tool/result")!;
    expect(result.data).toMatchObject({ isError: true, content: expect.stringContaining("not executed") });
  });

  it("provider 异常：agent/error 入日志、turn 以 error 终止", async () => {
    const provider: ModelProvider = {
      name: "bad",
      model: "bad-1",
      async *stream(): AsyncGenerator<StreamChunk> {
        throw new Error("boom after retries");
      },
    };
    const { deps, log } = makeDeps(provider, []);
    const reason = await runTurn(deps, new AbortController().signal);
    expect(reason).toBe("error");
    const err = log.persisted().find((e) => e.type === "agent/error")!;
    expect(err.data).toMatchObject({ stage: "provider", message: expect.stringContaining("boom") });
  });

  it("abort：流式中断 → turn/end aborted，无半截 assistant 消息入日志", async () => {
    const controller = new AbortController();
    const provider: ModelProvider = {
      name: "slow",
      model: "slow-1",
      async *stream(): AsyncGenerator<StreamChunk> {
        yield { type: "block-start", index: 0, blockType: "text" };
        controller.abort();
        yield { type: "text-delta", index: 0, text: "late" };
      },
    };
    const { deps, log } = makeDeps(provider, []);
    const reason = await runTurn(deps, controller.signal);
    expect(reason).toBe("aborted");
    expect(log.persisted().some((e) => e.type === "assistant/message")).toBe(false);
  });

  it("工具抛异常：兜底为 isError 结果，循环不崩", async () => {
    const crashingTool: Tool = {
      name: "echo_tool",
      description: "test",
      parameters: { type: "object", properties: {} },
      invoke: async () => {
        throw new Error("tool internal boom");
      },
    };
    const provider = new ScriptedProvider([chunksForToolUse("c1", "echo_tool", {}), chunksForText("handled")]);
    const { deps, log } = makeDeps(provider, [crashingTool]);

    const reason = await runTurn(deps, new AbortController().signal);
    expect(reason).toBe("completed");
    const result = log.persisted().find((e) => e.type === "tool/result")!;
    expect(result.data).toMatchObject({ isError: true, content: expect.stringContaining("crashed") });
  });
});
