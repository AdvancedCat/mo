/**
 * Context Manager（M2 独立成层）：消息序列的唯一出口 + compaction v0 的触发与执行。
 *
 * - 内存无第二状态（ADR-0003 决策 4）：本类不缓存 messages，每次调用都从事件流
 *   全量派生；只持有阈值配置与摘要生成函数。
 * - 触发：当前派生上下文的**估算 tokens**（JSON 字符数 / 3，中文密集场景的保守折中）
 *   超过 compactAtTokens 时，在下一次派生前压缩。不用 API 报的 inputTokens 触发——
 *   GLM 端点 message_delta 的 input_tokens 语义不可靠（实测有 729→79 的跳变，疑似增量/缓存值），
 *   低估会永不触发；字符估算完全在 harness 控制内，偏早触发只多一次摘要调用，安全。
 *   API 的 inputTokens 仍记录在 compaction/start 里供对账。
 *   防重复触发从事件判断：最后一条 compaction/end 之后没有新的 assistant/message
 *   就不再压（纯事件推理，无内存态）。
 * - cut 点约束：保留区起点必须是一条 assistant/message 事件（串行执行下，
 *   assistant 边界保证 tool_use 与其 result 不被切开——A_{k-1} 与它的 results 都在界前被丢）。
 * - 压缩作为事件入流（compaction/start → compaction/end {summary, cutSeq}），
 *   派生层投影替换（dsh surfaceOp: replace 语义）；摘要由模型生成（业界做法），
 *   产物全文记录在 compaction/end 里，被丢弃的内容仍在日志中可查（DoD 3）。
 * - 摘要失败：agent/error 入流、本轮流派生照旧（未压缩），下一次迭代再试。
 */
import type { EventLog } from "./event-log.ts";
import { deriveMessages } from "./derive.ts";
import { BlockAssembler } from "./block-assembler.ts";
import type { AssistantMessageData, EventEnvelope, Message } from "./types.ts";
import type { GenerateRequest, ModelProvider } from "../provider/types.ts";
import type { CredentialRedactor } from "../security/credentials.ts";

/** 摘要生成函数：CLI 注入 provider 实现；独立成缝是为了测试与未来换摘要策略 */
export type SummarizeFn = (conversation: string, signal?: AbortSignal) => Promise<string>;

export interface ContextManagerOptions {
  /** inputTokens 超过此值触发压缩（默认 100k；MO_COMPACT_AT） */
  compactAtTokens?: number;
  /** 保留区字符预算（默认 60k chars；MO_COMPACT_KEEP_CHARS） */
  keepChars?: number;
  /** 丢弃区最小字符收益（默认 2k chars）——低于此值压缩倒贴（摘要自身数百字符） */
  minDroppedChars?: number;
  /** 摘要生成器（必填：由 CLI 用 provider 实现） */
  summarize: SummarizeFn;
  /** 可选已知凭证脱敏器（ADR-0010）：摘要序列化 300/400 字符切片前与摘要产物落盘前脱敏 */
  redactor?: CredentialRedactor;
}

/** 默认阈值（导出供 cli 装配层引用——M2 round6 记录的两处字面量收敛：单一事实来源） */
export const DEFAULT_COMPACT_AT_TOKENS = 50_000;
export const DEFAULT_KEEP_CHARS = 60_000;
const DEFAULT_MIN_DROPPED_CHARS = 2_000;

/** 旧上下文序列化给摘要模型：文本全量、工具调用与结果截断（细节进不了摘要也不该进） */
function serializeForSummary(messages: readonly Message[], redactor?: CredentialRedactor): string {
  const redact = (s: string): string => (redactor ? redactor.redactText(s) : s);
  const lines: string[] = [];
  for (const m of messages) {
    if (typeof m.content === "string") {
      lines.push(`${m.role}: ${redact(m.content)}`);
      continue;
    }
    for (const b of m.content) {
      if (b.type === "text") lines.push(`${m.role}: ${redact(b.text)}`);
      else if (b.type === "tool_use") {
        const safeInput = redactor ? redactor.redactValue(b.input) : b.input;
        lines.push(`${m.role} (tool_use ${b.name}): ${JSON.stringify(safeInput).slice(0, 300)}`);
      } else {
        lines.push(`tool_result (${b.toolUseId}): ${b.isError ? "[ERROR] " : ""}${redact(b.content).slice(0, 400)}`);
      }
    }
  }
  return lines.join("\n");
}

/** 摘要指令：保留继续工作所需的事实，丢冗余（业界 auto-compact 共识） */
const SUMMARY_INSTRUCTION = `You are compressing the earlier part of a coding-agent conversation to free context space.
Produce a compact briefing that lets the work continue without losing key facts. Keep:
- the user's original task and any refined requirements (quote key constraints verbatim)
- decisions made and their rationale
- file paths touched, commands run, and their outcomes (pass/fail)
- current state: what is done, what is in progress, what is the next step
- any unresolved error
Drop: full file contents, verbose tool output, exploration dead-ends (at most one line each).
Output only the briefing text.`;

export class ContextManager {
  private readonly compactAtTokens: number;
  private readonly keepChars: number;
  private readonly minDroppedChars: number;
  private readonly summarize: SummarizeFn;
  private readonly redactor: CredentialRedactor | undefined;

  constructor(
    private log: EventLog,
    options: ContextManagerOptions,
  ) {
    this.compactAtTokens = options.compactAtTokens ?? DEFAULT_COMPACT_AT_TOKENS;
    this.keepChars = options.keepChars ?? DEFAULT_KEEP_CHARS;
    this.minDroppedChars = options.minDroppedChars ?? DEFAULT_MIN_DROPPED_CHARS;
    this.summarize = options.summarize;
    this.redactor = options.redactor;
  }

  /** 派生当前消息序列；超限时先执行 compaction（事件入流）再重新派生 */
  async messages(signal?: AbortSignal): Promise<Message[]> {
    const events = this.log.persisted();
    const current = deriveMessages(events);
    if (!this.shouldCompact(events, current)) return current;

    const cut = this.selectCut(events);
    if (cut === null) return current;

    // 丢弃区消息序列化 → 模型摘要；被摘要的原文可从 cut 前事件完整重建（决策 §6）。
    // 连环压缩时 cut 前含上一次 compaction/end，其摘要作为消息参与投影——
    // 上次摘要的要点自然融入新摘要（决策 §6 假设的实现保障）
    const dropped = deriveMessages(events.filter((e) => e.seq <= cut));

    // 收益门槛按**当前投影中真正将被移除的部分**计算（第四轮评审 F4）：
    // dropped 的派生结果就是摘要的实际输入——连环压缩时旧事件已被上次摘要替换，
    // 按原始事件求和会把已丢弃的历史再次计入，虚高收益绕过门槛（实测 312 字符
    // 的真实输入带着 3000+ 的历史计数触发了压缩）
    if (JSON.stringify(dropped).length < this.minDroppedChars) return current;

    this.log.append("compaction/start", {
      trigger: "token-limit",
      inputTokens: lastInputTokens(events) ?? 0,
      threshold: this.compactAtTokens,
      estimatedTokens: estimateTokens(current),
    });

    let summary: string;
    try {
      summary = await this.summarize(serializeForSummary(dropped, this.redactor), signal);
    } catch (err) {
      if (signal?.aborted) throw err;
      this.log.append("agent/error", { stage: "compaction", message: `摘要生成失败，本轮跳过压缩：${String(err instanceof Error ? err.message : err)}` });
      return current;
    }

    const safeSummary = this.redactor ? this.redactor.redactText(summary) : summary;
    this.log.append("compaction/end", {
      summary: `[conversation compacted — earlier context summarized below]\n${safeSummary}`,
      cutSeq: cut,
      droppedMessages: dropped.length,
      keptMessages: current.length - dropped.length,
    });
    return deriveMessages(this.log.persisted());
  }

  /** 触发条件：估算 tokens 超阈值，且最后一条 assistant 在最后一条 compaction/end 之后
   *  （否则刚压完还没有新的大上下文，避免重复触发） */
  private shouldCompact(events: readonly EventEnvelope[], current: readonly Message[]): boolean {
    if (estimateTokens(current) <= this.compactAtTokens) return false;
    const lastAssistantSeq = [...events].reverse().find((e) => e.type === "assistant/message")?.seq ?? 0;
    const lastCompactionSeq = [...events].reverse().find((e) => e.type === "compaction/end")?.seq ?? 0;
    return lastAssistantSeq > lastCompactionSeq;
  }

  /** 选 cut：保留区起点必须是 assistant/message 事件，且必须晚于流中最后一次
   *  compaction/end——否则新压缩把旧压缩事件划进丢弃区：旧摘要在投影中凭空消失
   *  （投影只认最后一次压缩），新摘要的输入也不含旧摘要，造成信息丢失与重复
   *  同一 cut 的无效摘要（真机 7 次压缩 trace 中实测三次 cutSeq 相同的根因）。
   *  返回 cutSeq（丢弃 seq <= cutSeq 的可见事件）；无法选出安全边界返回 null。
   *  收益判断不在本函数做——必须基于派生后的丢弃区（见 messages）。 */
  private selectCut(events: readonly EventEnvelope[]): number | null {
    const visibleCost = (e: EventEnvelope): number => {
      if (e.type === "user/message") return JSON.stringify((e.data as { message: { content: unknown } }).message.content).length;
      if (e.type === "assistant/message") return JSON.stringify((e.data as AssistantMessageData).message.content).length;
      if (e.type === "tool/result") return ((e.data as { content: string }).content ?? "").length;
      return 0;
    };
    const lastCompactionSeq = [...events].reverse().find((e) => e.type === "compaction/end")?.seq ?? 0;

    let budget = 0;
    let boundary: number | null = null; // 超预算后遇到的第一条合法 assistant/message（保留区起点）
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i]!;
      if (e.type === "assistant/message" && budget > this.keepChars) {
        if (e.seq > lastCompactionSeq) {
          boundary = e.seq;
          break;
        }
        // 落在上次压缩之内的 assistant 不是合法边界：继续向前只会更老，直接放弃
        return null;
      }
      budget += visibleCost(e);
    }
    if (boundary === null) return null;
    // 丢弃区 = 该 assistant 之前的可见事件；cutSeq 取其前一个事件的 seq（含不可见事件也无妨）
    const cutSeq = boundary - 1;
    return cutSeq >= 1 ? cutSeq : null;
  }
}

/** 流中最后一条 assistant/message 报告的 inputTokens（无则 null；仅供 compaction/start 对账记录） */
function lastInputTokens(events: readonly EventEnvelope[]): number | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type === "assistant/message") return (e.data as AssistantMessageData).usage.inputTokens;
  }
  return null;
}

/** 上下文规模估算：JSON 字符数 / 3（中文密集时 1 token ≈ 1.5–2 字符、英文 ≈ 4 字符的保守折中）。
 *  偏高估算 → 偏早触发，代价只是多一次摘要调用，安全方向的误差。 */
function estimateTokens(messages: readonly Message[]): number {
  return Math.ceil(JSON.stringify(messages).length / 3);
}

/** 用真实 provider 生成摘要（CLI 装配用）：一次无工具的小请求，收集全部 text 块 */
export function makeProviderSummarizer(provider: ModelProvider): SummarizeFn {
  return async (conversation: string, signal?: AbortSignal): Promise<string> => {
    const assembler = new BlockAssembler();
    const request: GenerateRequest = {
      system: SUMMARY_INSTRUCTION,
      messages: [{ role: "user", content: conversation }],
      tools: [],
      maxTokens: 4096,
      ...(signal !== undefined ? { signal } : {}),
    };
    for await (const chunk of provider.stream(request)) {
      signal?.throwIfAborted();
      assembler.push(chunk);
    }
    const text = assembler
      .blocks()
      .filter((b): b is { type: "text"; text: string } => b.type === "text")
      .map((b) => b.text)
      .join("\n")
      .trim();
    if (text.length === 0) throw new Error("摘要响应为空");
    return text;
  };
}
