/**
 * 渲染层：KernelEvent 流 → stdout 的最薄实现（ADR-0002）。
 *
 * 内核只广播结构化事件，本文件负责一切终端交互：
 * - assistant chunk 流式打印（text 原样、tool call 摘要行）
 * - 工具结果缩进展示（截断）
 * - 权限确认提问（readline y/n，经 CliGate 的 ask 回调）
 * - REPL 输入提示与错误显示
 * 不含任何内核逻辑；换成 TUI/Web 时新增一个渲染实现即可，内核零改动。
 *
 * ⚠️ 终端交互的铁律：一个 stdin 只能挂一个 readline 接口（Node 文档建议）。
 * 这里不自己创建接口，由 cli.ts 注入全局唯一实例——曾经每次提问新建接口，
 * 与 REPL 的接口共享 stdin，两边都处于回显模式，按键被回显两遍（"yy" bug）。
 */
import type { Interface } from "node:readline/promises";
import type { EventEnvelope, StreamChunk, ToolResultData } from "../core/types.ts";
import type { AskFn, PermissionCallInfo } from "../permissions/gate.ts";

const isTTY = process.stdout.isTTY === true;
const DIM = isTTY ? "\x1b[2m" : "";
const BOLD = isTTY ? "\x1b[1m" : "";
const RED = isTTY ? "\x1b[31m" : "";
const RESET = isTTY ? "\x1b[0m" : "";

/** 工具结果展示时的行数上限 */
const RESULT_LINES = 12;

export class CliRenderer {
  private chunkLineOpen = false;
  /** 当前行等待者：非 null 时收到 'line' 事件即兑现；null 时到达的行被丢弃
   *  （回合执行期间用户的按键不该漏进下一次提问） */
  private lineWaiter: ((line: string | null) => void) | null = null;
  /** stdin 已关闭（Ctrl-D/EOF）：此后任何等待立即放弃，不再挂新的等待 */
  private closed = false;

  /** rl 是 cli.ts 创建并共享的全局唯一 readline 接口（见文件头注释） */
  constructor(private rl: Interface) {
    rl.on("line", (line: string) => {
      this.lineWaiter?.(line);
    });
    // close（EOF）时兑现挂起中的等待（返回 null 让提问方放弃）——'line' 永远不会再来了，
    // 不处理的话权限提问在 stdin 关闭后会永远挂起（进程表现为无响应，只能 kill）
    rl.on("close", () => {
      this.closed = true;
      this.lineWaiter?.(null);
    });
  }

  /** 打印提示并等一行输入；signal 中止或 stdin 已关闭时返回 null（rl.question 无法取消，故自管等待者） */
  private async readLine(prompt: string, signal?: AbortSignal): Promise<string | null> {
    process.stdout.write(prompt);
    if (signal?.aborted || this.closed) return null;
    const linePromise = new Promise<string | null>((resolve) => {
      this.lineWaiter = resolve;
    });
    if (!signal) {
      try {
        return await linePromise;
      } finally {
        this.lineWaiter = null;
      }
    }
    const abortPromise = new Promise<null>((resolve) =>
      signal.addEventListener("abort", () => resolve(null), { once: true }),
    );
    try {
      return await Promise.race([linePromise, abortPromise]);
    } finally {
      this.lineWaiter = null;
    }
  }

  /** 订阅 KernelEvent 广播流（持久事件与瞬态 chunk 都从这里来） */
  handle(event: EventEnvelope): void {
    switch (event.type) {
      case "assistant/chunk":
        this.handleChunk(event.data as StreamChunk);
        break;
      case "permission/request": {
        const d = event.data as { toolName: string; inputPreview: string };
        this.finishChunkLine();
        process.stdout.write(`${DIM}⟐ 权限请求 ${d.toolName} ${d.inputPreview}${RESET}\n`);
        break;
      }
      case "permission/decision": {
        const d = event.data as { decision: string; source?: string; matched?: string; reason?: string };
        this.finishChunkLine();
        const mark = d.decision === "allow" ? "✓" : "✗";
        const via = d.source !== undefined ? ` · ${d.source}${d.matched !== undefined ? `:${d.matched}` : ""}` : "";
        const reason = d.reason !== undefined ? ` · ${d.reason}` : "";
        process.stdout.write(`${DIM}⟐ 权限决策 ${mark} ${d.decision}${via}${reason}${RESET}\n`);
        break;
      }
      case "tool/result":
        this.handleToolResult(event.data as ToolResultData);
        break;
      case "agent/error": {
        const d = event.data as { stage: string; message: string };
        this.finishChunkLine();
        process.stdout.write(`${RED}[error·${d.stage}] ${d.message}${RESET}\n`);
        break;
      }
      case "compaction/end": {
        const d = event.data as { droppedMessages: number; keptMessages: number };
        this.finishChunkLine();
        process.stdout.write(`${DIM}⇩ 上下文压缩：${d.droppedMessages} 条消息 → 摘要（保留最近 ${d.keptMessages} 条）${RESET}\n`);
        break;
      }
      case "subagent/started": {
        const d = event.data as { subTracePath: string; tools: string[] };
        this.finishChunkLine();
        process.stdout.write(`${DIM}◇ 子 agent 启动（工具：${d.tools.join("/")} · trace: ${d.subTracePath}）${RESET}\n`);
        break;
      }
      case "subagent/end": {
        const d = event.data as { reason: string; modelCalls: number; inputTokens: number; outputTokens: number };
        this.finishChunkLine();
        process.stdout.write(`${DIM}◇ 子 agent 结束（${d.reason} · ${d.modelCalls} 次调用 · ${d.inputTokens + d.outputTokens} tokens）${RESET}\n`);
        break;
      }
      case "turn/end": {
        const d = event.data as { reason: string };
        if (d.reason !== "completed") {
          this.finishChunkLine();
          process.stdout.write(`${DIM}— turn 结束：${d.reason}${RESET}\n`);
        }
        break;
      }
      default:
        break;
    }
  }

  private handleChunk(chunk: StreamChunk): void {
    if (chunk.type === "text-delta") {
      process.stdout.write(chunk.text);
      this.chunkLineOpen = true;
    } else if (chunk.type === "block-start" && chunk.blockType === "tool_use") {
      this.finishChunkLine();
      process.stdout.write(`${BOLD}⚡ ${chunk.name ?? "tool"}${RESET} `);
    } else if (chunk.type === "tool-call-delta") {
      // 参数 JSON 增量不打印（噪音）；已经在行首打印了工具名
    }
  }

  private handleToolResult(result: ToolResultData): void {
    this.finishChunkLine();
    const head = result.isError ? `${RED}✗` : `${DIM}✓`;
    const lines = result.content.split("\n");
    const shown = lines.slice(0, RESULT_LINES).join("\n");
    const more = lines.length > RESULT_LINES ? `\n${DIM}…（共 ${lines.length} 行，详见 trace）${RESET}` : "";
    const indent = (text: string) => text.split("\n").map((l) => `  ${l}`).join("\n");
    process.stdout.write(`  ${head} ${result.toolName} ${DIM}(${result.durationMs}ms)${RESET}\n${DIM}${indent(shown)}${RESET}${more}\n`);
  }

  private finishChunkLine(): void {
    if (this.chunkLineOpen) {
      process.stdout.write("\n");
      this.chunkLineOpen = false;
    }
  }

  /** 权限提问（注入给 ModeGate）：渲染层承担提问（ADR-0007 决策 2）；
   *  signal 中止（回合被 Ctrl-C 打断）或 stdin 关闭（EOF）时立即放弃提问，
   *  返回 false 交由 gate 走 deny——fail-closed */
  readonly ask: AskFn = async (info: PermissionCallInfo, signal?: AbortSignal): Promise<boolean> => {
    this.finishChunkLine();
    for (;;) {
      const answer = await this.readLine(`允许执行 ${BOLD}${info.toolName}${RESET} ${info.inputPreview} ? [y/N] `, signal);
      if (answer === null) return false;
      const a = answer.trim().toLowerCase();
      if (a === "y" || a === "yes") return true;
      if (a === "n" || a === "no" || a === "") return false;
    }
  };
}
