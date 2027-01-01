/**
 * replay 确定性验证器（M2）——同一条流重放复现（ADR-0003 决策 3）。
 *
 * 本地验证，不调 API、不执行工具（模型侧输出有温度，确定性不由 harness 保证；
 * DoD 2 的「模型收到的上下文逐字节一致」验证的是**请求侧派生的确定性**）：
 *
 * 1. 流完整性：首事件 session/start、seq 严格单调、信封形状合法；
 *    读取与 resume/fork 共享同一容错入口（kill -9 撕裂的尾行被丢弃并在报告中注明）——
 *    被 kill 过的 trace 恰是最需要确定性验证的对象，验证器不能比恢复路径更脆；
 * 2. 增量一致性：无 compaction/resume/fork 的相邻两次模型调用之间，上下文满足
 *    「前缀逐字节不变 + 只增」（历史不可变）——第 k+1 次派生必须逐字节等于
 *    「第 k 次派生 + assistant_k + 新增尾部」；
 * 3. resume/fork 无损：恢复点前后派生的公共前缀必须覆盖到恢复前最后一条 assistant
 *    消息为止——恢复只允许「追加修复与注入」，不允许改写任何历史；
 * 4. compaction 形态：压缩后上下文 = [摘要] + 保留区；保留区与压缩前的尾部逐字节一致；
 * 5. 协议不变量：全流派生的消息满足 tool_use↔tool_result 全配对、无连续同角色消息。
 */
import { readEventFileTolerant } from "./event-log.ts";
import { deriveMessages } from "./derive.ts";
import type {
  AssistantMessageData,
  CompactionEndData,
  ContentBlock,
  EventEnvelope,
  Message,
  SubagentEndData,
  SubagentStartedData,
  ToolResultData,
} from "./types.ts";

export interface ReplayCheck {
  name: string;
  ok: boolean;
  detail?: string;
}

export interface ReplayReport {
  file: string;
  ok: boolean;
  checks: ReplayCheck[];
  stats: {
    events: number;
    modelCalls: number;
    toolCalls: number;
    unknownResults: number;
    compactions: number;
    resumes: number;
    forks: number;
  };
}

const byteEqual = (a: Message[], b: Message[]): boolean => JSON.stringify(a) === JSON.stringify(b);

/** 求两个消息序列的最长公共前缀长度（逐字节语义） */
function commonPrefixLength(a: Message[], b: Message[]): number {
  let i = 0;
  while (i < a.length && i < b.length && JSON.stringify(a[i]) === JSON.stringify(b[i])) i++;
  return i;
}

/** 消息内容规范化为块列表（string → 单 text 块）：连续 user 归一只改形状不改块内容 */
function blocksOf(m: Message): ContentBlock[] {
  return typeof m.content === "string" ? [{ type: "text", text: m.content }] : [...m.content];
}

/** tail 的块序列作为连续子序列出现在 after 的某条消息里（块级逐字节比较——
 *  既要容忍合并形态（评审 F3：压缩前尾消息与摘要合并后不再作为独立消息存在），
 *  又要避开 JSON 嵌套转义陷阱（跨层字符串 includes 必然 mismatch）） */
function blocksAppearIntact(tail: Message, after: readonly Message[]): boolean {
  const needle = blocksOf(tail);
  if (needle.length === 0) return true;
  const needleSig = needle.map((b) => JSON.stringify(b));
  for (const m of after) {
    const hay = blocksOf(m);
    for (let start = 0; start + needleSig.length <= hay.length; start++) {
      let all = true;
      for (let i = 0; i < needleSig.length; i++) {
        if (JSON.stringify(hay[start + i]) !== needleSig[i]) {
          all = false;
          break;
        }
      }
      if (all) return true;
    }
  }
  return false;
}

export function replayTrace(filePath: string): ReplayReport {
  // 容错读取（只读消费方，忽略物理截断——与 resume/fork 同一入口，验证三律 3）：
  // 撕裂尾行被丢弃而非让验证器崩溃；丢弃多少在检查项中如实报告，不静默缩水校验范围
  const { events, truncatedBytes } = readEventFileTolerant(filePath);
  const checks: ReplayCheck[] = [];
  const check = (name: string, ok: boolean, detail?: string | undefined) => {
    if (detail === undefined) checks.push({ name, ok });
    else checks.push({ name, ok, detail });
  };
  if (truncatedBytes !== null) {
    check("尾部撕裂行已丢弃（与 resume/fork 容错口径一致）", true, `残缺尾行 ${truncatedBytes} 字节未参与校验`);
  }

  const assistants = events.filter((e) => e.type === "assistant/message");
  const countToolUses = (e: EventEnvelope): number => {
    const content = (e.data as AssistantMessageData).message.content;
    if (!Array.isArray(content)) return 0;
    return content.filter((b) => b.type === "tool_use").length;
  };
  const stats = {
    events: events.length,
    modelCalls: assistants.length,
    toolCalls: assistants.reduce((n, e) => n + countToolUses(e), 0),
    unknownResults: events.filter((e) => e.type === "tool/result" && (e.data as { origin?: string }).origin === "unknown").length,
    compactions: events.filter((e) => e.type === "compaction/end").length,
    resumes: events.filter((e) => e.type === "session/resume").length,
    forks: events.filter((e) => e.type === "session/fork").length,
  };

  // ① 流完整性
  check("首事件是 session/start", events.length > 0 && events[0]!.type === "session/start",
    events.length === 0 ? "事件文件为空" : events[0]!.type);
  let monotonic = true;
  for (let i = 1; i < events.length; i++) {
    if (events[i]!.seq <= events[i - 1]!.seq) {
      monotonic = false;
      check("seq 严格单调（空洞合法）", false, `第 ${i} 条 seq=${events[i]!.seq}，前一条 seq=${events[i - 1]!.seq}`);
      break;
    }
  }
  if (monotonic) check("seq 严格单调（空洞合法）", true);
  const wellFormed = events.every((e) => {
    if (typeof e.type !== "string" || typeof e.seq !== "number" || e.data === undefined) return false;
    // 关键事件类型的 data 内部形状（畸形事件不应让验证器崩溃，而是被检查抓到）
    if (e.type === "user/message" || e.type === "assistant/message") {
      const d = e.data as { message?: { content?: unknown } };
      return d.message !== undefined && d.message.content !== undefined;
    }
    return true;
  });
  check("信封形状合法（type/seq/data）", wellFormed,
    wellFormed ? undefined : "存在畸形事件（消息事件缺 message/content），跳过逐调用重派");

  // ②③④ 逐模型调用重派 + 分段一致性（事件形状非法时无意义，跳过）
  const disruptors = new Set(["compaction/end", "session/resume", "session/fork"]);
  let prevDerived: Message[] | null = null;
  let prevAssistant: EventEnvelope | null = null;
  let incrementalChecks = 0;
  for (const a of wellFormed ? assistants : []) {
    const before = events.filter((e) => e.seq < a.seq);
    const derived = deriveMessages(before);

    if (prevDerived !== null && prevAssistant !== null) {
      const gap = events.filter((e) => e.seq > prevAssistant!.seq && e.seq < a.seq);
      const disrupted = gap.some((e) => disruptors.has(e.type));
      if (!disrupted) {
        // 无干扰段：上下文 = 前一步 + assistant + 新增尾部，前缀逐字节不可变
        const expectedPrefix = [...prevDerived, (prevAssistant.data as AssistantMessageData).message];
        const ok = byteEqual(derived.slice(0, expectedPrefix.length), expectedPrefix);
        check(`增量一致性 @seq=${a.seq}（第 ${assistants.indexOf(a) + 1} 次调用）`, ok,
          ok ? undefined : "历史前缀被改写——派生不是纯追加");
        incrementalChecks++;
      }
    }

    // resume/fork 无损断言（第五轮评审 F1 修正基线）：基线必须取**恢复事件之前一刻**
    // 的派生——若同一区间先发生了 compaction，恢复前的合法投影已是压缩后形态；
    // 拿压缩前的 prevDerived 比较会把合法的压缩改写误归因于恢复。
    // 只针对 session/resume|fork（compaction 走形态断言）。
    // 覆盖到最后一条 assistant 要求公共前缀条数 > 其下标（cp = k 覆盖下标 [0,k)）
    const gapResumed = events.filter(
      (e) => e.seq > (prevAssistant?.seq ?? 0) && e.seq < a.seq && (e.type === "session/resume" || e.type === "session/fork"),
    );
    if (gapResumed.length > 0) {
      const resumeEvent = gapResumed[gapResumed.length - 1]!;
      const baseline = deriveMessages(events.filter((e) => e.seq < resumeEvent.seq));
      const lastAssistantIdx = findLastAssistantIndex(baseline);
      const cp = commonPrefixLength(baseline, derived);
      const ok = lastAssistantIdx === -1 || cp > lastAssistantIdx;
      check(`恢复无损 @seq=${a.seq}`, ok,
        ok ? `公共前缀 ${cp} 条（恢复前最后一条 assistant 位于 ${lastAssistantIdx}）`
           : `公共前缀仅 ${cp} 条，恢复改写了历史（assistant 位于 ${lastAssistantIdx}）`);
    }

    // compaction 形态断言
    const gapCompacted = events.find((e) => e.seq > (prevAssistant?.seq ?? 0) && e.seq < a.seq && e.type === "compaction/end");
    if (gapCompacted) {
      const d = gapCompacted.data as CompactionEndData;
      // 摘要必须出现在压缩后上下文的首位：独立消息（string）或与保留区首条 user 合并后的首个 text 块
      // （连续 user 归一会把 [摘要 user, 保留 user…] 合并为一条——协议角色交替要求，内容语义不变）
      const first = derived[0];
      const summaryAtHead = first?.role === "user" && (
        (typeof first.content === "string" && first.content === d.summary) ||
        (Array.isArray(first.content) && first.content[0]?.type === "text" && first.content[0].text === d.summary)
      );
      check(`压缩形态 @seq=${a.seq}：摘要在首位`, summaryAtHead);
      // 保留区按 cutSeq 重建验证（第三轮评审 F2，第四轮评审 F2 修正区间）：
      // 期望 = cut 之后、下一次模型调用之前的全部可见事件派生——**含压缩之后、
      // 调用之前追加的事件**（resume 注入的 context/inject、新 user 消息等），
      // 否则「压缩后立即中断并恢复」的合法轨迹会被误判为确定性失败。
      // 排除 compaction/end 自身：含它会让期望派生做替换投影、把摘要算进期望，
      // 断言退化为自比较。derived 必须逐字节等于 [摘要] + 期望——角色与完整块顺序
      // 都在比较范围内；唯一容差：期望首条是 user 时允许与摘要合并（连续 user 归一）
      const expected = deriveMessages(
        events.filter((e) => e.seq > d.cutSeq && e.seq < a.seq && e.type !== "compaction/end"),
      );
      let retainedOk: boolean;
      let retainedDetail: string;
      if (expected.length === 0) {
        retainedOk = derived.length === 1;
        retainedDetail = "保留区为空：压缩后应只剩摘要一条";
      } else if (derived.length === expected.length + 1) {
        retainedOk = byteEqual(derived.slice(1), expected);
        retainedDetail = `独立摘要 + 保留 ${expected.length} 条`;
      } else if (derived.length === expected.length && expected[0]!.role === "user" && derived[0]!.role === "user") {
        retainedOk = byteEqual(derived.slice(1), expected.slice(1)) && blocksAppearIntact(expected[0]!, [derived[0]!]);
        retainedDetail = `摘要与保留首条 user 合并 + 其余 ${expected.length - 1} 条`;
      } else {
        retainedOk = false;
        retainedDetail = `derived ${derived.length} 条 vs 期望保留 ${expected.length} 条，结构不符`;
      }
      check(`压缩形态 @seq=${a.seq}：保留区按 cutSeq 原样保留`, retainedOk, retainedDetail);
    }

    prevDerived = derived;
    prevAssistant = a;
  }
  // 兜底：多次调用、无 compaction/resume/fork 干扰的流若一处增量断言都没跑过，
  // 说明验证器漏检（断言被意外跳过），报失败。单次调用的流（一问一答）本就没有
  // 相邻调用段可校验，合法跳过、不判失败
  if (prevDerived !== null && stats.modelCalls >= 2 && incrementalChecks === 0 && stats.compactions + stats.resumes + stats.forks === 0) {
    check("增量一致性（至少一处）", false, "没有任何可校验的相邻调用段");
  }

  // ⑤ 协议不变量（全流派生；事件形状非法时跳过——畸形事件由形状检查负责报告）
  const finalMessages = wellFormed ? deriveMessages(events) : [];
  const allToolUses = new Set<string>();
  for (const m of finalMessages) {
    if (typeof m.content !== "string") {
      for (const b of m.content) if (b.type === "tool_use") allToolUses.add(b.id);
    }
  }
  const allToolResults = new Set<string>();
  for (const m of finalMessages) {
    if (typeof m.content !== "string") {
      for (const b of m.content) if (b.type === "tool_result") allToolResults.add(b.toolUseId);
    }
  }
  const unpaired = [...allToolUses].filter((id) => !allToolResults.has(id));
  check("tool_use↔tool_result 全配对", unpaired.length === 0, unpaired.length === 0 ? `${allToolUses.size} 次调用全配对` : `未配对：${unpaired.join(", ")}`);

  let alternating = true;
  for (let i = 1; i < finalMessages.length; i++) {
    if (finalMessages[i]!.role === finalMessages[i - 1]!.role) {
      alternating = false;
      break;
    }
  }
  check("消息角色交替（无连续同角色）", alternating);

  // ⑥ 新式子任务事件交付一致性（ADR-0011；旧 v1 trace 无 callId/delivery 自动跳过）
  verifySubagentDelivery(events, check);

  return {
    file: filePath,
    ok: checks.every((c) => c.ok),
    checks,
    stats,
  };
}

/** 校对新式 subagent/started + subagent/end 与原始 tool/result 的关联、顺序与恰好一次交付契约（全量原始事件口径，兼容压缩） */
function verifySubagentDelivery(
  events: readonly EventEnvelope[],
  check: (name: string, ok: boolean, detail?: string | undefined) => void,
): void {
  const rawToolUses = new Map<string, { name: string; seq: number }>();
  const resultsByCallId = new Map<string, Array<{ seq: number; data: ToolResultData }>>();
  const startedByCallId = new Map<string, { seq: number; data: SubagentStartedData }>();
  const endByCallId = new Map<string, { seq: number; data: SubagentEndData }>();
  const duplicateStartedIds: string[] = [];
  const duplicateEndIds: string[] = [];

  for (const e of events) {
    if (e.type === "assistant/message") {
      const content = (e.data as AssistantMessageData).message.content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block.type === "tool_use") rawToolUses.set(block.id, { name: block.name, seq: e.seq });
        }
      }
    } else if (e.type === "tool/result") {
      const d = e.data as ToolResultData;
      const list = resultsByCallId.get(d.callId) ?? [];
      list.push({ seq: e.seq, data: d });
      resultsByCallId.set(d.callId, list);
    } else if (e.type === "subagent/started") {
      const d = e.data as SubagentStartedData;
      if (d.callId !== undefined) {
        if (startedByCallId.has(d.callId)) duplicateStartedIds.push(d.callId);
        startedByCallId.set(d.callId, { seq: e.seq, data: d });
      }
    } else if (e.type === "subagent/end") {
      const d = e.data as SubagentEndData;
      if (d.callId !== undefined) {
        if (endByCallId.has(d.callId)) duplicateEndIds.push(d.callId);
        endByCallId.set(d.callId, { seq: e.seq, data: d });
      }
    }
  }

  const trackedCallIds = new Set([...startedByCallId.keys(), ...endByCallId.keys()]);
  if (trackedCallIds.size === 0) return;

  const issues: string[] = [];
  if (duplicateStartedIds.length > 0) {
    issues.push(`重复 subagent/started：${duplicateStartedIds.join(", ")}`);
  }
  if (duplicateEndIds.length > 0) {
    issues.push(`重复 subagent/end：${duplicateEndIds.join(", ")}`);
  }

  const windowClosingTypes = new Set([
    "assistant/message",
    "turn/end",
    "tool/started",
    "tool/result",
    "session/resume",
    "session/fork",
  ]);

  for (const callId of trackedCallIds) {
    const toolUse = rawToolUses.get(callId);
    if (toolUse === undefined) {
      issues.push(`${callId} 未对应任何 assistant tool_use`);
    } else if (toolUse.name !== "agent") {
      issues.push(`${callId} 对应工具为 ${toolUse.name} 而非 agent`);
    }

    const started = startedByCallId.get(callId);
    const end = endByCallId.get(callId);
    const rawResults = resultsByCallId.get(callId) ?? [];

    if (end !== undefined && started === undefined) {
      issues.push(`${callId} 存在 subagent/end 但缺失 subagent/started`);
    }
    if (toolUse !== undefined && started !== undefined && toolUse.seq >= started.seq) {
      issues.push(`${callId} 事件顺序异常（tool_use.seq=${toolUse.seq} >= subagent/started.seq=${started.seq}）`);
    }
    if (started !== undefined && end !== undefined && started.seq >= end.seq) {
      issues.push(`${callId} 事件顺序异常（subagent/started.seq=${started.seq} >= subagent/end.seq=${end.seq}）`);
    }

    if (rawResults.length > 1) {
      issues.push(`${callId} 存在 ${rawResults.length} 条重复 tool/result`);
      continue;
    }

    const anchorSeq = end?.seq ?? started?.seq ?? 0;
    if (rawResults.length === 0) {
      // 仅允许真正处于流尾部的未闭合中断窗口；一旦出现回合结束、后续工具执行、模型调用或恢复事件即视为窗口已关闭
      const windowClosed = events.some((e) => e.seq > anchorSeq && windowClosingTypes.has(e.type));
      if (windowClosed) {
        issues.push(`${callId} 在执行窗口关闭后仍缺失 tool/result`);
      }
      continue;
    }

    const resEntry = rawResults[0]!;
    const res = resEntry.data;
    if (res.toolName !== "agent") {
      issues.push(`${callId} 的 tool/result.toolName 为 ${res.toolName} 而非 agent`);
    }
    if (started !== undefined && started.seq >= resEntry.seq) {
      issues.push(`${callId} 事件顺序异常（subagent/started.seq=${started.seq} >= tool/result.seq=${resEntry.seq}）`);
    }
    if (end !== undefined && end.seq >= resEntry.seq) {
      issues.push(`${callId} 事件顺序异常（subagent/end.seq=${end.seq} >= tool/result.seq=${resEntry.seq}）`);
    }
    // 即使随后经 resume/fork 合成了 unknown 结果，若调度终点与首条结果之间已出现窗口关闭事件（如 turn/end），仍属异常坏流
    const closedBeforeResult = events.some(
      (e) => e.seq > anchorSeq && e.seq < resEntry.seq && windowClosingTypes.has(e.type),
    );
    if (closedBeforeResult) {
      issues.push(`${callId} 在窗口关闭后才出现 tool/result（seq=${resEntry.seq}）`);
    }

    if (res.origin === "unknown" || res.origin === "cancelled") continue;

    if (started !== undefined && end === undefined) {
      issues.push(`${callId} 已有真实执行结果但缺失 subagent/end`);
      continue;
    }
    if (end !== undefined && end.data.delivery !== undefined) {
      const expectedError = end.data.delivery !== "complete";
      if (res.isError !== expectedError) {
        issues.push(`${callId} 交付状态 delivery=${end.data.delivery} 与 tool/result.isError=${String(res.isError)} 不一致`);
      }
    }
  }

  check(
    "子任务交付契约一致性（ADR-0011）",
    issues.length === 0,
    issues.length === 0 ? `${trackedCallIds.size} 次子任务调用一致` : issues.join("；"),
  );
}

/** 派生结果中最后一条 assistant 消息的下标（无则 -1）——恢复无损断言的锚点 */
function findLastAssistantIndex(messages: Message[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]!.role === "assistant") return i;
  }
  return -1;
}

/** 人类可读报告（CLI --replay 输出） */
export function formatReplayReport(report: ReplayReport): string {
  const lines: string[] = [];
  const s = report.stats;
  lines.push(`replay: ${report.file}`);
  lines.push(`  事件 ${s.events} · 模型调用 ${s.modelCalls} · 工具调用 ${s.toolCalls}` +
    ` · 压缩 ${s.compactions} · 恢复 ${s.resumes} · 分叉 ${s.forks} · 未知结果 ${s.unknownResults}`);
  for (const c of report.checks) {
    lines.push(`  ${c.ok ? "✓" : "✗"} ${c.name}${c.detail ? ` — ${c.detail}` : ""}`);
  }
  lines.push(report.ok ? "  结论：确定性验证通过" : "  结论：确定性验证失败");
  return lines.join("\n");
}
