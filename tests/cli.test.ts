/**
 * CLI 装配层与交互层的回归测试。
 *
 * 钉的是两份曾真实失守的契约：
 * - session/start 必须带全文 systemPrompt（M2 replay 的必要条件，经 startSession 导出测试）；
 * - 权限提问在 signal 中止与 stdin 关闭（EOF）时都必须立即收场——不遗留挂起 Promise。
 */
import { describe, expect, it } from "vitest";
import { EventEmitter } from "node:events";
import type { Interface } from "node:readline/promises";
import { envPositiveInt, InvalidEnvValueError } from "../src/cli.ts";
import { startSession } from "../src/core/session.ts";
import { EventLog } from "../src/core/event-log.ts";
import { CliRenderer } from "../src/render/cli.ts";

/** 最小 readline 假件：CliRenderer 只依赖 on('line') / on('close') */
function fakeRl(): Interface {
  return new EventEmitter() as unknown as Interface;
}

describe("startSession", () => {
  it("systemPrompt 全文进 session/start（不截断）", () => {
    const log = new EventLog(null);
    const longPrompt = "PROMPT 正文。".repeat(500);
    startSession(log, {
      sessionId: "s1",
      providerName: "anthropic-compat",
      model: "test-model",
      cwd: "/tmp/x",
      mode: "repl",
      systemPrompt: longPrompt,
    });
    const event = log.persisted().find((e) => e.type === "session/start")!;
    expect((event.data as { systemPrompt: string }).systemPrompt).toBe(longPrompt);
  });

  it("baseUrl 可选：传入则落盘、缺省则字段不出现（旧流加法演进）", () => {
    const withUrl = new EventLog(null);
    startSession(withUrl, {
      sessionId: "s1", providerName: "p", model: "m", cwd: "/tmp/x", mode: "repl",
      systemPrompt: "s", baseUrl: "https://example.test/api",
    });
    const withData = withUrl.persisted().find((e) => e.type === "session/start")!.data as Record<string, unknown>;
    expect(withData.baseUrl).toBe("https://example.test/api");

    const withoutUrl = new EventLog(null);
    startSession(withoutUrl, {
      sessionId: "s2", providerName: "p", model: "m", cwd: "/tmp/x", mode: "subagent",
      systemPrompt: "s",
    });
    const withoutData = withoutUrl.persisted().find((e) => e.type === "session/start")!.data as Record<string, unknown>;
    expect("baseUrl" in withoutData).toBe(false);
    expect(withoutData.mode).toBe("subagent");
  });
});

describe("envPositiveInt（第六轮评审 F1）", () => {
  // 修复前行为：MO_COMPACT_AT=50k 之类 typo 解析为 NaN，比较恒 false，压缩被静默禁用无告警
  it("缺省与空串返回 fallback（视为未配置）", () => {
    delete process.env.MO_COMPACT_AT;
    expect(envPositiveInt("MO_COMPACT_AT", 50_000)).toBe(50_000);
    process.env.MO_COMPACT_AT = "";
    expect(envPositiveInt("MO_COMPACT_AT", 50_000)).toBe(50_000);
    delete process.env.MO_COMPACT_AT;
  });

  it("合法正整数解析", () => {
    process.env.MO_COMPACT_AT = "30000";
    expect(envPositiveInt("MO_COMPACT_AT", 50_000)).toBe(30_000);
    delete process.env.MO_COMPACT_AT;
  });

  it("非法值（typo/负数/零/小数/空白）明确报错，不静默落进 NaN 路径", () => {
    for (const bad of ["50k", "abc", "-5", "0", "1.5", " "]) {
      process.env.MO_COMPACT_AT = bad;
      expect(() => envPositiveInt("MO_COMPACT_AT", 50_000), `值「${bad}」应报错`).toThrow(InvalidEnvValueError);
    }
    delete process.env.MO_COMPACT_AT;
  });
});

describe("CliRenderer.ask", () => {
  it("y → true；n → false", async () => {
    const rl = fakeRl();
    const renderer = new CliRenderer(rl);
    const yes = renderer.ask({ toolName: "bash", inputPreview: "ls", input: { command: "ls" } });
    rl.emit("line", "y");
    expect(await yes).toBe(true);
    const no = renderer.ask({ toolName: "bash", inputPreview: "ls", input: { command: "ls" } });
    rl.emit("line", "n");
    expect(await no).toBe(false);
  });

  it("等待中 abort → 立即 false，无遗留等待", async () => {
    const rl = fakeRl();
    const renderer = new CliRenderer(rl);
    const controller = new AbortController();
    const pending = renderer.ask({ toolName: "bash", inputPreview: "ls", input: { command: "ls" } }, controller.signal);
    controller.abort();
    expect(await pending).toBe(false);
  });

  it("等待中 EOF（close）→ 立即 false；close 之后的提问直接 false 不再挂起", async () => {
    const rl = fakeRl();
    const renderer = new CliRenderer(rl);
    // 曾经的 bug：lineWaiter 只听 'line'，stdin 关闭后 'line' 永不再来，提问永远挂起
    const pending = renderer.ask({ toolName: "bash", inputPreview: "ls", input: { command: "ls" } });
    rl.emit("close");
    expect(await pending).toBe(false);
    // stdin 已死：后续任何提问必须立即失败而不是挂死进程
    await expect(renderer.ask({ toolName: "bash", inputPreview: "ls", input: { command: "ls" } })).resolves.toBe(false);
  });
});
