/**
 * 块组装器：把流式 chunk 序列累积成内容块。
 *
 * 工程要点（M0 蓝图「协议要点」）：工具参数以 JSON 字符串增量（input_json_delta）
 * 到达，收流时只做字符串拼接，流结束后才 parse；parse 失败不抛异常——
 * 在块上标记 inputError，由 loop 决定「不执行、生成报错的 tool_result 回喂」。
 */
import type { ContentBlock, StopReason, StreamChunk, TextBlock, ToolUseBlock, TokenUsage } from "./types.ts";

interface PendingBlock {
  index: number;
  blockType: "text" | "tool_use" | "thinking";
  id: string | undefined;
  name: string | undefined;
  text: string;
  inputJson: string;
}

export class BlockAssembler {
  private pending = new Map<number, PendingBlock>();
  private done: ContentBlock[] = [];
  private _stopReason: StopReason = "end_turn";
  private _usage: TokenUsage = { inputTokens: 0, outputTokens: 0 };
  private readonly redactText: ((text: string) => string) | undefined;

  constructor(redactText?: (text: string) => string) {
    this.redactText = redactText;
  }

  push(chunk: StreamChunk): void {
    switch (chunk.type) {
      case "block-start":
        this.pending.set(chunk.index, {
          index: chunk.index,
          blockType: chunk.blockType,
          id: chunk.id,
          name: chunk.name,
          text: "",
          inputJson: "",
        });
        break;
      case "text-delta": {
        const block = this.pending.get(chunk.index);
        if (block) block.text += chunk.text;
        break;
      }
      case "tool-call-delta": {
        const block = this.pending.get(chunk.index);
        if (block) block.inputJson += chunk.argumentsDelta;
        break;
      }
      case "block-end": {
        const block = this.pending.get(chunk.index);
        if (block) {
          this.pending.delete(chunk.index);
          const finalized = this.finalize(block);
          if (finalized) this.done.push(finalized);
        }
        break;
      }
      case "usage":
        this._usage = { ...this._usage, ...chunk.usage };
        break;
      case "finish":
        this._stopReason = chunk.reason;
        break;
    }
  }

  /** 流结束后调用：未收到 block-end 的残块（截断场景）也一并收编，标记 inputError */
  blocks(): ContentBlock[] {
    const rest = [...this.pending.values()].sort((a, b) => a.index - b.index).map((b) => this.finalize(b));
    this.pending.clear();
    return [...this.done, ...rest].filter((b): b is ContentBlock => b !== null);
  }

  get stopReason(): StopReason {
    return this._stopReason;
  }

  get usage(): TokenUsage {
    return this._usage;
  }

  private finalize(block: PendingBlock): ContentBlock | null {
    if (block.blockType === "text") {
      const text: TextBlock = { type: "text", text: block.text };
      return text;
    }
    if (block.blockType === "tool_use") {
      const use: ToolUseBlock = {
        type: "tool_use",
        id: block.id ?? "",
        name: block.name ?? "",
        input: {},
      };
      if (block.inputJson.length > 0) {
        // ADR-0010：在 200 字符截断前先脱敏坏参数，避免切点残留半截凭证
        const safeSnippet = () =>
          (this.redactText ? this.redactText(block.inputJson) : block.inputJson).slice(0, 200);
        try {
          const parsed = JSON.parse(block.inputJson) as unknown;
          if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
            use.inputError = `arguments must be a JSON object, got: ${safeSnippet()}`;
          } else {
            use.input = parsed as Record<string, unknown>;
          }
        } catch {
          // ADR-0010：不拼接 V8 原始 JSON.parse 异常文案（其可能截取未脱敏输入前缀），只附已脱敏切片
          use.inputError = `arguments are not valid JSON: ${safeSnippet()}`;
        }
      }
      return use;
    }
    // thinking 块 M1 不进模型可见消息，也不展示——彻底丢弃
    return null;
  }
}
