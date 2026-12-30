/**
 * agent 工具：派发子 agent（M3 spec——独立上下文执行探索类脏活，只回传摘要结论）。
 *
 * 形态是「子 agent = 一个工具」（ADR-0005：能力外挂为工具；M3 决策 §4）：
 * 主 loop 走完全相同的工具管线（权限 → started → invoke → result），零新调度代码。
 * invoke 内部以独立 EventLog / ContextManager 跑一个完整 runTurn——子会话的
 * 事件流是独立 trace 文件（可单独 --replay），调度边界以 subagent/started 与
 * subagent/end 事件入主流（观测与审计；derive 不投影，模型只经 tool/result 读摘要）。
 *
 * 恢复语义（与 M2 工具恢复同构）：主流「tool/started 无 result」由既有 resume
 * 合成 unknown result；子 trace 自身是完整会话；不自动续跑。
 */
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { EventLog } from "../core/event-log.ts";
import { ContextManager, makeProviderSummarizer } from "../core/context-manager.ts";
import { runTurn } from "../core/loop.ts";
import { startSession } from "../core/session.ts";
import type { AssistantMessageData, EventEnvelope, TextBlock, TurnEndReason } from "../core/types.ts";
import type { ModelProvider } from "../provider/types.ts";
import type { PermissionGate } from "../permissions/gate.ts";
import { buildSubagentPrompt } from "../prompt.ts";
import { CREDENTIAL_PROTECTION_VERSION, type CredentialRedactor } from "../security/credentials.ts";
import { truncateMiddle } from "./truncate.ts";
import type { Tool, ToolInvokeContext, ToolOutput } from "./types.ts";

/** 摘要回传上限：子 agent 最终答案进主上下文前的截断（主上下文保持线性以下增长，DoD 2） */
const MAX_SUMMARY_CHARS = 16_000;

export interface SubagentToolOptions {
  /** 工作目录（子会话 cwd 与 trace 目录的基准） */
  cwd: string;
  /** 主会话 id（子 trace 文件名前缀） */
  sessionId: string;
  /** 主事件流：subagent/started 与 subagent/end 调度事件入主流 */
  mainLog: EventLog;
  provider: ModelProvider;
  /** 复用主会话的权限门禁——子 agent 的写操作同样要用户批准（ADR-0007 是真边界） */
  gate: PermissionGate;
  /** 子 agent 工具集（装配层保证不含 agent 自身——递归派生被禁止） */
  tools: Tool[];
  /** 压缩配置（与主会话同语义透传；子会话通常小到不触发） */
  compactAtTokens?: number;
  keepChars?: number;
  /** 子 agent 单次派发内的模型调用上限 */
  maxIterations?: number;
  /** 已知凭证脱敏器（ADR-0010）：主/子会话共享同一策略 */
  redactor?: CredentialRedactor;
}

/** 从子流提取最终文本答案与用量统计（同一时刻、同一投影——都来自子 trace 落盘事件） */
function summarizeSubLog(events: readonly EventEnvelope[]): { text: string; modelCalls: number; inputTokens: number; outputTokens: number } {
  let text = "";
  let modelCalls = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  for (const event of events) {
    if (event.type !== "assistant/message") continue;
    modelCalls += 1;
    const data = event.data as AssistantMessageData;
    inputTokens += data.usage.inputTokens;
    outputTokens += data.usage.outputTokens;
    // 持续刷新为最后一条：摘要 = 子 agent 的最终答案
    const content = data.message.content;
    const blocks = typeof content === "string" ? [{ type: "text", text: content } as TextBlock] : content;
    text = blocks
      .filter((block): block is TextBlock => block.type === "text")
      .map((block) => block.text)
      .join("\n")
      .trim();
  }
  return { text, modelCalls, inputTokens, outputTokens };
}

export class SubagentTool implements Tool {
  readonly name = "agent";
  readonly description = `Dispatch a subagent with its own context window to do focused work, returning ONLY its final text answer as the result. The subagent's tool calls and intermediate output never enter this conversation — this keeps the main context small on large exploration tasks.

When to use:
- Broad exploration in an unfamiliar repo ("find where X is implemented", "map how Y flows", "list the places affected by Z").
- Bulk read-only investigation whose details would flood the main context.
When NOT to use:
- Quick lookups (one grep or one file view) — do them directly.
- Tasks needing back-and-forth with the user — the subagent has no access to this conversation.

The task prompt must be self-contained: the subagent does NOT see the current conversation. State the goal, the scope (paths, repos), and what the report should contain (e.g. file:line references).`;

  readonly parameters = {
    type: "object",
    properties: {
      task: {
        type: "string",
        description: "Self-contained task for the subagent: goal, scope, and the expected shape of the report.",
      },
    },
    required: ["task"],
  } as const;

  private readonly options: SubagentToolOptions;
  private dispatchCount = 0;

  constructor(options: SubagentToolOptions) {
    this.options = options;
  }

  async invoke(input: Record<string, unknown>, ctx?: ToolInvokeContext): Promise<ToolOutput> {
    const task = input.task;
    if (typeof task !== "string" || task.trim().length === 0) {
      return { content: "Invalid input: `task` must be a non-empty string. Describe goal, scope, and the expected report.", isError: true };
    }

    const { cwd, provider, gate, tools, redactor } = this.options;
    const subId = `${this.options.sessionId}-sub${++this.dispatchCount}-${randomBytes(2).toString("hex")}`;
    const subTracePath = join(cwd, "traces", `${subId}.jsonl`);
    const subLog = new EventLog(subTracePath, ...(redactor !== undefined ? [{ redactor }] : []));
    const rawPrompt = buildSubagentPrompt(cwd, provider.model, redactor);
    const systemPrompt = redactor ? redactor.redactText(rawPrompt) : rawPrompt;
    startSession(subLog, {
      sessionId: subId,
      providerName: provider.name,
      model: provider.model,
      cwd,
      mode: "subagent",
      systemPrompt,
      ...(redactor !== undefined ? { credentialProtection: { version: CREDENTIAL_PROTECTION_VERSION } } : {}),
    });
    this.options.mainLog.append("subagent/started", {
      prompt: task,
      subTracePath,
      model: provider.model,
      tools: tools.map((t) => t.name),
    });
    subLog.append("user/message", { message: { role: "user", content: task } });

    const contextManager = new ContextManager(subLog, {
      ...(this.options.compactAtTokens !== undefined ? { compactAtTokens: this.options.compactAtTokens } : {}),
      ...(this.options.keepChars !== undefined ? { keepChars: this.options.keepChars } : {}),
      summarize: makeProviderSummarizer(provider),
      ...(redactor !== undefined ? { redactor } : {}),
    });

    const projectEndStats = (stats: ReturnType<typeof summarizeSubLog>) => ({
      modelCalls: stats.modelCalls,
      inputTokens: stats.inputTokens,
      outputTokens: stats.outputTokens,
    });

    let reason: TurnEndReason;
    try {
      reason = await runTurn(
        {
          log: subLog,
          contextManager,
          provider,
          tools,
          gate,
          systemPrompt,
          ...(this.options.maxIterations !== undefined ? { maxIterations: this.options.maxIterations } : {}),
          ...(redactor !== undefined ? { redactor } : {}),
        },
        ctx?.signal ?? new AbortController().signal,
      );
    } catch (err) {
      // 程序缺陷炸穿（runTurn 已兜 provider/context 错误，这里只剩装配缺陷）：
      // 调度终点事件仍要入流，主流的观测不缺角；仅显式投影统计字段，不夹带未截断正文
      const stats = summarizeSubLog(subLog.persisted());
      this.options.mainLog.append("subagent/end", { reason: "error", ...projectEndStats(stats) });
      throw err;
    }

    const stats = summarizeSubLog(subLog.persisted());
    this.options.mainLog.append("subagent/end", { reason, ...projectEndStats(stats) });
    // ADR-0010：在 16k 摘要截断前先脱敏，避免切点残留半截凭证
    const safeText = redactor ? redactor.redactText(stats.text) : stats.text;
    const summary = truncateMiddle(
      safeText,
      MAX_SUMMARY_CHARS,
      "summary",
      "Dispatch a narrower follow-up task asking for the specifics you need.",
    );

    if (reason === "completed") {
      if (stats.text.length === 0) {
        return { content: `The subagent finished without a text answer (${stats.modelCalls} model calls). Re-dispatch with a task that asks for an explicit report.`, isError: true };
      }
      return { content: summary };
    }
    const partial = stats.text.length > 0 ? `\n\nPartial findings from the subagent:\n${summary}` : "";
    return { content: `The subagent ended with reason "${reason}" (${stats.modelCalls} model calls).${partial}`, isError: true };
  }
}
