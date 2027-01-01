/**
 * Anthropic Messages 协议 provider（对接 GLM Coding Plan 的 Anthropic 兼容端点）。
 *
 * 按 ADR-0004「流式解析自己写」：原生 fetch + 手写 SSE 解析，不依赖任何 SDK。
 * wire 格式与内核中性形状同构（都是 Anthropic 风格内容块），本文件只做三件事：
 *   1. 请求方向：中性消息/tool schema → wire JSON（camelCase → snake_case）
 *   2. 响应方向：SSE 流 → 中性 StreamChunk（块/增量语义 1:1）
 *   3. 重试：429/5xx/网络错误指数退避重试 3 次；流一旦开始不重试（M1 简化）
 */
import type { ContentBlock, Message, StopReason, StreamChunk } from "../core/types.ts";
import { ProviderError, type GenerateRequest, type ModelProvider, type ToolSchema } from "./types.ts";

export interface AnthropicProviderConfig {
  apiKey: string;
  baseUrl: string; // 形如 https://open.bigmodel.cn/api/anthropic
  model: string;
  maxRetries?: number; // 默认 3
  /** 可选脱敏函数（ADR-0010）：HTTP/SSE 错误响应在 300/500 字符截断前脱敏 */
  redactText?: (text: string) => string;
}

// ===== wire 类型（只写用到的字段；snake_case 与 API 文档一致） =====

interface WireContentBlock {
  type: "text" | "tool_use" | "tool_result";
  text?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  content?: string;
  is_error?: boolean;
}

interface WireMessage {
  role: "user" | "assistant";
  content: string | WireContentBlock[];
}

function toWireMessage(message: Message): WireMessage {
  if (typeof message.content === "string") return { role: message.role, content: message.content };
  return {
    role: message.role,
    content: message.content.map((block: ContentBlock): WireContentBlock => {
      if (block.type === "text") return { type: "text", text: block.text };
      if (block.type === "tool_use") return { type: "tool_use", id: block.id, name: block.name, input: block.input };
      return { type: "tool_result", tool_use_id: block.toolUseId, content: block.content, is_error: block.isError };
    }),
  };
}

function toWireTool(tool: ToolSchema): { name: string; description: string; input_schema: Record<string, unknown> } {
  return { name: tool.name, description: tool.description, input_schema: tool.parameters };
}

// ===== SSE 解析 =====

export interface SseEvent {
  event: string;
  data: unknown;
}

/**
 * 把字符串/字节 chunk 流解析成 SSE 事件。独立成函数便于测试：
 * 分块边界切断 `data:` 行、\r\n 行尾、多 data 行等边界情况都在测试里覆盖。
 */
export async function* parseSse(
  input: AsyncIterable<string | Uint8Array>,
  signal?: AbortSignal,
  redactText?: (text: string) => string,
): AsyncGenerator<SseEvent> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of input) {
    signal?.throwIfAborted();
    buffer += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
    // SSE 事件以空行（\n\n，规范也允许 \r\n\r\n）分隔；先统一行尾再找分隔符
    buffer = buffer.replace(/\r\n/g, "\n");
    let sep: number;
    while ((sep = buffer.indexOf("\n\n")) !== -1) {
      const frame = buffer.slice(0, sep);
      buffer = buffer.slice(sep + 2);
      const parsed = parseFrame(frame, redactText);
      if (parsed) yield parsed;
    }
  }
  const tail = parseFrame(buffer, redactText);
  if (tail) yield tail;
}

function parseFrame(frame: string, redactText?: (text: string) => string): SseEvent | null {
  let event = "message"; // SSE 默认 event 类型是 message；Anthropic 总是显式给 event 行
  const dataLines: string[] = [];
  for (const line of frame.split("\n")) {
    if (line.startsWith(":")) continue; // 注释/心跳
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
  }
  if (dataLines.length === 0) return null;
  const raw = dataLines.join("\n");
  try {
    return { event, data: JSON.parse(raw) as unknown };
  } catch {
    // 非 JSON 的 data（如网关错误页）——截断前先脱敏再抛给上层判断
    const safeRaw = redactText ? redactText(raw) : raw;
    throw new ProviderError(`SSE data is not JSON: ${safeRaw.slice(0, 300)}`);
  }
}

// ===== provider 本体 =====

interface SsePayload {
  type?: string;
  index?: number;
  content_block?: { type?: string; id?: string; name?: string };
  delta?: { type?: string; text?: string; partial_json?: string; stop_reason?: string };
  usage?: { input_tokens?: number; output_tokens?: number };
  error?: { type?: string; message?: string };
  message?: { usage?: { input_tokens?: number; output_tokens?: number } };
}

export class AnthropicCompatProvider implements ModelProvider {
  readonly name = "anthropic-compat";

  constructor(private config: AnthropicProviderConfig) {}

  get model(): string {
    return this.config.model;
  }

  async *stream(request: GenerateRequest): AsyncGenerator<StreamChunk> {
    const body = {
      model: this.config.model,
      // 请求级参数（ADR-0006 对称性）：调用参数只归 GenerateRequest 一个真源，config 只留连接/身份
      max_tokens: request.maxTokens,
      stream: true,
      system: request.system,
      messages: request.messages.map(toWireMessage),
      tools: request.tools.map(toWireTool),
    };

    const response = await this.fetchWithRetry(body, request.signal);
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      const safeText = this.config.redactText ? this.config.redactText(text) : text;
      throw new ProviderError(
        `API ${response.status}: ${safeText.slice(0, 500)}`,
        response.status,
        response.status === 429 || response.status >= 500,
      );
    }
    if (!response.body) throw new ProviderError("API 响应无 body");

    yield* this.chunksFromSse(response.body, request.signal);
  }

  private async fetchWithRetry(body: unknown, signal?: AbortSignal): Promise<Response> {
    const maxRetries = this.config.maxRetries ?? 3;
    let lastError: ProviderError = new ProviderError("未发起请求");
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (attempt > 0) {
        // 指数退避：1s、2s、4s；被 abort 时无需等待
        const delay = 1000 * 2 ** (attempt - 1);
        await sleepAbortable(delay, signal);
      }
      try {
        signal?.throwIfAborted();
        const init: RequestInit = {
          method: "POST",
          headers: {
            "content-type": "application/json",
            // GLM Anthropic 兼容端点两种鉴权头都接受；都带上，兼容 MO_API_KEY 与 ANTHROPIC_AUTH_TOKEN 来源
            "x-api-key": this.config.apiKey,
            "authorization": `Bearer ${this.config.apiKey}`,
            "anthropic-version": "2023-06-01",
          },
          body: JSON.stringify(body),
        };
        if (signal) init.signal = signal;
        const response = await fetch(`${this.config.baseUrl}/v1/messages`, init);
        // 只有明确的可重试状态码才重试；其余（含 4xx）直接返回由调用方处理
        if (response.status === 429 || response.status >= 500) {
          lastError = new ProviderError(`API ${response.status}（将重试）`, response.status, true);
          continue;
        }
        return response;
      } catch (err) {
        if (signal?.aborted || (err instanceof Error && err.name === "AbortError")) throw err;
        lastError = new ProviderError(`网络错误: ${String(err)}`, undefined, true);
      }
    }
    throw new ProviderError(`重试 ${maxRetries} 次后仍失败: ${lastError.message}`, lastError.status, true);
  }

  private async *chunksFromSse(body: ReadableStream<Uint8Array>, signal?: AbortSignal): AsyncGenerator<StreamChunk> {
    let stopReason = "end_turn";
    try {
      for await (const sse of parseSse(body, signal, this.config.redactText)) {
        const payload = sse.data as SsePayload;
        const type = sse.event;
        if (type === "error" || payload.error) {
          const e = payload.error;
          throw new ProviderError(`API 流错误: ${e?.type ?? "unknown"} ${e?.message ?? ""}`.trim());
        }
        if (type === "message_start") {
          const input = payload.message?.usage?.input_tokens ?? 0;
          yield { type: "usage", usage: { inputTokens: input } };
        } else if (type === "content_block_start") {
          const index = payload.index ?? 0;
          const blockType = payload.content_block?.type ?? "text";
          if (blockType === "tool_use") {
            yield { type: "block-start", index, blockType: "tool_use", id: payload.content_block?.id, name: payload.content_block?.name };
          } else if (blockType === "text") {
            yield { type: "block-start", index, blockType: "text" };
          } else {
            // thinking / redacted_thinking 等块：通知组装器开块但内容会被丢弃
            yield { type: "block-start", index, blockType: "thinking" };
          }
        } else if (type === "content_block_delta") {
          const index = payload.index ?? 0;
          const delta = payload.delta ?? {};
          if (delta.type === "text_delta" && delta.text !== undefined) {
            yield { type: "text-delta", index, text: delta.text };
          } else if (delta.type === "input_json_delta" && delta.partial_json !== undefined) {
            yield { type: "tool-call-delta", index, argumentsDelta: delta.partial_json };
          }
          // thinking_delta / signature_delta：忽略
        } else if (type === "content_block_stop") {
          yield { type: "block-end", index: payload.index ?? 0 };
        } else if (type === "message_delta") {
          if (payload.delta?.stop_reason) stopReason = payload.delta.stop_reason;
          // GLM 端点：message_start 的 input_tokens 恒为 0，真实 token 数在 message_delta
          const usage = payload.usage;
          if (usage) {
            yield {
              type: "usage",
              usage: {
                ...(usage.input_tokens !== undefined ? { inputTokens: usage.input_tokens } : {}),
                ...(usage.output_tokens !== undefined ? { outputTokens: usage.output_tokens } : {}),
              },
            };
          }
        } else if (type === "message_stop") {
          yield { type: "finish", reason: normalizeStopReason(stopReason) };
          return;
        }
        // ping / message_stop 之外的杂项：忽略
      }
      // 流自然结束但没收到 message_stop（网关异常）——按已有 stopReason 收尾
      yield { type: "finish", reason: normalizeStopReason(stopReason) };
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      if (signal?.aborted || (err instanceof Error && err.name === "AbortError")) throw err;
      throw new ProviderError(`流中断: ${String(err)}`);
    }
  }
}

function normalizeStopReason(reason: string): StopReason {
  switch (reason) {
    case "tool_use":
    case "max_tokens":
    case "stop_sequence":
      return reason;
    default:
      return "end_turn";
  }
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(), ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason instanceof Error ? signal.reason : new Error("aborted"));
      },
      { once: true },
    );
  });
}
