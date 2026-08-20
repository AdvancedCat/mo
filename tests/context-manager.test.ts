import { describe, expect, it } from "vitest";
import { EventLog } from "../src/core/event-log.ts";
import { ContextManager, type SummarizeFn } from "../src/core/context-manager.ts";
import { deriveMessages } from "../src/core/derive.ts";
import type { AssistantMessageData } from "../src/core/types.ts";

function assistant(log: EventLog, text: string, inputTokens: number): void {
  log.append("assistant/message", {
    message: { role: "assistant", content: [{ type: "text", text }] },
    usage: { inputTokens, outputTokens: 1 },
    stopReason: "end_turn",
    sourceEventSeqs: [],
  } satisfies AssistantMessageData);
}

function userMsg(log: EventLog, text: string): void {
  log.append("user/message", { message: { role: "user", content: text } });
}

describe("ContextManager（M2 compaction v0）", () => {
  it("未超阈值：原样派生，不产生压缩事件、不调摘要", async () => {
    const log = new EventLog(null);
    log.append("session/start", { sessionId: "s", systemPrompt: "p" });
    userMsg(log, "任务");
    assistant(log, "回答", 100);

    let summarizeCalls = 0;
    const cm = new ContextManager(log, { compactAtTokens: 10, summarize: async () => { summarizeCalls++; return "摘要"; } });
    const messages = await cm.messages();
    expect(messages).toEqual(deriveMessages(log.persisted()));
    expect(summarizeCalls).toBe(0);
    expect(log.persisted().some((e) => e.type.startsWith("compaction/"))).toBe(false);
  });

  it("超阈值：压缩事件对入流，丢弃区被摘要顶替，保留区原样保留", async () => {
    const log = new EventLog(null);
    log.append("session/start", { sessionId: "s", systemPrompt: "p" });
    userMsg(log, "很早的第一个任务，应被压缩丢弃");
    assistant(log, "早期回答 A", 50);
    userMsg(log, "第二个任务，也应被丢弃");
    assistant(log, "回答 B", 50);
    userMsg(log, "最近的输入，必须保留");
    assistant(log, "最近的回答，必须保留", 999_999); // 最后一次调用报告超限

    const cm = new ContextManager(log, { compactAtTokens: 10, keepChars: 1, minDroppedChars: 10, summarize: async () => "压缩摘要文本" });
    const messages = await cm.messages();

    // 事件对：start → end；保留区起点是 assistant（回答 B），其之前的 3 条消息被丢
    const types = log.persisted().map((e) => e.type);
    expect(types).toContain("compaction/start");
    const end = log.persisted().find((e) => e.type === "compaction/end")!;
    expect(end.data).toMatchObject({ droppedMessages: 3, keptMessages: 3 });

    // 派生 = [摘要, 回答B, 最近的输入, 最近的回答]（保留区首条是 assistant，摘要独立成条）
    expect(messages.length).toBe(4);
    const flat = JSON.stringify(messages);
    expect(flat).toContain("压缩摘要文本");
    expect(flat).toContain("回答 B");
    expect(flat).toContain("最近的输入，必须保留");
    expect(flat).toContain("最近的回答，必须保留");
    expect(flat).not.toContain("很早的第一个任务");
    expect(flat).not.toContain("第二个任务");
    expect(flat).not.toContain("早期回答 A");
  });

  it("压缩后不重复触发：compaction/end 之后没有新的大请求就不再压", async () => {
    const log = new EventLog(null);
    log.append("session/start", { sessionId: "s", systemPrompt: "p" });
    userMsg(log, "早期任务");
    assistant(log, "早期回答", 50);
    userMsg(log, "任务");
    assistant(log, "回答", 999_999);

    let summarizeCalls = 0;
    const cm = new ContextManager(log, { compactAtTokens: 10, keepChars: 5, minDroppedChars: 1, summarize: async () => { summarizeCalls++; return "摘要"; } });
    await cm.messages();
    expect(summarizeCalls).toBe(1);
    // 再次派生（模拟下一迭代）：不得再次压缩
    await cm.messages();
    expect(summarizeCalls).toBe(1);
    expect(log.persisted().filter((e) => e.type === "compaction/end")).toHaveLength(1);
  });

  it("摘要失败：agent/error 入流，本轮返回未压缩上下文", async () => {
    const log = new EventLog(null);
    log.append("session/start", { sessionId: "s", systemPrompt: "p" });
    userMsg(log, "早期任务");
    assistant(log, "早期回答", 50);
    userMsg(log, "任务");
    assistant(log, "回答", 999_999);

    const cm = new ContextManager(log, { compactAtTokens: 10, keepChars: 5, minDroppedChars: 1, summarize: async () => { throw new Error("summary boom"); } });
    const messages = await cm.messages();
    expect(JSON.stringify(messages)).toContain("早期任务"); // 未压缩
    const err = log.persisted().find((e) => e.type === "agent/error")!;
    expect(err.data).toMatchObject({ stage: "compaction" });
    expect(log.persisted().some((e) => e.type === "compaction/end")).toBe(false);
  });

  it("cut 点落在 assistant 边界：tool_use 与 result 不被切开", async () => {
    const log = new EventLog(null);
    log.append("session/start", { sessionId: "s", systemPrompt: "p" });
    userMsg(log, "早期任务");
    log.append("assistant/message", {
      message: { role: "assistant", content: [{ type: "tool_use", id: "t_old", name: "bash", input: { command: "ls" } }] },
      usage: { inputTokens: 10, outputTokens: 1 },
      stopReason: "tool_use",
      sourceEventSeqs: [],
    } satisfies AssistantMessageData);
    log.append("tool/result", { callId: "t_old", toolName: "bash", content: "旧结果", isError: false, durationMs: 1 });
    userMsg(log, "保留的输入");
    log.append("assistant/message", {
      message: { role: "assistant", content: [{ type: "tool_use", id: "t_keep", name: "bash", input: { command: "pwd" } }] },
      usage: { inputTokens: 999_999, outputTokens: 1 },
      stopReason: "tool_use",
      sourceEventSeqs: [],
    } satisfies AssistantMessageData);
    log.append("tool/result", { callId: "t_keep", toolName: "bash", content: "保留的结果", isError: false, durationMs: 1 });

    const cm = new ContextManager(log, { compactAtTokens: 10, keepChars: 5, minDroppedChars: 1, summarize: async () => "摘要" });
    const messages = await cm.messages();
    const flat = JSON.stringify(messages);
    // 丢弃区只含最早的 user；保留区起点 assistant（t_old）与其 result **成对出现**——
    // cut 若错落在 use 与 result 之间，孤立的 tool_result 会被 API 拒绝
    expect(flat).not.toContain("早期任务");
    expect(flat).toContain("t_old");
    expect(flat).toContain("旧结果");
    expect(flat).toContain("t_keep");
    expect(flat).toContain("保留的结果");
    expect(flat).toContain("保留的输入");
  });

  it("丢弃区收益不足：放弃压缩不产生事件（评审 F5 / 第三轮 F1——超大单条消息场景）", async () => {
    const log = new EventLog(null);
    log.append("session/start", { sessionId: "s", systemPrompt: "p" });
    assistant(log, "a0", 0);
    userMsg(log, "X".repeat(200_000)); // 超大 user：把保留区边界推到最老的 assistant，丢弃区为空
    assistant(log, "a1", 0);
    userMsg(log, "u2");
    assistant(log, "a2", 0);

    let summarizeCalls = 0;
    // 只调低触发阈值；keepChars / minDroppedChars 全用默认（60000 / 2000）——
    // 旧实现把 200k 保留区内容误统计成丢弃收益，压缩照发且越压越大
    const cm = new ContextManager(log, { compactAtTokens: 10, summarize: async () => { summarizeCalls++; return "SUM"; } });
    const messages = await cm.messages();
    expect(summarizeCalls).toBe(0);
    expect(log.persisted().some((e) => e.type.startsWith("compaction/"))).toBe(false);
    expect(messages).toEqual(deriveMessages(log.persisted()));
  });

  it("丢弃区足够大时正常压缩：droppedChars 统计的是 cut 之前的真实内容", async () => {
    const log = new EventLog(null);
    log.append("session/start", { sessionId: "s", systemPrompt: "p" });
    userMsg(log, "Y".repeat(5_000)); // 早期大消息——落在丢弃区
    assistant(log, "a0", 0);
    // 尾部内容超过 keepChars(100)，使边界落在 a0（保留区起点）
    userMsg(log, `u1-${"z".repeat(60)}`);
    assistant(log, "a1", 0);
    userMsg(log, `u2-${"z".repeat(60)}`);
    assistant(log, "a2", 0);

    const cm = new ContextManager(log, { compactAtTokens: 10, keepChars: 100, minDroppedChars: 2_000, summarize: async () => "SUM" });
    const messages = await cm.messages();
    const end = log.persisted().find((e) => e.type === "compaction/end");
    expect(end).toBeDefined();
    // 早期 5k 消息被压掉，上下文确实变小
    expect(JSON.stringify(messages)).not.toContain("YYYY");
    expect(JSON.stringify(messages).length).toBeLessThan(1_000);
  });

  it("连环压缩：boundary 落在上次压缩之内时放弃（旧摘要不凭空丢失）", async () => {
    const log = new EventLog(null);
    log.append("session/start", { sessionId: "s", systemPrompt: "p" });
    userMsg(log, "Y".repeat(5_000));
    assistant(log, "a0", 0);
    userMsg(log, `u1-${"z".repeat(60)}`);
    assistant(log, "a1", 0);
    userMsg(log, `u2-${"z".repeat(60)}`);
    assistant(log, "a2", 0);

    let summarizeCalls = 0;
    const cm = new ContextManager(log, { compactAtTokens: 10, keepChars: 100, minDroppedChars: 2_000, summarize: async () => { summarizeCalls++; return `SUM-${summarizeCalls}`; } });
    await cm.messages();
    expect(summarizeCalls).toBe(1); // 第一次压缩正常发生

    // 压缩后再追加小内容：新 assistant 处预算未超、旧 a0/a1 处才超——
    // 但它们在上次 compaction 之内，不是合法边界 → 放弃而非重复压缩
    userMsg(log, "u3");
    assistant(log, "a3", 0);
    const after = await cm.messages();
    expect(summarizeCalls).toBe(1);
    expect(log.persisted().filter((e) => e.type === "compaction/end")).toHaveLength(1);
    // 上次摘要仍在上下文中（未被无声丢弃）
    expect(JSON.stringify(after)).toContain("SUM-1");
  });

  it("连环压缩：合法路径下 cutSeq 单调递增，旧摘要融入新摘要输入", async () => {
    const log = new EventLog(null);
    log.append("session/start", { sessionId: "s", systemPrompt: "p" });
    userMsg(log, "Y".repeat(5_000));
    assistant(log, "a0", 0);
    userMsg(log, `u1-${"z".repeat(70)}`);
    assistant(log, "a1", 0);

    const inputs: string[] = [];
    const cm = new ContextManager(log, {
      compactAtTokens: 10, keepChars: 100, minDroppedChars: 2_000,
      summarize: async (text) => { inputs.push(text); return `SUM-${inputs.length}`; },
    });
    await cm.messages();
    expect(inputs).toHaveLength(1);
    expect(inputs[0]).toContain("YYYY"); // 第一次摘要吃到了 5k 原文

    // 压缩后追加大量新内容（尾部在新 assistant 处就超预算）→ 第二次压缩合法发生
    userMsg(log, `u2-${"w".repeat(5_000)}`);
    assistant(log, "a2", 0);
    userMsg(log, `u3-${"w".repeat(90)}`);
    assistant(log, "a3", 0);
    await cm.messages();
    expect(inputs).toHaveLength(2);
    // 第二次摘要的输入包含上一次摘要（旧压缩效应融入新摘要，而非凭空消失）
    expect(inputs[1]).toContain("SUM-1");
    const cuts = log.persisted().filter((e) => e.type === "compaction/end").map((e) => (e.data as { cutSeq: number }).cutSeq);
    expect(cuts[1]!).toBeGreaterThan(cuts[0]!);
  });

  it("连环压缩收益按派生口径：已被上次摘要替换的历史不再计入（第四轮评审 F4）", async () => {
    const log = new EventLog(null);
    log.append("session/start", { sessionId: "s", systemPrompt: "p" });
    userMsg(log, "Y".repeat(5_000));
    assistant(log, "a0", 0);
    userMsg(log, `u1-${"z".repeat(70)}`);
    assistant(log, "a1", 0);

    let summarizeCalls = 0;
    const cm = new ContextManager(log, { compactAtTokens: 10, keepChars: 100, minDroppedChars: 2_000, summarize: async () => { summarizeCalls++; return `SUM-${summarizeCalls}`; } });
    await cm.messages();
    expect(summarizeCalls).toBe(1); // 第一次：丢弃区 5002 chars ✓

    // 压缩后追加中等内容：boundary 落在新 assistant（合法），但派生口径的丢弃区
    // = [SUM-1, a0, u1, a1, u2(300)] ≈ 500 chars < 2000 → 放弃。
    // 旧口径（原始事件求和）= 5000+ 历史再次计入 → 虚高触发低收益重复压缩
    userMsg(log, `u2-${"w".repeat(300)}`);
    assistant(log, "a2", 0);
    userMsg(log, `u3-${"w".repeat(90)}`);
    assistant(log, "a3", 0);
    await cm.messages();
    expect(summarizeCalls).toBe(1);
    expect(log.persisted().filter((e) => e.type === "compaction/end")).toHaveLength(1);
  });
});
