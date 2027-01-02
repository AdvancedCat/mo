/**
 * 行式渲染器：ViewModel → stdout 的最薄实现（ADR-0002 / ADR-0009）。
 *
 * 不再直接消费 KernelEvent，而是消费 buildViewModel 的纯数据快照；为了保住现有
 * 外观，按 entry.seq 只消费增量。prime() 用来把 resume 历史推进到基线，不重放输出。
 *
 * ⚠️ 终端交互的铁律：一个 stdin 只能挂一个 readline 接口（Node 文档建议）。
 * 这里不自己创建接口，由 LineFrontend 创建并注入全局唯一实例——曾经每次提问新建接口，
 * 与 REPL 的接口共享 stdin，两边都处于回显模式，按键被回显两遍（"yy" bug）。
 */
import type { Interface } from "node:readline/promises";
import type { ContentBlock, StreamChunk } from "../core/types.ts";
import type { AskFn, PermissionCallInfo } from "../permissions/gate.ts";
import { describeSubagentDelivery } from "./delivery-format.ts";
import type { Renderer } from "./types.ts";
import type { ToolCallView, ViewModel, ViewModelDelta, ViewModelEntry } from "./view-model.ts";

const isTTY = process.stdout.isTTY === true;
const DIM = isTTY ? "\x1b[2m" : "";
const BOLD = isTTY ? "\x1b[1m" : "";
const YELLOW = isTTY ? "\x1b[33m" : "";
const RED = isTTY ? "\x1b[31m" : "";
const RESET = isTTY ? "\x1b[0m" : "";

/** 工具结果展示时的行数上限 */
const RESULT_LINES = 12;

export class CliRenderer implements Renderer {
  private lastSeq = 0;
  private chunkLineOpen = false;
  /** 当前行等待者：非 null 时收到 'line' 事件即兑现；null 时到达的行被丢弃
   *  （回合执行期间用户的按键不该漏进下一次提问） */
  private lineWaiter: ((line: string | null) => void) | null = null;
  /** stdin 已关闭（Ctrl-D/EOF）：此后任何等待立即放弃，不再挂新的等待 */
  private closed = false;

  /** rl 是 LineFrontend 创建并共享的全局唯一 readline 接口（见文件头注释） */
  constructor(private rl: Interface) {
    this.rl.on("line", (line: string) => {
      this.lineWaiter?.(line);
    });
    // close（EOF）时兑现挂起中的等待（返回 null 让提问方放弃）——'line' 永远不会再来了，
    // 不处理的话权限提问在 stdin 关闭后会永远挂起（进程表现为无响应，只能 kill）
    this.rl.on("close", () => {
      this.closed = true;
      this.lineWaiter?.(null);
    });
  }

  start(): void {
    // 行式模式无需 raw mode；保留生命周期实现，便于装配层统一调用
  }

  stop(): void {
    // readline 由 Frontend 拥有并关闭；这里只恢复内部等待状态
    this.lineWaiter = null;
  }

  prime(viewModel: ViewModel): void {
    this.lastSeq = viewModel.entries.reduce((max, entry) => Math.max(max, entry.seq), 0);
    this.chunkLineOpen = false;
  }

  render(viewModel: ViewModel): void {
    for (const entry of viewModel.entries) {
      if (entry.seq <= this.lastSeq) continue;
      this.renderEntry(entry);
      this.lastSeq = entry.seq;
    }
  }

  renderDelta(delta: ViewModelDelta): void {
    for (const entry of delta.entries) {
      if (entry.seq <= this.lastSeq) continue;
      this.renderEntry(entry);
      this.lastSeq = entry.seq;
    }
  }

  private renderEntry(entry: ViewModelEntry): void {
    switch (entry.kind) {
      case "assistant-chunk":
        this.renderChunk(entry.chunk);
        break;
      case "assistant-message":
        // 本进程已经流式输出过同一消息时不能重复打印；恢复历史没有 chunk，需要完整展示
        if (!entry.message.streamed) this.renderContent(entry.message.content);
        break;
      case "permission-request":
        this.finishChunkLine();
        process.stdout.write(`${DIM}⟐ 权限请求 ${entry.view.toolName} ${entry.view.inputPreview}${RESET}\n`);
        break;
      case "permission-decision": {
        this.finishChunkLine();
        const d = entry.view;
        const mark = d.decision === "allow" ? "✓" : "✗";
        const via = d.source !== undefined ? ` · ${d.source}${d.matched !== undefined ? `:${d.matched}` : ""}` : "";
        const reason = d.reason !== undefined ? ` · ${d.reason}` : "";
        process.stdout.write(`${DIM}⟐ 权限决策 ${mark} ${d.decision}${via}${reason}${RESET}\n`);
        break;
      }
      case "tool-result":
        this.renderToolResult(entry.view);
        break;
      case "compaction-end":
        this.finishChunkLine();
        process.stdout.write(
          `${DIM}⇩ 上下文压缩：${entry.view.droppedMessages ?? 0} 条消息 → 摘要（保留最近 ${entry.view.keptMessages ?? 0} 条）${RESET}\n`,
        );
        break;
      case "subagent-started":
        this.finishChunkLine();
        process.stdout.write(`${DIM}◇ 子 agent 启动（工具：${entry.data.tools.join("/")} · trace: ${entry.data.subTracePath}）${RESET}\n`);
        break;
      case "subagent-end": {
        this.finishChunkLine();
        const tokens = entry.data.inputTokens + entry.data.outputTokens;
        const info = describeSubagentDelivery(entry.data);
        if (info !== null) {
          const color = info.icon === "⚠" ? YELLOW : info.icon === "✗" ? RED : DIM;
          process.stdout.write(
            `${color}◇ 子 agent 结束（${info.icon} ${info.label} · ${entry.data.modelCalls} 次调用 · ${tokens} tokens）${RESET}\n`,
          );
          if (info.nextStep !== undefined) {
            process.stdout.write(`${DIM}  下一步：${info.nextStep}${RESET}\n`);
          }
        } else {
          process.stdout.write(
            `${DIM}◇ 子 agent 结束（${entry.data.reason} · ${entry.data.modelCalls} 次调用 · ${tokens} tokens）${RESET}\n`,
          );
        }
        break;
      }
      case "turn-end":
        if (entry.data.reason !== "completed") {
          this.finishChunkLine();
          process.stdout.write(`${DIM}— turn 结束：${entry.data.reason}${RESET}\n`);
        } else if (entry.notice !== undefined) {
          this.finishChunkLine();
          process.stdout.write(`${YELLOW}${entry.notice.text}${RESET}\n`);
        }
        break;
      case "agent-error":
        this.finishChunkLine();
        process.stdout.write(`${RED}[error·${entry.data.stage}] ${entry.data.message}${RESET}\n`);
        break;
      default:
        // user/message 由终端提示符回显，tool/started 与 compaction/start 原行式外观不展示
        break;
    }
  }

  private renderChunk(chunk: StreamChunk): void {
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

  private renderContent(content: string | ContentBlock[]): void {
    if (typeof content === "string") {
      process.stdout.write(content);
      this.chunkLineOpen = true;
      return;
    }
    for (const block of content) {
      if (block.type === "text") {
        process.stdout.write(block.text);
        this.chunkLineOpen = true;
      } else if (block.type === "tool_use") {
        this.finishChunkLine();
        process.stdout.write(`${BOLD}⚡ ${block.name}${RESET} `);
      }
    }
  }

  private renderToolResult(result: ToolCallView): void {
    this.finishChunkLine();
    const head =
      result.status === "partial" ? `${YELLOW}⚠`
      : result.status === "unknown" ? `${YELLOW}?`
      : result.isError === true ? `${RED}✗`
      : `${DIM}✓`;
    const content = result.result ?? "";
    const lines = content.split("\n");
    const shown = lines.slice(0, RESULT_LINES).join("\n");
    const more = lines.length > RESULT_LINES ? `\n${DIM}…（共 ${lines.length} 行，详见 trace）${RESET}` : "";
    const indent = (text: string) => text.split("\n").map((l) => `  ${l}`).join("\n");
    process.stdout.write(`  ${head} ${result.toolName} ${DIM}(${result.durationMs ?? 0}ms)${RESET}\n${DIM}${indent(shown)}${RESET}${more}\n`);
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
}
