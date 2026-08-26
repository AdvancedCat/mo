/**
 * 权限门禁（ADR-0007）：所有工具执行前必过的唯一通道，从 M1 第一行代码强制。
 *
 * - 内核只发权限请求事件并等待决策；提问由渲染层承担（通过注入的 ask 回调）。
 * - fail-closed：无审批通道或通道异常时降级 deny，绝不放行。
 * - deny 会作为 is_error 的 tool_result 回喂模型（文案面向模型，可改道），
 *   决策本身入事件日志（审计）——这两件事由 loop 负责，本文件只做「问与答」。
 *
 * M5：交互式处置收敛到 ModeGate（rules + 模式矩阵，见 mode-gate.ts）——
 * M1 的 CliGate 语义被 ModeGate("ask") 完全涵盖，按「同一语义只有一个实现」删除。
 */

/** 决策来源（M5 审计）：入 permission/decision 事件的 source 字段 */
export type DecisionSource = "rule" | "mode" | "user" | "yes";

export interface PermissionCallInfo {
  toolName: string;
  /** 参数预览（截断过的 JSON 字符串），仅供人看 */
  inputPreview: string;
  /** 完整参数对象（M5）：规则引擎判定 bash 命令需要原文，不能依赖截断预览 */
  input: unknown;
}

export type PermissionDecision =
  | { kind: "allow"; auto?: boolean; source?: DecisionSource; matched?: string }
  | { kind: "deny"; reason: string; source?: DecisionSource; matched?: string };

export interface PermissionGate {
  /** signal 用于中止挂起中的交互式提问（Ctrl-C 打断回合时，提问必须可取消） */
  request(info: PermissionCallInfo, signal?: AbortSignal): Promise<PermissionDecision>;
}

/** 实际负责与用户交互的提问函数由渲染层注入：返回 true=allow；signal 中止返回 false */
export type AskFn = (info: PermissionCallInfo, signal?: AbortSignal) => Promise<boolean>;

/** --yes 自动放行（eval 自动化）：走同一通道，决策由 loop 照常入日志审计 */
export class AutoGate implements PermissionGate {
  async request(): Promise<PermissionDecision> {
    return { kind: "allow", auto: true, source: "yes" };
  }
}

/** fail-closed 兜底：无审批通道时全部拒绝 */
export class DenyAllGate implements PermissionGate {
  constructor(private reason = "no approval channel configured") {}
  async request(): Promise<PermissionDecision> {
    return { kind: "deny", reason: this.reason };
  }
}
