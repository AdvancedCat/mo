/**
 * ModelProvider 接口（ADR-0006：可枚举、可描述、可调用的对称抽象）。
 *
 * M1 只定形态：单一写死实现、无注册机制、无动态加载（注册机制是 M3/M4 的事，
 * 由真实痛点驱动）。内核只依赖本接口，不 import 任何 provider 实现。
 */
import type { Message, StreamChunk } from "../core/types.ts";

/** 工具对模型的描述形状——业界公共形状 name + description + JSON Schema parameters */
export interface ToolSchema {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface GenerateRequest {
  system: string;
  messages: Message[];
  tools: ToolSchema[];
  maxTokens: number;
  signal?: AbortSignal;
}

export interface ModelProvider {
  /** provider 名（可枚举的元数据） */
  readonly name: string;
  /** 具体模型 id */
  readonly model: string;
  /** 可调用：发起一次流式生成，产出中性 StreamChunk */
  stream(request: GenerateRequest): AsyncGenerator<StreamChunk>;
}

/** provider 层唯一错误类型：loop 据此写 agent/error 事件并终止 turn */
export class ProviderError extends Error {
  constructor(
    message: string,
    /** HTTP 状态码（网络层错误无） */
    readonly status?: number,
    /** 是否值得重试（429/5xx/网络抖动）——provider 内部已重试耗尽后仍带此标记 */
    readonly retriable = false,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}
