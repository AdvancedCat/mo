/**
 * deriveMessages()：事件流 → 模型可见消息序列（ADR-0003 决策 2：消息是派生物，不独立存储）。
 *
 * 投影规则：
 * - user/message → 一条 user 消息
 * - assistant/message → 一条 assistant 消息
 * - context/inject → 一条 user 消息（恢复提示等系统注入，对模型可见；M2）
 * - 连续的 tool/result → 折叠成一条 user 消息（tool_result 块挂 user 角色，Anthropic 风格），
 *   顺序 = 事件顺序 = 模型请求顺序
 * - compaction/end（M2）：投影替换——最后一次压缩决定当前形态：seq <= cutSeq 的可见事件
 *   跳过、摘要消息顶在最前（更早的压缩效应已融入最后一次的摘要输入，无需逐次重放）。
 *   被丢弃的事件仍留在日志里（可审计——DoD 3），即 dsh 的 surfaceOp: replace 语义。
 * - 配对守卫：最后一条 assistant 消息里若有 tool_use 没等到对应 result（进程被杀、日志截断），
 *   合成 isError 的占位 result——保持「每个 tool_use 必有 tool_result」的协议不变量，
 *   否则下一次请求直接被 API 4xx 拒掉。
 */
import type {
  AssistantMessageData,
  CompactionEndData,
  ContextInjectData,
  EventEnvelope,
  Message,
  ToolResultBlock,
  ToolUseBlock,
  UserMessageData,
} from "./types.ts";

/** 流中最后一次 compaction/end（若有）——决定当前投影的替换形态 */
function lastCompaction(events: readonly EventEnvelope[]): { cutSeq: number; summary: string } | null {
  let last: { cutSeq: number; summary: string } | null = null;
  for (const event of events) {
    if (event.type === "compaction/end") {
      const d = event.data as CompactionEndData;
      last = { cutSeq: d.cutSeq, summary: d.summary };
    }
  }
  return last;
}

export function deriveMessages(events: readonly EventEnvelope[]): Message[] {
  const compaction = lastCompaction(events);
  const messages: Message[] = [];
  const pendingResults: ToolResultBlock[] = [];

  if (compaction) {
    messages.push({ role: "user", content: compaction.summary });
  }

  const flushResults = () => {
    if (pendingResults.length > 0) {
      messages.push({ role: "user", content: [...pendingResults] });
      pendingResults.length = 0;
    }
  };

  // 无压缩：全量投影；有压缩：只投影 cut 之后的（保留区），更早的由摘要顶替
  const effective = compaction ? events.filter((e) => e.seq > compaction.cutSeq) : events;
  for (const event of effective) {
    switch (event.type) {
      case "user/message": {
        flushResults();
        const { message } = event.data as UserMessageData;
        messages.push({ role: message.role, content: message.content });
        break;
      }
      case "assistant/message": {
        flushResults();
        const { message } = event.data as AssistantMessageData;
        messages.push({ role: message.role, content: message.content });
        break;
      }
      case "context/inject": {
        flushResults();
        const { text } = event.data as ContextInjectData;
        messages.push({ role: "user", content: text });
        break;
      }
      case "tool/result": {
        // ToolResultData 的形状恰好就是 tool_result 块（多一个 toolName，进入消息前剥掉）
        const d = event.data as { callId: string; content: string; isError: boolean };
        pendingResults.push({ type: "tool_result", toolUseId: d.callId, content: d.content, isError: d.isError });
        break;
      }
      default:
        break; // session/*、permission/*、turn/*、tool/started、state/reset、compaction/* 对模型不可见
    }
  }
  flushResults();

  repairUnpairedToolUses(messages);
  return messages;
}

/** 只修最后一条 assistant 消息：更早的未配对在 M1 的串行执行下不可能出现 */
function repairUnpairedToolUses(messages: Message[]): void {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.role !== "assistant" || typeof message.content === "string") continue;

    // 找它之后第一条结果消息，收集已回填的 toolUseId
    const answered = new Set<string>();
    for (let j = i + 1; j < messages.length; j++) {
      const later = messages[j]!;
      if (later.role !== "user" || typeof later.content === "string") continue;
      for (const block of later.content) {
        if (block.type === "tool_result") answered.add(block.toolUseId);
      }
    }

    const missing = message.content.filter(
      (block): block is ToolUseBlock => block.type === "tool_use" && !answered.has(block.id),
    );
    if (missing.length > 0) {
      const repairs: ToolResultBlock[] = missing.map((use) => ({
        type: "tool_result",
        toolUseId: use.id,
        content: "[no result was recorded for this tool call — the session was likely interrupted before it finished]",
        isError: true,
      }));
      // 若尾部已有一条 tool_result 的 user 消息（部分回填场景），合并进去保持单条消息
      const last = messages.at(-1);
      if (last && last.role === "user" && Array.isArray(last.content) && last.content.every((b) => b.type === "tool_result")) {
        last.content.push(...repairs);
      } else {
        messages.push({ role: "user", content: repairs });
      }
    }
    return;
  }
}
