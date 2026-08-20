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

  /** rl 是 cli.ts 创建并共享的全局唯一 readline 接口（见文件头注释） */
  constructor(private rl: Interface) {}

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
      case "tool/result":
        this.handleToolResult(event.data as ToolResultData);
        break;
      case "agent/error": {
        const d = event.data as { stage: string; message: string };
        this.finishChunkLine();
        process.stdout.write(`${RED}[error·${d.stage}] ${d.message}${RESET}\n`);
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

  /** 权限提问（注入给 CliGate）：渲染层承担提问（ADR-0007 决策 2） */
  readonly ask: AskFn = async (info: PermissionCallInfo): Promise<boolean> => {
    this.finishChunkLine();
    for (;;) {
      const answer = await this.rl.question(`允许执行 ${BOLD}${info.toolName}${RESET} ${info.inputPreview} ? [y/N] `);
      const a = answer.trim().toLowerCase();
      if (a === "y" || a === "yes") return true;
      if (a === "n" || a === "no" || a === "") return false;
    }
  };
}
