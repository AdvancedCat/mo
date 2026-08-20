import { describe, expect, it } from "vitest";
import { EventLog } from "../src/core/event-log.ts";
import { ContextManager } from "../src/core/context-manager.ts";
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
  // 阈值拉满：默认不触发压缩，行为与 M1 等价（压缩路径在 context-manager.test.ts 单测）
  const contextManager = new ContextManager(log, {
    compactAtTokens: Number.MAX_SAFE_INTEGER,
    summarize: async () => "unused",
  });
  const deps: LoopDeps = { log, contextManager, provider, tools, gate, systemPrompt: "test system", maxIterations: 5 };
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

    // 事件序列完整且顺序正确（tool/started 在权限放行后、result 前入流——未知结果窗口的边界）
    const types = log.persisted().map((e) => e.type);
    expect(types).toEqual([
      "user/message",
      "turn/start",
      "assistant/message",
      "permission/request",
      "permission/decision",
      "tool/started",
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

  it("systemPrompt 原样传给每一次模型请求（session/start 落盘的另一半契约）", async () => {
    const provider = new ScriptedProvider([chunksForToolUse("c1", "echo_tool", {}), chunksForText("done")]);
    const { deps } = makeDeps(provider, [echoTool()]);
    await runTurn(deps, new AbortController().signal);
    expect(provider.calls.length).toBe(2);
    for (const call of provider.calls) expect(call.system).toBe("test system");
  });

  it("gate 等待时 abort：turn aborted、工具不执行、cancelled result 回喂（不是「用户拒绝」）", async () => {
    const controller = new AbortController();
    // 模拟 CliGate 行为：提问挂起，signal abort 时以 deny 收场
    const gate: PermissionGate = {
      request(_info, signal) {
        return new Promise((resolve) =>
          signal?.addEventListener(
            "abort",
            () => resolve({ kind: "deny", reason: "the turn was aborted while waiting for approval" }),
            { once: true },
          ),
        );
      },
    };
    let invoked = 0;
    const provider = new ScriptedProvider([chunksForToolUse("c1", "echo_tool", {})]);
    const { deps, log } = makeDeps(provider, [echoTool(() => { invoked += 1; return { content: "ran" }; })], gate);

    const pending = runTurn(deps, controller.signal);
    setTimeout(() => controller.abort(), 5); // 权限等待挂起期间触发取消
    const reason = await pending;

    expect(reason).toBe("aborted");
    expect(invoked).toBe(0);
    const result = log.persisted().find((e) => e.type === "tool/result")!;
    expect(result.data).toMatchObject({
      callId: "c1",
      isError: true,
      content: expect.stringContaining("aborted"),
    });
    expect((result.data as { content: string }).content).not.toContain("rejected");
  });

  it("abort 后不得执行后续工具：剩余调用落盘 cancelled result，配对完整", async () => {
    const controller = new AbortController();
    // AutoGate 语义：无视 signal，被 abort 后仍返回 allow——正是穿透场景
    const gate: PermissionGate = {
      async request() {
        controller.abort();
        return { kind: "allow", auto: true };
      },
    };
    let invoked = 0;
    const tool = echoTool(() => { invoked += 1; return { content: "ran" }; });
    // 一条 assistant 消息携带两个 tool_use：第一个调用期间 abort，第二个不得再执行
    const twoUses: StreamChunk[] = [
      { type: "block-start", index: 0, blockType: "tool_use", id: "c1", name: "echo_tool" },
      { type: "tool-call-delta", index: 0, argumentsDelta: '{"a":1}' },
      { type: "block-end", index: 0 },
      { type: "block-start", index: 1, blockType: "tool_use", id: "c2", name: "echo_tool" },
      { type: "tool-call-delta", index: 1, argumentsDelta: '{"a":2}' },
      { type: "block-end", index: 1 },
      { type: "finish", reason: "tool_use" },
    ];
    const provider = new ScriptedProvider([twoUses]);
    const { deps, log } = makeDeps(provider, [tool], gate);

    const reason = await runTurn(deps, controller.signal);

    expect(reason).toBe("aborted");
    expect(invoked).toBe(0); // 两个调用都没执行
    // 每个 tool_use 都有 result（协议配对不变量），且都是 cancelled
    const results = log.persisted().filter((e) => e.type === "tool/result");
    expect(results.map((e) => (e.data as { callId: string }).callId)).toEqual(["c1", "c2"]);
    for (const r of results) {
      expect((r.data as { isError: boolean }).isError).toBe(true);
      expect((r.data as { content: string }).content).toContain("aborted");
    }
    // 第二个调用在取消后连权限请求都不应发出
    expect(log.persisted().filter((e) => e.type === "permission/request").length).toBe(1);
    // derive 出的消息配对无缺（真实 result 回填，不依赖 repair 兜底）
    const last = deriveMessages(log.persisted()).at(-1)!;
    expect(last.role).toBe("user");
    expect(last.content).toHaveLength(2);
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

  it("超长工具结果：入流前截断保留头尾，并带截断标注", async () => {
    const huge = `HEAD-MARKER\n${"x".repeat(80_000)}\nTAIL-MARKER`;
    const provider = new ScriptedProvider([chunksForToolUse("c1", "echo_tool", {}), chunksForText("done")]);
    const { deps, log } = makeDeps(provider, [echoTool(() => ({ content: huge }))]);

    await runTurn(deps, new AbortController().signal);
    const result = log.persisted().find((e) => e.type === "tool/result")!;
    const content = (result.data as { content: string }).content;
    expect(content.length).toBeLessThan(40_000);
    expect(content).toContain("HEAD-MARKER");
    expect(content).toContain("TAIL-MARKER");
    expect(content).toContain("result truncated");
    // 回喂给模型的内容同样是被截断后的（第二跳请求验证）
    const second = provider.calls[1]!;
    const blocks = second.messages.at(-1)!.content as Array<{ type: string; content?: string }>;
    expect(blocks[0]!.content).toBe(content);
  });

  it("tool/started 携带完整 input 入流（未知结果窗口的左边界）", async () => {
    const provider = new ScriptedProvider([chunksForToolUse("c1", "echo_tool", { command: "ls -la" }), chunksForText("done")]);
    const { deps, log } = makeDeps(provider, [echoTool()]);

    await runTurn(deps, new AbortController().signal);
    const started = log.persisted().find((e) => e.type === "tool/started")!;
    expect(started.data).toEqual({ callId: "c1", toolName: "echo_tool", input: { command: "ls -la" } });
    // started 在 result 之前
    const types = log.persisted().map((e) => e.type);
    expect(types.indexOf("tool/started")).toBeLessThan(types.indexOf("tool/result"));
  });

  it("压缩期间 abort：turn 以 aborted 终止而非致命退出（评审 F4）", async () => {
    const controller = new AbortController();
    const provider = new ScriptedProvider([chunksForToolUse("c1", "echo_tool", {})]);
    const log = new EventLog(null);
    log.append("user/message", { message: { role: "user", content: "go" } });
    // 摘要被 abort 时抛 AbortError（模拟真实 provider 行为）
    const contextManager = new ContextManager(log, {
      compactAtTokens: 10,
      keepChars: 1,
      minDroppedChars: 1,
      summarize: (_text, signal) => {
        controller.abort();
        const err = new Error("summarize aborted");
        err.name = "AbortError";
        return Promise.reject(err);
      },
    });
    const deps: LoopDeps = { log, contextManager, provider, tools: [], gate: new AutoGate(), systemPrompt: "s", maxIterations: 5 };

    const reason = await runTurn(deps, controller.signal);
    expect(reason).toBe("aborted");
    const last = log.persisted().at(-1)!;
    expect(last.type).toBe("turn/end");
    expect(last.data).toEqual({ reason: "aborted" });
    // 工具不执行
    expect(log.persisted().some((e) => e.type === "tool/started")).toBe(false);
  });

  it("上下文超限：迭代间自动压缩，第二跳请求以摘要开头（M2 compaction 集成）", async () => {
    // 区分摘要请求（tools 为空）与正常请求的自定义 provider
    const normalScripts = [chunksForToolUse("c1", "echo_tool", {}), chunksForText("done")];
    const provider: ModelProvider = {
      name: "compact-mock",
      model: "m",
      async *stream(request) {
        if (request.tools.length === 0) {
          // 摘要请求：返回固定摘要文本
          yield { type: "block-start", index: 0, blockType: "text" };
          yield { type: "text-delta", index: 0, text: "任务已完成一半：早期上下文摘要" };
          yield { type: "block-end", index: 0 };
          yield { type: "finish", reason: "end_turn" };
          return;
        }
        const script = normalScripts.shift();
        if (!script) throw new Error("no script");
        // loop.test.ts 的 chunk 工具函数不带 usage：循环外显式追加（第一跳超限触发压缩，第二跳小值）
        yield* script.filter((c) => c.type !== "usage");
        yield {
          type: "usage",
          usage: normalScripts.length === 0 ? { inputTokens: 5, outputTokens: 5 } : { inputTokens: 999_999, outputTokens: 5 },
        };
      },
    };
    const log = new EventLog(null);
    log.append("user/message", { message: { role: "user", content: "早期任务指令" } });
    const contextManager = new ContextManager(log, { compactAtTokens: 10, keepChars: 1, minDroppedChars: 1, summarize: (text) => Promise.resolve(`摘要(${text.length} chars)`) });
    const deps: LoopDeps = { log, contextManager, provider, tools: [echoTool()], gate: new AutoGate(), systemPrompt: "s", maxIterations: 5 };

    const reason = await runTurn(deps, new AbortController().signal);
    expect(reason).toBe("completed");

    // 压缩事件对入流
    expect(log.persisted().some((e) => e.type === "compaction/start")).toBe(true);
    const end = log.persisted().find((e) => e.type === "compaction/end")!;
    expect((end.data as { summary: string }).summary).toContain("摘要(");

    // derive 尊重压缩：最终消息以摘要开头、早期指令不可见（仍在事件流中可查——DoD 3）
    const finalMessages = deriveMessages(log.persisted());
    expect(JSON.stringify(finalMessages[0])).toContain("摘要(");
    expect(JSON.stringify(finalMessages)).not.toContain("早期任务指令");
    expect(log.persisted().some((e) => e.type === "user/message" && JSON.stringify(e.data).includes("早期任务指令"))).toBe(true);
  });
});
