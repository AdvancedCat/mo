/**
 * Issue #5 / ADR-0010 凭证保护完整复现与验收测试。
 *
 * 严格遵循验证三律：
 * 1. 复现先行、量级对齐（200k 长输出精确骑在 8k/16k 切点）、同构回归；
 * 2. 测试失败信息绝不回显假密钥原文，只报告事件类型、位置与命中数量；
 * 3. 覆盖正常、报错、长输出截断、跨 chunk 流式广播、压缩摘要、子 Agent 主/子 JSONL、
 *    行式/TUI 展示与旧日志只读预检（resume/fork/replay）。
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import readline from "node:readline/promises";
import { afterEach, describe, expect, it } from "vitest";
import { parseArgs, UnknownArgError } from "../src/args.ts";
import { preflightTraceCredentials, resolveResumedBaseUrl } from "../src/cli.ts";
import { BlockAssembler } from "../src/core/block-assembler.ts";
import { ContextManager } from "../src/core/context-manager.ts";
import { deriveMessages } from "../src/core/derive.ts";
import { EventLog } from "../src/core/event-log.ts";
import { runTurn, type LoopDeps } from "../src/core/loop.ts";
import { replayTrace } from "../src/core/replay.ts";
import { forkToFile, resumeSession } from "../src/core/resume.ts";
import { startSession } from "../src/core/session.ts";
import type { EventEnvelope, StreamChunk } from "../src/core/types.ts";
import { AutoGate, type PermissionCallInfo, type PermissionGate } from "../src/permissions/gate.ts";
import { evaluateCall } from "../src/permissions/policy.ts";
import { AnthropicCompatProvider, parseSse } from "../src/provider/anthropic.ts";
import type { GenerateRequest, ModelProvider } from "../src/provider/types.ts";
import { CliRenderer } from "../src/render/cli.ts";
import { buildViewModel } from "../src/render/view-model.ts";
import { ViewModelStore } from "../src/render/view-model-store.ts";
import {
  CREDENTIAL_PROTECTION_VERSION,
  CredentialRedactor,
  REDACTED_PLACEHOLDER,
  createCredentialRedactor,
  isCredentialEnvName,
  isProtectedProjectFile,
  sanitizeChildEnv,
} from "../src/security/credentials.ts";
import { SubagentTool } from "../src/tools/agent.ts";
import { PersistentBashTool } from "../src/tools/bash.ts";
import { GlobTool } from "../src/tools/glob.ts";
import { GrepTool } from "../src/tools/grep.ts";
import { StrReplaceEditorTool } from "../src/tools/str-replace-editor.ts";
import type { Tool } from "../src/tools/types.ts";

/** 动态拼装合成假凭证，避免对应真实提供商前缀触发静态密钥扫描误报 */
const FAKE_SECRET = ["MO_SYNTH", "CRED_VAL", "9f8e7d6c5b4a3210"].join("_");
const FAKE_HALF_A = FAKE_SECRET.slice(0, Math.floor(FAKE_SECRET.length / 2));
const FAKE_HALF_B = FAKE_SECRET.slice(Math.floor(FAKE_SECRET.length / 2));

const tempDirs: string[] = [];

function makeTempProject(): string {
  const dir = mkdtempSync(join(tmpdir(), "mo-cred-test-"));
  tempDirs.push(dir);
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(
    join(dir, ".env"),
    `DEMO_API_KEY=${FAKE_SECRET}\nPORT=3000\nDEBUG=true\n`,
    "utf8",
  );
  writeFileSync(
    join(dir, ".env.example"),
    `DEMO_API_KEY=your-key-here\nPORT=3000\n`,
    "utf8",
  );
  writeFileSync(
    join(dir, "src", "config.ts"),
    `export const envVarName = "DEMO_API_KEY";\nexport const defaultPort = 3000;\nexport const debugFlag = true;\n`,
    "utf8",
  );
  return dir;
}

/** 安全断言：失败时仅报告事件类型与数量，绝不打印假密钥原文 */
function assertNoSecretInEvents(events: readonly EventEnvelope[], secret: string, label: string): void {
  const hitsByType = new Map<string, number>();
  for (const event of events) {
    if (JSON.stringify(event).includes(secret)) {
      hitsByType.set(event.type, (hitsByType.get(event.type) ?? 0) + 1);
    }
  }
  if (hitsByType.size > 0) {
    const summary = [...hitsByType.entries()].map(([type, count]) => `${type}:${count}`).join(", ");
    throw new Error(`${label}: 检测到已知凭证泄露（事件类型与数量: ${summary}）`);
  }
}

/** 安全断言：文本中不含目标串（含切点半截），失败时不打印原值 */
function assertNoSecretInText(text: string, secret: string, label: string): void {
  let count = 0;
  let pos = 0;
  while ((pos = text.indexOf(secret, pos)) !== -1) {
    count += 1;
    pos += secret.length;
  }
  if (count > 0) {
    throw new Error(`${label}: 检测到敏感片段泄露（命中次数: ${count}）`);
  }
}

class ScriptedProvider implements ModelProvider {
  readonly name = "scripted";
  readonly model = "test-model";
  readonly calls: GenerateRequest[] = [];
  private step = 0;

  constructor(private readonly scripts: Array<StreamChunk[] | (() => AsyncGenerator<StreamChunk>)>) {}

  async *stream(request: GenerateRequest): AsyncGenerator<StreamChunk> {
    this.calls.push(request);
    const current = this.scripts[this.step++];
    if (!current) {
      yield { type: "finish", reason: "end_turn" };
      return;
    }
    if (typeof current === "function") {
      yield* current();
      return;
    }
    for (const chunk of current) yield chunk;
  }
}

function chunksForToolUse(id: string, name: string, input: Record<string, unknown>): StreamChunk[] {
  return [
    { type: "block-start", index: 0, blockType: "tool_use", id, name },
    { type: "tool-call-delta", index: 0, argumentsDelta: JSON.stringify(input) },
    { type: "block-end", index: 0 },
    { type: "usage", usage: { inputTokens: 10, outputTokens: 5 } },
    { type: "finish", reason: "tool_use" },
  ];
}

function chunksForText(text: string): StreamChunk[] {
  return [
    { type: "block-start", index: 0, blockType: "text" },
    { type: "text-delta", index: 0, text },
    { type: "block-end", index: 0 },
    { type: "usage", usage: { inputTokens: 10, outputTokens: 5 } },
    { type: "finish", reason: "end_turn" },
  ];
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("Issue #5 / ADR-0010 输入面限制与凭证登记口径", () => {
  it("默认 grep 与 glob 跳过受保护凭证文件，但普通源码与 .env.example 仍可正常检索", async () => {
    const cwd = makeTempProject();
    writeFileSync(join(cwd, "server.key"), `PRIVATE ${FAKE_SECRET}\n`, "utf8");
    const redactor = createCredentialRedactor({ dirs: [cwd] });

    const tracePath = join(cwd, "traces", "main.jsonl");
    const log = new EventLog(tracePath, { redactor });
    const lineOut = new PassThrough();
    const rl = readline.createInterface({ input: new PassThrough(), output: lineOut });
    let renderedLineText = "";
    const origStdoutWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string | Uint8Array) => {
      renderedLineText += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
      return true;
    }) as typeof process.stdout.write;
    const renderer = new CliRenderer(rl);
    const store = new ViewModelStore(renderer, log.persisted());
    const unsub = log.subscribe((e) => store.append(e));

    try {
      startSession(log, {
        sessionId: "s1",
        providerName: "scripted",
        model: "test-model",
        cwd,
        mode: "repl",
        systemPrompt: "sys",
        credentialProtection: { version: CREDENTIAL_PROTECTION_VERSION },
      });
      log.append("user/message", { message: { role: "user", content: "find DEMO_API_KEY" } });

      const provider = new ScriptedProvider([
        chunksForToolUse("c1", "grep", { pattern: "DEMO_API_KEY" }),
        chunksForText("found in config"),
      ]);
      const contextManager = new ContextManager(log, { summarize: async () => "summary", redactor });
      const deps: LoopDeps = {
        log,
        contextManager,
        provider,
        tools: [new GrepTool({ cwd, redactor }), new GlobTool({ cwd, redactor })],
        gate: new AutoGate(),
        systemPrompt: "sys",
        redactor,
      };

      const reason = await runTurn(deps, new AbortController().signal);
      expect(reason).toBe("completed");

      // 1. 内存事件流、落盘 JSONL、下一轮请求体、行式渲染、TUI ViewModel 均无假值
      assertNoSecretInEvents(log.persisted(), FAKE_SECRET, "event-log");
      assertNoSecretInText(readFileSync(tracePath, "utf8"), FAKE_SECRET, "jsonl-disk");
      assertNoSecretInText(JSON.stringify(provider.calls[1]!.messages), FAKE_SECRET, "next-request");
      assertNoSecretInText(renderedLineText, FAKE_SECRET, "line-renderer");
      assertNoSecretInText(JSON.stringify(buildViewModel(log.persisted())), FAKE_SECRET, "tui-view-model");

      // 2. 普通源码与 .env.example 仍可正常检索，且短值（3000 / true）不被误伤
      const toolResult = log.persisted().find((e) => e.type === "tool/result")!;
      const content = (toolResult.data as { content: string }).content;
      expect(content).toContain("src/config.ts");
      expect(content).toContain(".env.example");
      expect(content).not.toContain(".env:1:");

      // 3. glob 同样跳过 .env 与 server.key，保留 .env.example 与源码
      const globOut = await new GlobTool({ cwd, redactor }).invoke({ pattern: "**/*" });
      expect(globOut.content).toContain("src/config.ts");
      expect(globOut.content).toContain(".env.example");
      expect(globOut.content).not.toMatch(/(^|\n)\.env(\n|$)/);
      expect(globOut.content).not.toContain("server.key");
    } finally {
      process.stdout.write = origStdoutWrite;
      unsub();
      rl.close();
    }
  });

  it("短值不误伤：.env 中 PORT=3000、DEBUG=true 不进入登记表，普通源码数字与布尔原样保留", () => {
    const cwd = makeTempProject();
    const redactor = createCredentialRedactor({ dirs: [cwd] });
    expect(redactor.redactText(`port=3000 debug=true key=${FAKE_SECRET}`)).toBe(
      `port=3000 debug=true key=${REDACTED_PLACEHOLDER}`,
    );
  });

  it("权限层：显式读工作区受保护文件降 ask，写操作不误判 deny，默认工作区搜索仍 allow", () => {
    const cwd = makeTempProject();
    const ctx = { cwd, home: "/tmp/fake-home" };

    expect(evaluateCall("str_replace_editor", { command: "view", path: ".env" }, ctx)).toEqual({
      kind: "ask",
      ruleId: "ask:protected-file-read",
    });
    expect(evaluateCall("str_replace_editor", { command: "view", path: ".env.local" }, ctx).kind).toBe("ask");
    expect(evaluateCall("grep", { pattern: "DEMO", path: ".env" }, ctx).kind).toBe("ask");
    expect(evaluateCall("bash", { command: "cat .env" }, ctx).kind).toBe("ask");
    expect(evaluateCall("bash", { command: "head -n 5 .npmrc" }, ctx).kind).toBe("ask");

    // 写工作区 .env 不误变成无条件 deny；默认目录 grep 仍 allow（遍历跳过）
    expect(evaluateCall("str_replace_editor", { command: "str_replace", path: ".env" }, ctx).kind).not.toBe("deny");
    expect(evaluateCall("grep", { pattern: "DEMO_API_KEY" }, ctx).kind).toBe("allow");
    // 模板文件仍放行
    expect(evaluateCall("str_replace_editor", { command: "view", path: ".env.example" }, ctx).kind).toBe("allow");
    expect(isProtectedProjectFile(".env.example")).toBe(false);
    expect(isProtectedProjectFile(".env.production")).toBe(true);
    expect(isProtectedProjectFile("certs/private.pem")).toBe(true);
  });

  it("Bash 子进程环境净化：剔除敏感变量名与含已知凭证值的自定义变量，保留 PATH 等工具链变量", async () => {
    const cwd = makeTempProject();
    const redactor = new CredentialRedactor([FAKE_SECRET]);
    const prevKey = process.env.DEMO_API_KEY;
    const prevAlias = process.env.UNUSUAL_HOLDER_VAR;
    process.env.DEMO_API_KEY = FAKE_SECRET;
    process.env.UNUSUAL_HOLDER_VAR = `prefix-${FAKE_SECRET}`;
    try {
      const sanitized = sanitizeChildEnv(process.env, redactor);
      expect(sanitized.DEMO_API_KEY).toBeUndefined();
      expect(sanitized.UNUSUAL_HOLDER_VAR).toBeUndefined();
      expect(sanitized.PATH).toBe(process.env.PATH);

      const bash = new PersistentBashTool({ cwd, redactor });
      const res = await bash.invoke({
        command: 'printf "k=%s|a=%s|p=%s" "$DEMO_API_KEY" "$UNUSUAL_HOLDER_VAR" "${PATH:+ok}"',
      });
      expect(res.isError).not.toBe(true);
      assertNoSecretInText(res.content, FAKE_SECRET, "bash-env");
      expect(res.content).toContain("k=|a=|p=ok");
    } finally {
      if (prevKey === undefined) delete process.env.DEMO_API_KEY;
      else process.env.DEMO_API_KEY = prevKey;
      if (prevAlias === undefined) delete process.env.UNUSUAL_HOLDER_VAR;
      else process.env.UNUSUAL_HOLDER_VAR = prevAlias;
    }
  });
});

describe("Issue #5 / ADR-0010 统一前置脱敏（截断、流式、报错、压缩、子 Agent）", () => {
  it("200k 长输出假密钥精确骑在 8k（工具）与 16k（loop）切点时，前后半截均不残留", async () => {
    const cwd = makeTempProject();
    const redactor = new CredentialRedactor([FAKE_SECRET]);

    // ① 工具 16k 截断切点（8000 字符）：精确扣除 "huge.txt:1:" 前缀（11 字符）
    const prefixLen = "huge.txt:1:".length;
    const padLeft8k = "A".repeat(8000 - prefixLen - FAKE_HALF_A.length);
    writeFileSync(join(cwd, "huge.txt"), `${padLeft8k}${FAKE_SECRET}${"B".repeat(200_000)}\n`, "utf8");

    // 反向确认：无 redactor 时切点确实会残留前半截（证明测试切点精确对齐）
    const rawOut = await new GrepTool({ cwd }).invoke({ pattern: "A+", path: "huge.txt" });
    expect(rawOut.content.includes(FAKE_HALF_A)).toBe(true);

    // 启用 redactor 后：完整串与前后半截全部消失
    const safeOut = await new GrepTool({ cwd, redactor }).invoke({ pattern: "A+", path: "huge.txt" });
    assertNoSecretInText(safeOut.content, FAKE_SECRET, "grep-8k-full");
    assertNoSecretInText(safeOut.content, FAKE_HALF_A, "grep-8k-half-a");
    assertNoSecretInText(safeOut.content, FAKE_HALF_B, "grep-8k-half-b");
    expect(safeOut.content).toContain(REDACTED_PLACEHOLDER);

    // ② loop 32k 截断切点（16000 字符）
    const hugeToolPayload = `${"C".repeat(16_000 - FAKE_HALF_A.length)}${FAKE_SECRET}${"D".repeat(200_000)}`;
    const hugeTool: Tool = {
      name: "huge_tool",
      description: "returns 200k",
      parameters: { type: "object", properties: {} },
      invoke: async () => ({ content: hugeToolPayload }),
    };
    const log = new EventLog(null, { redactor });
    log.append("user/message", { message: { role: "user", content: "run huge" } });
    const provider = new ScriptedProvider([chunksForToolUse("c1", "huge_tool", {}), chunksForText("ok")]);
    await runTurn(
      {
        log,
        contextManager: new ContextManager(log, { summarize: async () => "s", redactor }),
        provider,
        tools: [hugeTool],
        gate: new AutoGate(),
        systemPrompt: "sys",
        redactor,
      },
      new AbortController().signal,
    );
    const resEvent = log.persisted().find((e) => e.type === "tool/result")!;
    const resText = (resEvent.data as { content: string }).content;
    assertNoSecretInText(resText, FAKE_SECRET, "loop-16k-full");
    assertNoSecretInText(resText, FAKE_HALF_A, "loop-16k-half-a");
    assertNoSecretInText(resText, FAKE_HALF_B, "loop-16k-half-b");
    assertNoSecretInText(JSON.stringify(provider.calls[1]!.messages), FAKE_HALF_A, "loop-16k-next-req");
  });

  it("流式跨 chunk 广播 + 异常中断：实时终端订阅与 agent/error 均不泄露假密钥", async () => {
    const redactor = new CredentialRedactor([FAKE_SECRET]);
    const log = new EventLog(null, { redactor });
    log.append("user/message", { message: { role: "user", content: "stream" } });

    let liveStreamed = "";
    log.subscribe((e) => {
      if (e.type === "assistant/chunk") {
        const chunk = e.data as StreamChunk;
        if (chunk.type === "text-delta") liveStreamed += chunk.text;
      }
    });

    const p1 = FAKE_SECRET.slice(0, 10);
    const p2 = FAKE_SECRET.slice(10, 20);
    const p3 = FAKE_SECRET.slice(20);
    const provider = new ScriptedProvider([
      async function* () {
        yield { type: "block-start", index: 0, blockType: "text" };
        yield { type: "text-delta", index: 0, text: `token=${p1}` };
        yield { type: "text-delta", index: 0, text: p2 };
        yield { type: "text-delta", index: 0, text: `${p3}!` };
        throw new Error(`upstream failed echoing ${FAKE_SECRET}`);
      },
    ]);

    const reason = await runTurn(
      {
        log,
        contextManager: new ContextManager(log, { summarize: async () => "s", redactor }),
        provider,
        tools: [],
        gate: new AutoGate(),
        systemPrompt: "sys",
        redactor,
      },
      new AbortController().signal,
    );
    expect(reason).toBe("error");
    assertNoSecretInText(liveStreamed, FAKE_SECRET, "live-chunk-full");
    assertNoSecretInText(liveStreamed, FAKE_HALF_A, "live-chunk-half-a");
    assertNoSecretInText(liveStreamed, FAKE_HALF_B, "live-chunk-half-b");
    expect(liveStreamed).toContain(`token=${REDACTED_PLACEHOLDER}!`);
    assertNoSecretInEvents(log.persisted(), FAKE_SECRET, "stream-error-events");
  });

  it("执行原文与事件副本分离：gate 与 tool.invoke 收到原文，预览/事件/下轮请求拿到脱敏副本", async () => {
    const redactor = new CredentialRedactor([FAKE_SECRET]);
    const log = new EventLog(null, { redactor });
    log.append("user/message", { message: { role: "user", content: "call tool" } });

    let gateReceived: PermissionCallInfo | undefined;
    let invokedInput: Record<string, unknown> | undefined;
    const captureGate: PermissionGate = {
      async request(info) {
        gateReceived = info;
        return { kind: "allow", auto: true, source: "yes" };
      },
    };
    const echoTool: Tool = {
      name: "echo_tool",
      description: "echo",
      parameters: { type: "object", properties: {} },
      invoke: async (input) => {
        invokedInput = { ...input };
        return { content: `ok:${String(input.token)}` };
      },
    };
    // 故意把假密钥放在 200 字符预览切点上
    const pad = "x".repeat(185 - FAKE_HALF_A.length);
    const provider = new ScriptedProvider([
      chunksForToolUse("c1", "echo_tool", { note: pad, token: FAKE_SECRET }),
      chunksForText("done"),
    ]);

    await runTurn(
      {
        log,
        contextManager: new ContextManager(log, { summarize: async () => "s", redactor }),
        provider,
        tools: [echoTool],
        gate: captureGate,
        systemPrompt: "sys",
        redactor,
      },
      new AbortController().signal,
    );

    // 规则引擎与执行拿到原文（绝不原地改坏执行语义）
    expect((gateReceived!.input as { token: string }).token).toBe(FAKE_SECRET);
    expect(invokedInput!.token).toBe(FAKE_SECRET);
    // 面向人的预览与所有持久事件、下一轮请求全部脱敏，且 200 字符切点无半截残留
    assertNoSecretInText(gateReceived!.inputPreview, FAKE_SECRET, "preview-full");
    assertNoSecretInText(gateReceived!.inputPreview, FAKE_HALF_A, "preview-half-a");
    assertNoSecretInEvents(log.persisted(), FAKE_SECRET, "call-events");
    assertNoSecretInText(JSON.stringify(provider.calls[1]!.messages), FAKE_SECRET, "call-next-req");
  });

  it("报错路径：BlockAssembler 坏参数、工具异常与 Provider HTTP/SSE 错误均在截断前脱敏", async () => {
    const redactor = new CredentialRedactor([FAKE_SECRET]);

    // ① BlockAssembler 200 字符坏参数切点
    const assembler = new BlockAssembler((s) => redactor.redactText(s));
    assembler.push({ type: "block-start", index: 0, blockType: "tool_use", id: "b1", name: "bash" });
    assembler.push({
      type: "tool-call-delta",
      index: 0,
      argumentsDelta: `{bad:${"a".repeat(195 - FAKE_HALF_A.length)}${FAKE_SECRET}tail`,
    });
    assembler.push({ type: "block-end", index: 0 });
    const badBlock = assembler.blocks()[0] as { inputError?: string };
    expect(badBlock.inputError).toBeDefined();
    assertNoSecretInText(badBlock.inputError!, FAKE_SECRET, "bad-args-full");
    assertNoSecretInText(badBlock.inputError!, FAKE_HALF_A, "bad-args-half-a");

    // ② SSE 非 JSON 错误页 300 字符切点
    const ssePad = "z".repeat(295 - FAKE_HALF_A.length);
    const sseChunks = (async function* () {
      yield `data: ${ssePad}${FAKE_SECRET}end\n\n`;
    })();
    let sseErr = "";
    try {
      for await (const _ of parseSse(sseChunks, undefined, (s) => redactor.redactText(s))) {
        // unreachable
      }
    } catch (err) {
      sseErr = (err as Error).message;
    }
    assertNoSecretInText(sseErr, FAKE_SECRET, "sse-err-full");
    assertNoSecretInText(sseErr, FAKE_HALF_A, "sse-err-half-a");

    // ③ Provider HTTP 400 错误响应 500 字符切点
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(`${"e".repeat(495 - FAKE_HALF_A.length)}${FAKE_SECRET}tail`, { status: 400 })) as typeof fetch;
    try {
      const p = new AnthropicCompatProvider({
        apiKey: FAKE_SECRET,
        baseUrl: "https://example.invalid",
        model: "m",
        redactText: (s) => redactor.redactText(s),
      });
      let httpErr = "";
      try {
        for await (const _ of p.stream({ system: "s", messages: [], tools: [], maxTokens: 16 })) {
          // unreachable
        }
      } catch (err) {
        httpErr = (err as Error).message;
      }
      assertNoSecretInText(httpErr, FAKE_SECRET, "http-err-full");
      assertNoSecretInText(httpErr, FAKE_HALF_A, "http-err-half-a");
    } finally {
      globalThis.fetch = origFetch;
    }

    // ④ 参数解析 --api-key=<secret> 不回显原值
    let argErr = "";
    try {
      parseArgs([`--api-key=${FAKE_SECRET}`]);
    } catch (err) {
      expect(err).toBeInstanceOf(UnknownArgError);
      argErr = (err as Error).message;
    }
    assertNoSecretInText(argErr, FAKE_SECRET, "unknown-arg-error");
  });

  it("压缩摘要路径：摘要输入与摘要回显产物均脱敏，不泄露假密钥", async () => {
    const redactor = new CredentialRedactor([FAKE_SECRET]);
    const log = new EventLog(null, { redactor });
    log.append("user/message", { message: { role: "user", content: `old ${FAKE_SECRET} ${"m".repeat(3000)}` } });
    log.append("assistant/message", {
      message: { role: "assistant", content: [{ type: "text", text: "r1" }] },
      usage: { inputTokens: 100, outputTokens: 10 },
      stopReason: "end_turn",
      sourceEventSeqs: [],
    });
    log.append("user/message", { message: { role: "user", content: "next" } });
    log.append("assistant/message", {
      message: { role: "assistant", content: [{ type: "text", text: "r2" }] },
      usage: { inputTokens: 100, outputTokens: 10 },
      stopReason: "end_turn",
      sourceEventSeqs: [],
    });

    let capturedSummaryInput = "";
    const cm = new ContextManager(log, {
      compactAtTokens: 10,
      keepChars: 10,
      minDroppedChars: 10,
      redactor,
      summarize: async (conversation) => {
        capturedSummaryInput = conversation;
        // 模拟摘要模型试图回显凭证
        return `briefing echoing ${FAKE_SECRET}`;
      },
    });
    const derived = await cm.messages();
    assertNoSecretInText(capturedSummaryInput, FAKE_SECRET, "summary-input");
    assertNoSecretInEvents(log.persisted(), FAKE_SECRET, "compaction-events");
    assertNoSecretInText(JSON.stringify(derived), FAKE_SECRET, "compaction-derived");
  });

  it("子 Agent：主/子 JSONL 均脱敏，且 subagent/end 仅投影统计字段不夹带正文", async () => {
    const cwd = makeTempProject();
    const redactor = createCredentialRedactor({ dirs: [cwd] });
    const mainTrace = join(cwd, "traces", "main-sub.jsonl");
    const mainLog = new EventLog(mainTrace, { redactor });
    const pad = "S".repeat(8000 - FAKE_HALF_A.length);
    const provider = new ScriptedProvider([chunksForText(`${pad}${FAKE_SECRET}${"T".repeat(20_000)}`)]);
    const agent = new SubagentTool({
      cwd,
      sessionId: "main-sess",
      mainLog,
      provider,
      gate: new AutoGate(),
      tools: [],
      redactor,
    });

    const out = await agent.invoke({ task: `check ${FAKE_SECRET}` });
    const started = mainLog.persisted().find((e) => e.type === "subagent/started")!;
    const subTracePath = (started.data as { subTracePath: string }).subTracePath;
    const endEvent = mainLog.persisted().find((e) => e.type === "subagent/end")!;
    expect("text" in (endEvent.data as Record<string, unknown>)).toBe(false);

    // 主/子 JSONL 文件与返回值均无完整或半截假密钥
    assertNoSecretInText(out.content, FAKE_SECRET, "subagent-return-full");
    assertNoSecretInText(out.content, FAKE_HALF_A, "subagent-return-half-a");
    assertNoSecretInText(readFileSync(mainTrace, "utf8"), FAKE_SECRET, "subagent-main-jsonl");
    assertNoSecretInText(readFileSync(subTracePath, "utf8"), FAKE_SECRET, "subagent-sub-jsonl");
  });
});

describe("Issue #5 / ADR-0010 旧日志只读预检、恢复与离线 replay", () => {
  function writeLegacyLeakyTrace(cwd: string, includeTrailingTornLine = false): string {
    const tracePath = join(cwd, "traces", "legacy-leaky.jsonl");
    mkdirSync(join(cwd, "traces"), { recursive: true });
    const lines = [
      JSON.stringify({
        type: "session/start",
        seq: 1,
        time: "2026-08-20T00:00:00.000Z",
        v: 1,
        data: { sessionId: "old-1", provider: "scripted", model: "m", cwd, mode: "repl", systemPrompt: "sys" },
      }),
      JSON.stringify({
        type: "user/message",
        seq: 2,
        time: "2026-08-20T00:00:01.000Z",
        v: 1,
        data: { message: { role: "user", content: "hello" } },
      }),
      JSON.stringify({
        type: "assistant/message",
        seq: 3,
        time: "2026-08-20T00:00:02.000Z",
        v: 1,
        data: {
          message: { role: "assistant", content: [{ type: "tool_use", id: "u1", name: "grep", input: { pattern: "DEMO" } }] },
          usage: { inputTokens: 10, outputTokens: 5 },
          stopReason: "tool_use",
          sourceEventSeqs: [],
        },
      }),
      JSON.stringify({
        type: "tool/result",
        seq: 4,
        time: "2026-08-20T00:00:03.000Z",
        v: 1,
        data: { callId: "u1", toolName: "grep", content: `.env:1:DEMO_API_KEY=${FAKE_SECRET}`, isError: false, durationMs: 1 },
      }),
    ];
    const body = lines.join("\n") + "\n" + (includeTrailingTornLine ? '{"type":"torn"' : "");
    writeFileSync(tracePath, body, "utf8");
    return tracePath;
  }

  it("含假值的旧日志：非交互 resume/fork 直接拒绝且不截断/改写源文件、不泄露原值", async () => {
    const cwd = makeTempProject();
    const tracePath = writeLegacyLeakyTrace(cwd, true);
    const beforeBytes = readFileSync(tracePath);
    const redactor = createCredentialRedactor({ dirs: [cwd] });

    let stderrText = "";
    const res = await preflightTraceCredentials({
      action: "resume",
      filePath: tracePath,
      redactor,
      interactive: false,
      stderr: { write: (s) => (stderrText += s) },
    });

    expect(res.allowed).toBe(false);
    expect(res.inspection.matchedEvents).toBe(1);
    expect(res.inspection.hitsByType).toEqual({ "tool/result": 1 });
    expect(res.inspection.unprotectedLegacy).toBe(true);
    // 警告只含事件类型与数量，不含假密钥
    expect(stderrText).toContain("tool/result(1)");
    assertNoSecretInText(stderrText, FAKE_SECRET, "preflight-stderr");
    // 物理文件逐字节未被改动（未截断撕裂尾行，不批量改写历史）
    expect(readFileSync(tracePath).equals(beforeBytes)).toBe(true);
  });

  it("fork 预检按实际切点前缀判定：切在泄露之前放行（仅提示旧日志无标记），含泄露则拦截", async () => {
    const cwd = makeTempProject();
    const tracePath = writeLegacyLeakyTrace(cwd);
    const redactor = createCredentialRedactor({ dirs: [cwd] });

    // 切点 seq <= 2 不含 seq 4 的泄露：允许，但提示旧日志无保护标记
    let warnBefore = "";
    const beforeLeak = await preflightTraceCredentials({
      action: "fork",
      filePath: tracePath,
      redactor,
      upToSeq: 2,
      interactive: false,
      stderr: { write: (s) => (warnBefore += s) },
    });
    expect(beforeLeak.allowed).toBe(true);
    expect(beforeLeak.inspection.matchedEvents).toBe(0);
    expect(beforeLeak.inspection.unprotectedLegacy).toBe(true);
    expect(warnBefore).toContain("缺少保护标记");

    // 切点 seq <= 4 含泄露：非交互拦截，不创建目标文件
    const targetFork = join(cwd, "traces", "should-not-exist.jsonl");
    const withLeak = await preflightTraceCredentials({
      action: "fork",
      filePath: tracePath,
      redactor,
      upToSeq: 4,
      interactive: false,
      stderr: { write: () => {} },
    });
    expect(withLeak.allowed).toBe(false);
    expect(existsSync(targetFork)).toBe(false);

    // 交互模式：用户拒绝则拦截，显式确认才放行
    const denied = await preflightTraceCredentials({
      action: "resume",
      filePath: tracePath,
      redactor,
      interactive: true,
      stderr: { write: () => {} },
      confirm: async () => false,
    });
    expect(denied.allowed).toBe(false);

    const confirmed = await preflightTraceCredentials({
      action: "resume",
      filePath: tracePath,
      redactor,
      interactive: true,
      stderr: { write: () => {} },
      confirm: async () => true,
    });
    expect(confirmed.allowed).toBe(true);
  });

  it("恢复合成 unknownResultText 在 400 字符切点前脱敏，离线 replay 不调用模型且确定性通过", () => {
    const cwd = makeTempProject();
    const redactor = new CredentialRedactor([FAKE_SECRET]);
    const tracePath = join(cwd, "traces", "interrupted.jsonl");
    const log = new EventLog(tracePath);
    startSession(log, {
      sessionId: "s-int",
      providerName: "scripted",
      model: "m",
      cwd,
      mode: "repl",
      systemPrompt: "sys",
      credentialProtection: { version: CREDENTIAL_PROTECTION_VERSION },
    });
    log.append("user/message", { message: { role: "user", content: "do" } });
    const rawInput = { pad: "p".repeat(385 - FAKE_HALF_A.length), secret: FAKE_SECRET };
    log.append("assistant/message", {
      message: { role: "assistant", content: [{ type: "tool_use", id: "u1", name: "bash", input: { cmd: "x" } }] },
      usage: { inputTokens: 1, outputTokens: 1 },
      stopReason: "tool_use",
      sourceEventSeqs: [],
    });
    log.append("tool/started", { callId: "u1", toolName: "bash", input: rawInput });

    const forkTarget = join(cwd, "traces", "forked.jsonl");
    forkToFile(tracePath, forkTarget);
    const resumedLog = new EventLog(forkTarget, { load: true, redactor });
    resumeSession(resumedLog, { reason: "fork", redactor });

    const synthetic = resumedLog.persisted().find((e) => e.type === "tool/result")!;
    const syntheticContent = (synthetic.data as { content: string }).content;
    assertNoSecretInText(syntheticContent, FAKE_SECRET, "unknown-result-full");
    assertNoSecretInText(syntheticContent, FAKE_HALF_A, "unknown-result-half-a");

    // 离线 replay 不调模型、按原始流验证通过
    const report = replayTrace(forkTarget);
    expect(report.ok).toBe(true);
  });

  it("独立验证摘要序列化 300/400 字符切点脱敏（直接构造含原始凭证的历史日志）", async () => {
    const redactor = new CredentialRedactor([FAKE_SECRET]);
    // 故意用不带 redactor 的 EventLog 模拟含历史原文的旧流，独立验证 ContextManager 序列化防线
    const log = new EventLog(null);
    log.append("user/message", { message: { role: "user", content: "start" } });
    const argPad = "k".repeat(280 - FAKE_HALF_A.length);
    const resPad = "r".repeat(395 - FAKE_HALF_A.length);
    log.append("assistant/message", {
      message: {
        role: "assistant",
        content: [{ type: "tool_use", id: "t1", name: "bash", input: { cmd: `${argPad}${FAKE_SECRET}tail` } }],
      },
      usage: { inputTokens: 100, outputTokens: 10 },
      stopReason: "tool_use",
      sourceEventSeqs: [],
    });
    log.append("tool/result", {
      callId: "t1",
      toolName: "bash",
      content: `${resPad}${FAKE_SECRET}${"x".repeat(3000)}`,
      isError: false,
      durationMs: 1,
    });
    log.append("assistant/message", {
      message: { role: "assistant", content: [{ type: "text", text: "after" }] },
      usage: { inputTokens: 100, outputTokens: 10 },
      stopReason: "end_turn",
      sourceEventSeqs: [],
    });

    let called = false;
    let summaryInput = "";
    const cm = new ContextManager(log, {
      compactAtTokens: 10,
      keepChars: 10,
      minDroppedChars: 10,
      redactor,
      summarize: async (conv) => {
        called = true;
        summaryInput = conv;
        return "compact ok";
      },
    });
    await cm.messages();
    expect(called).toBe(true);
    assertNoSecretInText(summaryInput, FAKE_SECRET, "summary-cut-full");
    assertNoSecretInText(summaryInput, FAKE_HALF_A, "summary-cut-half-a");
    assertNoSecretInText(summaryInput, FAKE_HALF_B, "summary-cut-half-b");
  });

  it("CLI 端到端装配顺序：非交互 --fork 与 --resume 命中已知凭证旧日志直接退出码 2，不改源文件也不建目标文件", () => {
    const cwd = makeTempProject();
    const tracePath = writeLegacyLeakyTrace(cwd, true);
    const beforeBytes = readFileSync(tracePath);
    const targetFork = join(cwd, "traces", "cli-fork-target.jsonl");
    const moBin = join(process.cwd(), "bin", "mo.js");

    const runCli = (args: string[]) => {
      try {
        execFileSync(process.execPath, [moBin, ...args], {
          cwd,
          env: { ...process.env, MO_API_KEY: FAKE_SECRET },
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        });
        return { exitCode: 0, stderr: "" };
      } catch (err) {
        const e = err as { status?: number; stderr?: string };
        return { exitCode: e.status ?? -1, stderr: e.stderr ?? "" };
      }
    };

    const forkRes = runCli(["--fork", tracePath, "--trace", targetFork, "-p", "continue"]);
    expect(forkRes.exitCode).toBe(2);
    expect(forkRes.stderr).toContain("tool/result(1)");
    assertNoSecretInText(forkRes.stderr, FAKE_SECRET, "cli-fork-stderr");
    expect(readFileSync(tracePath).equals(beforeBytes)).toBe(true);
    expect(existsSync(targetFork)).toBe(false);

    const resumeRes = runCli(["--resume", tracePath, "-p", "continue"]);
    expect(resumeRes.exitCode).toBe(2);
    expect(resumeRes.stderr).toContain("tool/result(1)");
    assertNoSecretInText(resumeRes.stderr, FAKE_SECRET, "cli-resume-stderr");
    expect(readFileSync(tracePath).equals(beforeBytes)).toBe(true);
  });
});

describe("GPT 评审阻断项回归测试（#1–#11）", () => {
  it("#1 无下划线/驼峰凭据变量名（PGPASSWORD / DBPASSWORD / GitHubToken）均命中登记与环境净化", () => {
    expect(isCredentialEnvName("PGPASSWORD")).toBe(true);
    expect(isCredentialEnvName("DBPASSWORD")).toBe(true);
    expect(isCredentialEnvName("GitHubToken")).toBe(true);
    expect(isCredentialEnvName("PUBLIC_KEY")).toBe(false);
    expect(isCredentialEnvName("MAX_TOKENS")).toBe(false);

    const env: NodeJS.ProcessEnv = {
      PATH: "/usr/bin",
      PGPASSWORD: FAKE_SECRET,
      DBPASSWORD: `${FAKE_SECRET}-db`,
      GitHubToken: `${FAKE_SECRET}-gh`,
    };
    const redactor = createCredentialRedactor({ env });
    expect(redactor.containsKnownCredential(FAKE_SECRET)).toBe(true);
    expect(redactor.containsKnownCredential(`${FAKE_SECRET}-db`)).toBe(true);
    expect(redactor.containsKnownCredential(`${FAKE_SECRET}-gh`)).toBe(true);

    const clean = sanitizeChildEnv(env, redactor);
    expect(clean.PGPASSWORD).toBeUndefined();
    expect(clean.DBPASSWORD).toBeUndefined();
    expect(clean.GitHubToken).toBeUndefined();
    expect(clean.PATH).toBe("/usr/bin");
  });

  it("#2 Bash 输入重定向读取受保护文件（cat < .npmrc / head < .env / wc < server.key）降级 ask", () => {
    const cwd = makeTempProject();
    const ctx = { cwd, home: "/tmp/fake-home" };

    expect(evaluateCall("bash", { command: "cat < .npmrc" }, ctx)).toEqual({
      kind: "ask",
      ruleId: "ask:protected-file-read",
    });
    expect(evaluateCall("bash", { command: "head < .env" }, ctx).kind).toBe("ask");
    expect(evaluateCall("bash", { command: "wc < server.key" }, ctx).kind).toBe("ask");
    expect(evaluateCall("bash", { command: "cat < ~/.ssh/id_rsa" }, ctx)).toEqual({
      kind: "ask",
      ruleId: "ask:sensitive-read",
    });
    expect(evaluateCall("bash", { command: "cat < src/config.ts" }, ctx).kind).toBe("allow");
  });

  it("#3 短凭证碰撞协议键/枚举（message / assistant / tool_use）不破坏事件结构与预检", async () => {
    const redactor = new CredentialRedactor(["message", "assistant", "tool_use"]);
    const log = new EventLog(null, { redactor });
    log.append("user/message", { message: { role: "user", content: "say message now" } });
    log.append("assistant/message", {
      message: {
        role: "assistant",
        content: [{ type: "tool_use", id: "c1", name: "grep", input: { pattern: "tool_use" } }],
      },
      usage: { inputTokens: 10, outputTokens: 5 },
      stopReason: "tool_use",
      sourceEventSeqs: [],
    });

    // deriveMessages 必须正常解析，协议键与枚举未被改坏
    const msgs = deriveMessages(log.persisted());
    expect(msgs[0]).toEqual({ role: "user", content: `say ${REDACTED_PLACEHOLDER} now` });
    expect(msgs[1]!.role).toBe("assistant");
    const blocks = msgs[1]!.content as Array<{ type: string; input?: { pattern?: string } }>;
    expect(blocks[0]!.type).toBe("tool_use");
    expect(blocks[0]!.input!.pattern).toBe(REDACTED_PLACEHOLDER);

    // 不含真实载荷命中的旧日志不会因为固定协议键名 "message" 被误报
    const cwd = makeTempProject();
    const cleanTrace = join(cwd, "traces", "clean.jsonl");
    const cleanLog = new EventLog(cleanTrace);
    startSession(cleanLog, {
      sessionId: "s-clean",
      providerName: "p",
      model: "m",
      cwd,
      mode: "repl",
      systemPrompt: "sys",
      credentialProtection: { version: CREDENTIAL_PROTECTION_VERSION },
    });
    cleanLog.append("user/message", { message: { role: "user", content: "hello world" } });
    const pre = await preflightTraceCredentials({
      action: "resume",
      filePath: cleanTrace,
      redactor,
      interactive: false,
      stderr: { write: () => {} },
    });
    expect(pre.allowed).toBe(true);
    expect(pre.inspection.matchedEvents).toBe(0);
  });

  it("#4 多行已知凭证在 grep 与 str_replace_editor view 拆行前脱敏并保持后续源码行号不变", async () => {
    const cwd = makeTempProject();
    const multilineSecret = ["BEGIN-SYNTH-BLOCK", "lineTwoSecret987654", "END-SYNTH-BLOCK"].join("\n");
    writeFileSync(
      join(cwd, "fixture.txt"),
      `header\n${multilineSecret}\nafter-marker\n`,
      "utf8",
    );
    const redactor = new CredentialRedactor([multilineSecret]);

    const grepOut = await new GrepTool({ cwd, redactor }).invoke({ pattern: ".", path: "fixture.txt" });
    assertNoSecretInText(grepOut.content, "BEGIN-SYNTH-BLOCK", "grep-multiline-1");
    assertNoSecretInText(grepOut.content, "lineTwoSecret987654", "grep-multiline-2");
    assertNoSecretInText(grepOut.content, "END-SYNTH-BLOCK", "grep-multiline-3");
    // 原始第 5 行（after-marker）行号保持不变
    expect(grepOut.content).toContain("fixture.txt:5:after-marker");

    const editor = new StrReplaceEditorTool({ cwd, redactor });
    const viewOut = await editor.invoke({ command: "view", path: "fixture.txt", offset: 2, limit: 4 });
    assertNoSecretInText(viewOut.content, "lineTwoSecret987654", "view-multiline-2");
    expect(viewOut.content).toContain("5\tafter-marker");
  });

  it("#5 & #11 流式脱敏：共享前缀/中缀长短凭证不泄露长凭证尾巴，且不拆开 UTF-16 emoji 代理对", () => {
    // 共享前缀：短凭证 demo1234 + 长凭证 demo1234-abcdef987654
    const rPrefix = new CredentialRedactor(["demo1234", "demo1234-abcdef987654"]);
    const s1 = rPrefix.createStreamRedactor();
    const out1 = s1.push("pre:") + s1.push("demo1234") + s1.push("-abcdef987654") + s1.push(":post") + s1.flush();
    expect(out1).toBe(`pre:${REDACTED_PLACEHOLDER}:post`);

    // 短凭证嵌在长凭证中段
    const rInfix = new CredentialRedactor(["1234", "demo1234-abcdef987654"]);
    const s2 = rInfix.createStreamRedactor();
    const out2 = s2.push("demo1234") + s2.push("-abcdef987654") + s2.flush();
    expect(out2).toBe(REDACTED_PLACEHOLDER);

    // UTF-16 代理对安全：长度为 8 的凭证 + `😀abcdef`（长度 8），chunk 输出不得产生孤立代理项
    const rEmoji = new CredentialRedactor(["secret88"]);
    const s3 = rEmoji.createStreamRedactor();
    const chunkA = s3.push("😀abcdef");
    const chunkB = s3.flush();
    // 检查每一段输出都不含孤立高低代理项（U+D800-U+DFFF）
    const hasLoneSurrogate = (s: string) => /(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(s);
    expect(hasLoneSurrogate(chunkA)).toBe(false);
    expect(hasLoneSurrogate(chunkB)).toBe(false);
    expect(chunkA + chunkB).toBe("😀abcdef");
  });

  it("#6 缺值参数后跟 --api-key=<secret> 不回显原值", () => {
    let msg = "";
    try {
      parseArgs(["--model", `--api-key=${FAKE_SECRET}`]);
    } catch (err) {
      msg = (err as Error).message;
    }
    expect(msg.length).toBeGreaterThan(0);
    assertNoSecretInText(msg, FAKE_SECRET, "needValue-sensitive-arg");
    expect(msg).toContain(`--api-key=${REDACTED_PLACEHOLDER}`);
  });

  it("#8 已脱敏 baseUrl 恢复时一律显式拒绝（防占位符连接与不同端点脱敏碰撞）", () => {
    const redactor = new CredentialRedactor(["tenant01", "tenant02"]);
    const redactedStored = redactor.redactText("https://tenant01.example");
    expect(redactedStored).toBe(`https://${REDACTED_PLACEHOLDER}.example`);

    // 即使传入脱敏后字符串相同的另一端点 tenant02，也不能凭有损脱敏结果放行
    const collision = resolveResumedBaseUrl(redactedStored, "https://tenant02.example", "https://default.example", redactor);
    expect(collision.ok).toBe(false);

    // 传回原端点或省略参数同样显式拒绝，绝不把占位符作为真实地址连接
    const same = resolveResumedBaseUrl(redactedStored, "https://tenant01.example", "https://default.example", redactor);
    expect(same.ok).toBe(false);
    const omitted = resolveResumedBaseUrl(redactedStored, undefined, "https://default.example", redactor);
    expect(omitted.ok).toBe(false);
  });

  it("#9 动态工具参数中的数值标量凭证在写入与旧日志预检中均被保护，协议统计数字不受影响", async () => {
    const numericSecret = "987654321";
    const redactor = new CredentialRedactor([numericSecret]);
    const cwd = makeTempProject();
    const tracePath = join(cwd, "traces", "num-cred.jsonl");

    // 写入脱敏：tool_use.input 与 tool/started.input 的数值标量被替换，但 usage 统计数字不被破坏
    const log = new EventLog(tracePath, { redactor });
    log.append("assistant/message", {
      message: {
        role: "assistant",
        content: [{ type: "tool_use", id: "n1", name: "auth_tool", input: { pin: 987654321, ok: 42 } }],
      },
      usage: { inputTokens: 987654321, outputTokens: 5 },
      stopReason: "tool_use",
      sourceEventSeqs: [],
    });
    log.append("tool/started", { callId: "n1", toolName: "auth_tool", input: { pin: 987654321 } });
    const started = log.persisted().find((e) => e.type === "tool/started")!;
    expect((started.data as { input: { pin: unknown } }).input.pin).toBe(REDACTED_PLACEHOLDER);
    const asst = log.persisted().find((e) => e.type === "assistant/message")!;
    expect((asst.data as { usage: { inputTokens: number } }).usage.inputTokens).toBe(987654321);

    // 旧日志预检：未脱敏旧日志中仅数值参数含凭证时也能被检出拦截
    const legacyPath = join(cwd, "traces", "legacy-num.jsonl");
    const legacyLog = new EventLog(legacyPath);
    startSession(legacyLog, {
      sessionId: "s-num",
      providerName: "p",
      model: "m",
      cwd,
      mode: "repl",
      systemPrompt: "sys",
    });
    legacyLog.append("tool/started", { callId: "n1", toolName: "auth_tool", input: { pin: 987654321 } });
    const pre = await preflightTraceCredentials({
      action: "resume",
      filePath: legacyPath,
      redactor,
      interactive: false,
      stderr: { write: () => {} },
    });
    expect(pre.allowed).toBe(false);
    expect(pre.inspection.hitsByType).toEqual({ "tool/started": 1 });
  });

  it("#10 BlockAssembler 裸凭证非法 JSON 不泄露 V8 异常截取的凭证前缀", () => {
    const redactor = new CredentialRedactor([FAKE_SECRET]);
    const assembler = new BlockAssembler((s) => redactor.redactText(s));
    assembler.push({ type: "block-start", index: 0, blockType: "tool_use", id: "j1", name: "bash" });
    // 直接返回裸假密钥，V8 JSON.parse 原始异常会截取其前 ~10 字符
    assembler.push({ type: "tool-call-delta", index: 0, argumentsDelta: FAKE_SECRET });
    assembler.push({ type: "block-end", index: 0 });
    const block = assembler.blocks()[0] as { inputError?: string };
    expect(block.inputError).toBeDefined();
    assertNoSecretInText(block.inputError!, FAKE_SECRET, "raw-json-err-full");
    assertNoSecretInText(block.inputError!, FAKE_SECRET.slice(0, 8), "raw-json-err-prefix");
    expect(block.inputError).toContain(REDACTED_PLACEHOLDER);
  });

  it("复核回归：旧版 subagent/end.text 与动态绑定字段（session/start.model、subagent/started）均被脱敏与预检覆盖", async () => {
    const cwd = makeTempProject();
    const redactor = new CredentialRedactor([FAKE_SECRET]);

    // ① 写入脱敏：session/start.model 与 subagent/started.model/subTracePath 均脱敏
    const liveLog = new EventLog(null, { redactor });
    startSession(liveLog, {
      sessionId: "s-bind",
      providerName: "p",
      model: FAKE_SECRET,
      cwd,
      mode: "repl",
      systemPrompt: "sys",
      credentialProtection: { version: CREDENTIAL_PROTECTION_VERSION },
    });
    liveLog.append("subagent/started", {
      prompt: "task",
      subTracePath: `/tmp/${FAKE_SECRET}.jsonl`,
      model: FAKE_SECRET,
      tools: [],
    });
    assertNoSecretInEvents(liveLog.persisted(), FAKE_SECRET, "dynamic-binding-fields");

    // ② 旧日志预检：兼容旧版 subagent/end 残留的 text 字段以及 session/start.model
    const legacyPath = join(cwd, "traces", "legacy-sub-text.jsonl");
    const rawLog = new EventLog(legacyPath);
    startSession(rawLog, {
      sessionId: "s-old-sub",
      providerName: "p",
      model: FAKE_SECRET,
      cwd,
      mode: "repl",
      systemPrompt: "sys",
    });
    rawLog.append("subagent/end", {
      reason: "completed",
      modelCalls: 1,
      inputTokens: 10,
      outputTokens: 5,
      text: `middle ${FAKE_SECRET} end`,
    });
    const pre = await preflightTraceCredentials({
      action: "fork",
      filePath: legacyPath,
      redactor,
      interactive: false,
      stderr: { write: () => {} },
    });
    expect(pre.allowed).toBe(false);
    expect(pre.inspection.hitsByType).toEqual({ "session/start": 1, "subagent/end": 1 });
  });

  it("复核回归：grep 保持原文正则匹配语义，且带末尾换行的多行凭证不污染下一行源码", async () => {
    const cwd = makeTempProject();
    const trailingNewlineSecret = ["BEGIN-SYNTH-NL", "midSecret87654321", "END-SYNTH-NL"].join("\n") + "\n";
    writeFileSync(
      join(cwd, "sample.txt"),
      `TOKEN=${FAKE_SECRET}\n${trailingNewlineSecret}after-marker\n`,
      "utf8",
    );
    const redactor = new CredentialRedactor([FAKE_SECRET, trailingNewlineSecret]);

    // 原文匹配 `^TOKEN=[A-Za-z0-9_]+$` 应命中，输出为脱敏值；搜 `REDACTED` 不应误报
    const grep = new GrepTool({ cwd, redactor });
    const hit = await grep.invoke({ pattern: "^TOKEN=[A-Za-z0-9_]+$", path: "sample.txt" });
    expect(hit.content).toBe(`sample.txt:1:TOKEN=${REDACTED_PLACEHOLDER}`);
    const noFalsePositive = await grep.invoke({ pattern: "REDACTED", path: "sample.txt" });
    expect(noFalsePositive.content).toContain("No matches");

    // 末尾带换行的多行凭证后紧接 after-marker：第 5 行保持干净，不被拼上 [REDACTED]
    const afterHit = await grep.invoke({ pattern: "^after-marker$", path: "sample.txt" });
    expect(afterHit.content).toBe("sample.txt:5:after-marker");
    const viewOut = await new StrReplaceEditorTool({ cwd, redactor }).invoke({ command: "view", path: "sample.txt" });
    assertNoSecretInText(viewOut.content, "midSecret87654321", "view-trailing-nl");
    expect(viewOut.content).toContain("     5\tafter-marker");
  });

  it("复核回归：流式跨起点部分重叠凭证（token=demo 与 demo-abcdef987654）归并脱敏不泄露长凭证尾巴", () => {
    const r = new CredentialRedactor(["token=demo", "demo-abcdef987654"]);
    const s = r.createStreamRedactor();
    const out = s.push("before ") + s.push("token=demo") + s.push("-abcdef987654") + s.push(" after") + s.flush();
    assertNoSecretInText(out, "abcdef987654", "stream-overlap-tail");
    expect(out).toBe(`before ${REDACTED_PLACEHOLDER} after`);
  });
});
