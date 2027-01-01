/**
 * Tool 接口（ADR-0006：与 ModelProvider 对称——可枚举、可描述、可调用）。
 *
 * description 是行为规范的第一载体（M0 调研共识）：职责边界、与兄弟工具的分界、
 * 失败恢复策略、数值限制都写在这里；运行时错误消息与 description 同语义，
 * 模型读得懂才能自纠错——错误消息就是给模型的接口文档。
 *
 * invoke 对「模型用错了」返回 isError 输出（回喂模型自纠错），不抛异常；
 * 抛异常只用于真正的程序缺陷，由 loop 兜底成 isError。
 */

export interface ToolInvokeContext {
  signal?: AbortSignal;
  /** 当前工具调用的唯一 ID（对应 assistant tool_use.id；ADR-0011 透传供跨事件关联） */
  callId?: string;
}

export interface ToolOutput {
  /** 回喂模型的文本（截断由工具自己做，并告知模型如何获取全量） */
  content: string;
  isError?: boolean;
}

export interface Tool {
  /** 工具名（模型可见，如 bash / str_replace_editor） */
  readonly name: string;
  /** 行为规范（模型可见） */
  readonly description: string;
  /** 参数 JSON Schema（模型可见） */
  readonly parameters: Record<string, unknown>;
  invoke(input: Record<string, unknown>, ctx?: ToolInvokeContext): Promise<ToolOutput>;
}
