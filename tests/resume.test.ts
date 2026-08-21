import { describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventLog, readEventFile } from "../src/core/event-log.ts";
import { forkToFile, readSessionStart, resumeSession } from "../src/core/resume.ts";
import { deriveMessages } from "../src/core/derive.ts";
import type { AssistantMessageData, EventEnvelope } from "../src/core/types.ts";

/** 构造一条带尾部中断形态的事件流并落盘，返回文件路径与关键 seq */
function writeKilledSession(dir: string, variant: "unknown" | "not-started" | "clean"): string {
  const file = join(dir, "killed.jsonl");
  const log = new EventLog(file);
  log.append("session/start", { sessionId: "s-orig", provider: "p", model: "m", cwd: "/tmp", mode: "repl", systemPrompt: "ORIGINAL PROMPT" });
  log.append("user/message", { message: { role: "user", content: "跑个任务" } });
  log.append("assistant/message", {
    message: { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "bash", input: { command: "npm test" } }] },
    usage: { inputTokens: 10, outputTokens: 5 },
    stopReason: "tool_use",
    sourceEventSeqs: [],
  } satisfies AssistantMessageData);
  log.append("permission/request", { callId: "t1", toolName: "bash", inputPreview: "npm test" });
  log.append("permission/decision", { callId: "t1", decision: "allow", auto: true });
  if (variant === "unknown") {
    log.append("tool/started", { callId: "t1", toolName: "bash", input: { command: "npm test" } });
    // kill -9 发生在这里：副作用窗口内，无 tool/result
  }
  if (variant === "clean") {
    log.append("tool/started", { callId: "t1", toolName: "bash", input: { command: "npm test" } });
    log.append("tool/result", { callId: "t1", toolName: "bash", content: "ok", isError: false, durationMs: 5 });
    log.append("turn/end", { reason: "completed" });
  }
  // not-started：连 started 都没有（kill 发生在执行前）
  return file;
}

describe("resumeSession（M2 恢复）", () => {
  it("未知结果窗口：合成 origin=unknown 的 result，state/reset、context/inject、session/resume 全入流", () => {
    const dir = mkdtempSync(join(tmpdir(), "mo-resume-"));
    try {
      const file = writeKilledSession(dir, "unknown");
      const log = new EventLog(file, { load: true });
      const outcome = resumeSession(log, { reason: "resume" });

      expect(outcome.originalSessionId).toBe("s-orig");
      expect(outcome.systemPrompt).toBe("ORIGINAL PROMPT");
      expect(outcome.unknownResults).toEqual(["t1"]);
      expect(outcome.notStartedResults).toEqual([]);

      // 合成的 result 落在事实层：区分「结果未知」并引导验证副作用
      const synth = log.persisted().find((e) => e.type === "tool/result")!;
      expect(synth.data).toMatchObject({ callId: "t1", isError: true, origin: "unknown" });
      expect((synth.data as { content: string }).content).toContain("MAY OR MAY NOT");
      expect((synth.data as { content: string }).content).toContain("npm test");

      // 状态重置如实记录
      const resets = log.persisted().filter((e) => e.type === "state/reset");
      expect(resets.map((e) => (e.data as { scope: string }).scope)).toEqual(["bash-shell", "editor-viewedFiles"]);

      // session/resume 审计标记
      const resume = log.persisted().find((e) => e.type === "session/resume")!;
      expect(resume.data).toMatchObject({ originalSessionId: "s-orig", unknownResults: 1 });

      // derive：配对完整、恢复说明对模型可见（与合成的 unknown result 合并为同一条 user 消息）
      const messages = deriveMessages(log.persisted());
      const last = messages.at(-1)!;
      expect(last.role).toBe("user");
      expect(Array.isArray(last.content)).toBe(true);
      const blocks = last.content as Array<{ type: string; text?: string }>;
      expect(blocks[0]!.type).toBe("tool_result");
      const injectText = blocks.find((b) => b.type === "text")?.text ?? "";
      expect(injectText).toContain("resumed from the event log");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("未开始窗口：合成 origin=cancelled 的「未执行」result（与 unknown 明确区分）", () => {
    const dir = mkdtempSync(join(tmpdir(), "mo-resume2-"));
    try {
      const file = writeKilledSession(dir, "not-started");
      const log = new EventLog(file, { load: true });
      const outcome = resumeSession(log, { reason: "resume" });

      expect(outcome.unknownResults).toEqual([]);
      expect(outcome.notStartedResults).toEqual(["t1"]);
      const synth = log.persisted().find((e) => e.type === "tool/result")!;
      expect(synth.data).toMatchObject({ origin: "cancelled" });
      expect((synth.data as { content: string }).content).toContain("not executed");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("干净收尾的流：不合成任何 result，仍注入恢复说明与状态重置", () => {
    const dir = mkdtempSync(join(tmpdir(), "mo-resume3-"));
    try {
      const file = writeKilledSession(dir, "clean");
      const log = new EventLog(file, { load: true });
      const outcome = resumeSession(log, { reason: "resume" });
      expect(outcome.unknownResults).toEqual([]);
      expect(outcome.notStartedResults).toEqual([]);
      // 原有的 result 不被覆盖，也没有新增合成
      const results = log.persisted().filter((e) => e.type === "tool/result");
      expect(results).toHaveLength(1);
      expect((results[0]!.data as { content: string }).content).toBe("ok");
      // 恢复说明不提及 unknown 段落
      const inject = log.persisted().find((e) => e.type === "context/inject")!;
      expect((inject.data as { text: string }).text).not.toContain("UNKNOWN");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("恢复后继续 append：seq 连续、同一条流（落盘往返）", () => {
    const dir = mkdtempSync(join(tmpdir(), "mo-resume4-"));
    try {
      const file = writeKilledSession(dir, "clean");
      const log = new EventLog(file, { load: true });
      resumeSession(log, { reason: "resume" });
      const n = log.persisted().length;
      const next = log.append("user/message", { message: { role: "user", content: "继续" } });
      expect(next.seq).toBeGreaterThan(log.persisted()[n - 2]!.seq);

      // 再加载一次：两次恢复的事件都在流里，且第二次恢复可见第一次的 session/resume
      const log2 = new EventLog(file, { load: true });
      expect(log2.persisted().filter((e) => e.type === "session/resume")).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("撕裂尾行不阻断 readSessionStart（第四轮评审 F1——kill -9 恢复的前置检查）", () => {
    const dir = mkdtempSync(join(tmpdir(), "mo-r4f1-"));
    try {
      const file = join(dir, "torn.jsonl");
      const log = new EventLog(file);
      log.append("session/start", { sessionId: "s-orig", provider: "p", model: "m", cwd: dir, mode: "repl", systemPrompt: "中文提示词" });
      log.append("user/message", { message: { role: "user", content: "任务" } });
      // kill -9 撕裂尾行：readSessionStart 只读首行，必须照常返回
      writeFileSync(file, Buffer.concat([readFileSync(file), Buffer.from('{"type":"turn/st')]));

      const start = readSessionStart(file);
      expect(start.sessionId).toBe("s-orig");
      expect(start.cwd).toBe(dir);
      expect(start.systemPrompt).toBe("中文提示词");
      // 文件未被修改（物理修复仍归 EventLog load）
      expect(readFileSync(file, "utf8").endsWith('{"type":"turn/st')).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("撕裂尾行的 trace 可以 fork：残缺行不进拷贝前缀（第五轮评审 F2）", () => {
    const dir = mkdtempSync(join(tmpdir(), "mo-r5f2-"));
    try {
      const file = join(dir, "torn.jsonl");
      const log = new EventLog(file);
      log.append("session/start", { sessionId: "s", provider: "p", model: "m", cwd: dir, mode: "repl", systemPrompt: "p" });
      log.append("user/message", { message: { role: "user", content: "任务" } });
      log.append("assistant/message", {
        message: { role: "assistant", content: [{ type: "text", text: "中途回答" }] },
        usage: { inputTokens: 0, outputTokens: 0 }, stopReason: "end_turn", sourceEventSeqs: [],
      } satisfies AssistantMessageData);
      writeFileSync(file, Buffer.concat([readFileSync(file), Buffer.from('{"type":"turn/st')]));

      const target = join(dir, "fork.jsonl");
      const copied = forkToFile(file, target);
      expect(copied).toBe(3);
      // 目标文件干净：无残缺行、可被 EventLog 加载
      const forked = new EventLog(target, { load: true });
      expect(forked.persisted().map((e) => e.type)).toEqual(["session/start", "user/message", "assistant/message"]);
      // 源文件未被修改
      expect(readFileSync(file, "utf8").endsWith('{"type":"turn/st')).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("forkToFile（M2 分叉）", () => {
  it("整条流拷贝（--at 缺省）", () => {
    const dir = mkdtempSync(join(tmpdir(), "mo-fork-"));
    try {
      const file = writeKilledSession(dir, "clean");
      const target = join(dir, "fork.jsonl");
      const copied = forkToFile(file, target);
      expect(copied).toBeGreaterThan(0);
      const log = new EventLog(target, { load: true });
      expect(log.persisted().at(-1)!.type).toBe("turn/end");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("--at 截断：保留 seq <= at 的前缀，session/fork 记录切点", () => {
    const dir = mkdtempSync(join(tmpdir(), "mo-fork2-"));
    try {
      const file = writeKilledSession(dir, "clean");
      // 找 assistant/message 的 seq 作为切点
      const log0 = new EventLog(file, { load: true });
      const assistant = log0.persisted().find((e) => e.type === "assistant/message")!;
      const cut = assistant.seq;

      const target = join(dir, "fork.jsonl");
      forkToFile(file, target, cut);
      const log = new EventLog(target, { load: true });
      // 前缀止于切点
      expect(log.persisted().at(-1)!.seq).toBe(cut);

      const outcome = resumeSession(log, { reason: "fork", forkAtSeq: cut });
      expect(outcome.systemPrompt).toBe("ORIGINAL PROMPT");
      const forkEvent = log.persisted().find((e) => e.type === "session/fork")!;
      expect(forkEvent.data).toMatchObject({ forkedFromSessionId: "s-orig", atSeq: cut });

      // 切点切在 tool_use 之后：derive 配对守卫兜底（fork 未开始 → 派生层占位）
      const messages = deriveMessages(log.persisted());
      const blocks = messages.flatMap((m) => (typeof m.content === "string" ? [] : m.content));
      expect(blocks.filter((b) => b.type === "tool_use")).toHaveLength(1);
      expect(blocks.filter((b) => b.type === "tool_result")).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("--at 小于首事件 seq：拒绝（空前缀）", () => {
    const dir = mkdtempSync(join(tmpdir(), "mo-fork3-"));
    try {
      const file = writeKilledSession(dir, "clean");
      const target = join(dir, "fork.jsonl");
      expect(() => forkToFile(file, target, 0)).toThrow(/前缀为空/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("--at 超过源尾 seq：拒绝（防虚假审计切点，第三轮评审 F4）", () => {
    const dir = mkdtempSync(join(tmpdir(), "mo-fork7-"));
    try {
      const file = writeKilledSession(dir, "clean");
      const target = join(dir, "fork.jsonl");
      const tail = readEventFile(file).at(-1)!.seq;
      expect(() => forkToFile(file, target, tail + 999)).toThrow(/超过源尾/);
      expect(existsSync(target)).toBe(false); // 失败不留半成品目标文件
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("目标与源相同：拒绝（防截断源 trace，评审 F6）", () => {
    const dir = mkdtempSync(join(tmpdir(), "mo-fork4-"));
    try {
      const file = writeKilledSession(dir, "clean");
      expect(() => forkToFile(file, file, 2)).toThrow(/同一个文件/);
      // 源文件未被截断
      const events = readEventFile(file);
      expect(events.length).toBeGreaterThan(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("目标已存在：拒绝覆盖（评审 F6）", () => {
    const dir = mkdtempSync(join(tmpdir(), "mo-fork5-"));
    try {
      const file = writeKilledSession(dir, "clean");
      const target = join(dir, "existing.jsonl");
      writeFileSync(target, "{}\n");
      expect(() => forkToFile(file, target)).toThrow(/已存在/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fork 审计字段取加载时快照：atSeq=源尾 seq、eventsLoaded=加载条数（评审 F7）", () => {
    const dir = mkdtempSync(join(tmpdir(), "mo-fork6-"));
    try {
      const file = writeKilledSession(dir, "clean");
      const eventsBefore = readEventFile(file);
      const tailSeq = eventsBefore.at(-1)!.seq;

      const target = join(dir, "fork.jsonl");
      forkToFile(file, target);
      const log = new EventLog(target, { load: true });
      const outcome = resumeSession(log, { reason: "fork" }); // 不传 forkAtSeq：默认 = 源尾

      expect(outcome.eventsLoaded).toBe(eventsBefore.length); // 不是追加后的长度
      const forkEvent = log.persisted().find((e) => e.type === "session/fork")!;
      expect((forkEvent.data as { atSeq: number }).atSeq).toBe(tailSeq); // 不是恢复事件 append 后的 seq
      expect(outcome.originalCwd).toBe("/tmp"); // 评审 F2：暴露原会话 cwd 供 CLI chdir
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
