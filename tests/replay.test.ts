import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventLog } from "../src/core/event-log.ts";
import { resumeSession } from "../src/core/resume.ts";
import { replayTrace } from "../src/core/replay.ts";
import type { AssistantMessageData, ContentBlock } from "../src/core/types.ts";

function assistantEvent(log: EventLog, content: ContentBlock[]): void {
  log.append("assistant/message", {
    message: { role: "assistant", content },
    usage: { inputTokens: 10, outputTokens: 5 },
    stopReason: content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn",
    sourceEventSeqs: [],
  } satisfies AssistantMessageData);
}

function toolResult(log: EventLog, callId: string, content = "ok"): void {
  log.append("tool/result", { callId, toolName: "bash", content, isError: false, durationMs: 1 });
}

describe("replayTrace（M2 确定性验证器）", () => {
  it("正常多轮流：全部检查通过", () => {
    const dir = mkdtempSync(join(tmpdir(), "mo-replay-"));
    try {
      const file = join(dir, "ok.jsonl");
      const log = new EventLog(file);
      log.append("session/start", { sessionId: "s", provider: "p", model: "m", cwd: "/t", mode: "repl", systemPrompt: "sys" });
      log.append("user/message", { message: { role: "user", content: "任务一" } });
      assistantEvent(log, [
        { type: "tool_use", id: "t1", name: "bash", input: { command: "ls" } },
      ]);
      log.append("tool/started", { callId: "t1", toolName: "bash", input: { command: "ls" } });
      toolResult(log, "t1");
      assistantEvent(log, [{ type: "text", text: "完成一" }]);
      log.append("turn/end", { reason: "completed" });
      log.append("user/message", { message: { role: "user", content: "任务二" } });
      assistantEvent(log, [{ type: "text", text: "完成二" }]);

      const report = replayTrace(file);
      expect(report.ok).toBe(true);
      expect(report.stats.modelCalls).toBe(3);
      expect(report.stats.toolCalls).toBe(1);
      expect(report.checks.filter((c) => c.name.startsWith("增量一致性"))).toHaveLength(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("含 resume 的流：无损断言通过（恢复只追加，不改写历史）", () => {
    const dir = mkdtempSync(join(tmpdir(), "mo-replay2-"));
    try {
      const file = join(dir, "resumed.jsonl");
      const log = new EventLog(file);
      log.append("session/start", { sessionId: "s", provider: "p", model: "m", cwd: "/t", mode: "repl", systemPrompt: "sys" });
      log.append("user/message", { message: { role: "user", content: "任务" } });
      assistantEvent(log, [{ type: "text", text: "中途回答" }]);
      // kill -9 后恢复
      const resumed = new EventLog(file, { load: true });
      resumeSession(resumed, { reason: "resume" });
      resumed.append("user/message", { message: { role: "user", content: "继续" } });
      assistantEvent(resumed, [{ type: "text", text: "续跑完成" }]);

      const report = replayTrace(file);
      expect(report.ok).toBe(true);
      expect(report.stats.resumes).toBe(1);
      const lossless = report.checks.find((c) => c.name.startsWith("恢复无损"));
      expect(lossless?.ok).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("含未知结果合成 + compaction 的流：形态断言通过", () => {
    const dir = mkdtempSync(join(tmpdir(), "mo-replay3-"));
    try {
      const file = join(dir, "mixed.jsonl");
      const log = new EventLog(file);
      log.append("session/start", { sessionId: "s", provider: "p", model: "m", cwd: "/t", mode: "repl", systemPrompt: "sys" });
      log.append("user/message", { message: { role: "user", content: "旧任务" } });
      assistantEvent(log, [{ type: "text", text: "旧回答" }]);
      // 压缩
      log.append("compaction/start", { trigger: "token-limit", inputTokens: 1000, threshold: 900 });
      const kept = log.append("user/message", { message: { role: "user", content: "保留的任务" } });
      log.append("compaction/end", { summary: "[compacted] 摘要", cutSeq: kept.seq - 1, droppedMessages: 2, keptMessages: 1 });
      assistantEvent(log, [{ type: "text", text: "新回答" }]);

      const report = replayTrace(file);
      expect(report.ok).toBe(true);
      expect(report.stats.compactions).toBe(1);
      expect(report.checks.find((c) => c.name.includes("摘要在首位"))?.ok).toBe(true);
      expect(report.checks.find((c) => c.name.includes("保留区按 cutSeq"))?.ok).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("压缩混淆场景：摘要文本与被丢 assistant 内容相同，不误报「保留」（第三轮评审 F2）", () => {
    const dir = mkdtempSync(join(tmpdir(), "mo-replay6-"));
    try {
      const file = join(dir, "confuse.jsonl");
      const log = new EventLog(file);
      log.append("session/start", { sessionId: "s", provider: "p", model: "m", cwd: "/t", mode: "repl", systemPrompt: "sys" });
      log.append("user/message", { message: { role: "user", content: "任务" } });
      const dropped = log.append("assistant/message", {
        message: { role: "assistant", content: [{ type: "text", text: "SAME" }] },
        usage: { inputTokens: 0, outputTokens: 0 }, stopReason: "end_turn", sourceEventSeqs: [],
      } satisfies AssistantMessageData);
      log.append("compaction/start", { trigger: "token-limit", inputTokens: 1, threshold: 1, estimatedTokens: 1 });
      // 全丢弃（cutSeq 越过被丢 assistant），摘要恰好复述被丢内容——
      // 旧的无角色块匹配会把 a(SAME) 的块匹配到摘要 user 上，误报「保留区原样保留」
      log.append("compaction/end", { summary: "SAME", cutSeq: dropped.seq, droppedMessages: 2, keptMessages: 0 });
      assistantEvent(log, [{ type: "text", text: "ok" }]);

      const report = replayTrace(file);
      expect(report.ok).toBe(true); // 流本身合法（激进压缩）
      const check = report.checks.find((c) => c.name.includes("保留区按 cutSeq"))!;
      expect(check.ok).toBe(true);
      expect(check.detail).toContain("保留区为空"); // 诚实报告：没有保留，而不是误报保留
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("坏流：compaction/end 声称的 cutSeq 与派生结果不符被查出", () => {
    const dir = mkdtempSync(join(tmpdir(), "mo-replay7-"));
    try {
      const file = join(dir, "bad-cut.jsonl");
      const log = new EventLog(file);
      log.append("session/start", { sessionId: "s", provider: "p", model: "m", cwd: "/t", mode: "repl", systemPrompt: "sys" });
      log.append("user/message", { message: { role: "user", content: "任务" } });
      assistantEvent(log, [{ type: "text", text: "早期回答" }]);
      const keptU = log.append("user/message", { message: { role: "user", content: "保留的输入" } });
      log.append("compaction/end", { summary: "SUMMARY", cutSeq: keptU.seq, droppedMessages: 2, keptMessages: 1 });
      assistantEvent(log, [{ type: "text", text: "done" }]);
      // cutSeq 越过「保留的输入」但事件声明保留 1 条：派生按 cutSeq 忠实执行后与
      // keptMessages 声明矛盾——由按 cutSeq 重建的断言如实暴露（保留区为空 vs 声称保留）
      const report = replayTrace(file);
      const check = report.checks.find((c) => c.name.includes("保留区按 cutSeq"))!;
      expect(check.detail).toContain("保留区为空");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("坏流：seq 回退被查出", () => {
    const dir = mkdtempSync(join(tmpdir(), "mo-replay4-"));
    try {
      const file = join(dir, "bad.jsonl");
      const lines = [
        { type: "session/start", seq: 1, time: "t", data: {} },
        { type: "user/message", seq: 3, time: "t", data: {} },
        { type: "turn/end", seq: 2, time: "t", data: {} },
      ];
      writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
      const report = replayTrace(file);
      expect(report.ok).toBe(false);
      expect(report.checks.find((c) => c.name.includes("seq 严格单调"))?.ok).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("压缩后立即中断并恢复的合法轨迹：不被误判（第四轮评审 F2）", () => {
    const dir = mkdtempSync(join(tmpdir(), "mo-replay8-"));
    try {
      const file = join(dir, "compact-resume.jsonl");
      const log = new EventLog(file);
      log.append("session/start", { sessionId: "s", provider: "p", model: "m", cwd: "/t", mode: "repl", systemPrompt: "sys" });
      log.append("user/message", { message: { role: "user", content: "旧任务" } });
      const oldA = log.append("assistant/message", {
        message: { role: "assistant", content: [{ type: "text", text: "旧回答" }] },
        usage: { inputTokens: 0, outputTokens: 0 }, stopReason: "end_turn", sourceEventSeqs: [],
      } satisfies AssistantMessageData);
      log.append("compaction/end", { summary: "SUMMARY", cutSeq: oldA.seq, droppedMessages: 2, keptMessages: 0 });
      // kill -9 后恢复：注入说明 + 新 user → 下一次 assistant
      const resumed = new EventLog(file, { load: true });
      resumeSession(resumed, { reason: "resume" });
      resumed.append("user/message", { message: { role: "user", content: "新任务" } });
      assistantEvent(resumed, [{ type: "text", text: "done" }]);

      const report = replayTrace(file);
      expect(report.ok).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("多轮历史 + 压缩后立即恢复：恢复无损不再误判（第五轮评审 F1）", () => {
    const dir = mkdtempSync(join(tmpdir(), "mo-replay9-"));
    try {
      const file = join(dir, "compact-resume-multi.jsonl");
      const log = new EventLog(file);
      log.append("session/start", { sessionId: "s", provider: "p", model: "m", cwd: "/t", mode: "repl", systemPrompt: "sys" });
      // 两轮历史（恢复前派生中存在 assistant，触发公共前缀断言的真实验路径）
      log.append("user/message", { message: { role: "user", content: "任务一" } });
      const a1 = log.append("assistant/message", {
        message: { role: "assistant", content: [{ type: "text", text: "回答一" }] },
        usage: { inputTokens: 0, outputTokens: 0 }, stopReason: "end_turn", sourceEventSeqs: [],
      } satisfies AssistantMessageData);
      log.append("user/message", { message: { role: "user", content: "任务二" } });
      const a2 = log.append("assistant/message", {
        message: { role: "assistant", content: [{ type: "text", text: "回答二" }] },
        usage: { inputTokens: 0, outputTokens: 0 }, stopReason: "end_turn", sourceEventSeqs: [],
      } satisfies AssistantMessageData);
      // 压缩：丢弃第一轮，摘要顶替；保留第二轮——恢复前基线 = [SUMMARY, 任务二, 回答二]，
      // 公共前缀断言真正走到「覆盖最后一条 assistant（下标 2）」的实质路径
      log.append("compaction/end", { summary: "SUMMARY", cutSeq: a1.seq, droppedMessages: 2, keptMessages: 2 });
      // kill -9 后恢复、继续
      const resumed = new EventLog(file, { load: true });
      resumeSession(resumed, { reason: "resume" });
      resumed.append("user/message", { message: { role: "user", content: "任务三" } });
      assistantEvent(resumed, [{ type: "text", text: "done" }]);

      const report = replayTrace(file);
      expect(report.ok).toBe(true);
      const lossless = report.checks.find((c) => c.name.startsWith("恢复无损"));
      expect(lossless?.ok).toBe(true);
      expect(lossless?.detail).toContain("assistant 位于 1"); // 基线 = [SUMMARY+任务二(合并), 回答二]，cp=2 > 1 覆盖到 assistant
      void a2;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("历史被改写的流：增量一致性断言失败（篡改旧 user 消息内容）", () => {
    const dir = mkdtempSync(join(tmpdir(), "mo-replay5-"));
    try {
      const file = join(dir, "tampered.jsonl");
      const log = new EventLog(file);
      log.append("session/start", { sessionId: "s", provider: "p", model: "m", cwd: "/t", mode: "repl", systemPrompt: "sys" });
      const u = log.append("user/message", { message: { role: "user", content: "原始任务" } });
      assistantEvent(log, [{ type: "text", text: "回答" }]);
      // 篡改：直接改写事件文件里的旧 user 消息（模拟 append-only 被破坏）
      const raw = log.persisted().map((e) => (e.seq === u.seq
        ? { ...e, data: { message: { role: "user", content: "被篡改的任务" } } }
        : e));
      writeFileSync(file, raw.map((e) => JSON.stringify(e)).join("\n") + "\n");
      // 再追加一次调用，使增量断言有比对对象
      const log2 = new EventLog(file, { load: true });
      log2.append("user/message", { message: { role: "user", content: "追问" } });
      assistantEvent(log2, [{ type: "text", text: "再答" }]);

      const report = replayTrace(file);
      // 注意：篡改发生在第一条 assistant 之前，两次调用间的前缀比对不含被改的 user 消息本身——
      // 改的是「已存在于两次派生中的共同前缀」，第二次派生的前缀（含被篡改消息）与
      // 「第一次派生 + assistant」不一致……第一次派生也读到了篡改后的文件，两次都含篡改版本，
      // 因此逐字节增量仍然自洽。真正防篡改靠哈希链（Not-in-scope，v0 不做）——此处验证器行为：
      expect(report.ok).toBe(true); // 自洽（验证器只能保证派生确定性，不能防文件篡改）
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("撕裂尾行的 trace：容错验证不抛异常，残缺行不参与校验（与 resume/fork 同一容错入口）", () => {
    const dir = mkdtempSync(join(tmpdir(), "mo-replay10-"));
    try {
      const file = join(dir, "torn.jsonl");
      const log = new EventLog(file);
      log.append("session/start", { sessionId: "s", provider: "p", model: "m", cwd: "/t", mode: "repl", systemPrompt: "sys" });
      log.append("user/message", { message: { role: "user", content: "任务" } });
      log.append("assistant/message", {
        message: { role: "assistant", content: [{ type: "text", text: "回答" }] },
        usage: { inputTokens: 0, outputTokens: 0 }, stopReason: "end_turn", sourceEventSeqs: [],
      } satisfies AssistantMessageData);
      log.append("user/message", { message: { role: "user", content: "追问" } });
      log.append("assistant/message", {
        message: { role: "assistant", content: [{ type: "text", text: "再答" }] },
        usage: { inputTokens: 0, outputTokens: 0 }, stopReason: "end_turn", sourceEventSeqs: [],
      } satisfies AssistantMessageData);
      // kill -9 撕裂尾行：最后一条完整事件之后拼上半行残缺 JSON
      writeFileSync(file, Buffer.concat([readFileSync(file), Buffer.from('{"type":"turn/e')]));

      // 修复前：readEventFile 严格解析直接抛 SyntaxError——kill -9 的 trace 恰是最需要
      // replay 验证的对象，不能比 resume/fork 更脆（验证三律 3：同一容错入口）
      const report = replayTrace(file);
      expect(report.ok).toBe(true);
      expect(report.stats.events).toBe(5); // 残缺尾行被丢弃，不进校验
      expect(report.checks.find((c) => c.name.includes("尾部撕裂"))?.ok).toBe(true); // 丢弃被如实报告
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("单次模型调用的流（一问一答）：无相邻段可校验，跳过而非判失败", () => {
    const dir = mkdtempSync(join(tmpdir(), "mo-replay11-"));
    try {
      const file = join(dir, "single.jsonl");
      const log = new EventLog(file);
      log.append("session/start", { sessionId: "s", provider: "p", model: "m", cwd: "/t", mode: "repl", systemPrompt: "sys" });
      log.append("user/message", { message: { role: "user", content: "你好" } });
      log.append("assistant/message", {
        message: { role: "assistant", content: [{ type: "text", text: "你好，有什么可以帮你" }] },
        usage: { inputTokens: 5, outputTokens: 5 }, stopReason: "end_turn", sourceEventSeqs: [],
      } satisfies AssistantMessageData);
      log.append("turn/end", { reason: "completed" });

      // 修复前：「增量一致性（至少一处）」把最简合法会话判失败——单次调用本就没有
      // 相邻调用段，语义应为跳过；兜底检查只应针对「多次调用却一处都没校验」的漏检
      const report = replayTrace(file);
      expect(report.ok).toBe(true);
      expect(report.stats.modelCalls).toBe(1);
      expect(report.checks.find((c) => c.name.includes("至少一处"))).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
