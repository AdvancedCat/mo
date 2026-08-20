/**
 * 权限门禁（ADR-0007）：所有工具执行前必过的唯一通道，从 M1 第一行代码强制。
 *
 * - 内核只发权限请求事件并等待决策；提问由渲染层承担（通过注入的 ask 回调）。
 * - fail-closed：无审批通道或通道异常时降级 deny，绝不放行。
 * - deny 会作为 is_error 的 tool_result 回喂模型（文案面向模型，可改道），
 *   决策本身入事件日志（审计）——这两件事由 loop 负责，本文件只做「问与答」。
 */

export interface PermissionCallInfo {
  toolName: string;
  /** 参数预览（截断过的 JSON 字符串），仅供人看 */
  inputPreview: string;
}

export type PermissionDecision = { kind: "allow"; auto?: boolean } | { kind: "deny"; reason: string };

export interface PermissionGate {
  /** signal 用于中止挂起中的交互式提问（Ctrl-C 打断回合时，提问必须可取消） */
  request(info: PermissionCallInfo, signal?: AbortSignal): Promise<PermissionDecision>;
}

/** 实际负责与用户交互的提问函数由渲染层注入：返回 true=allow；signal 中止返回 false */
export type AskFn = (info: PermissionCallInfo, signal?: AbortSignal) => Promise<boolean>;

/** 交互式门禁：把问题委托给渲染层的 ask 回调；异常视为 deny（fail-closed） */
export class CliGate implements PermissionGate {
  constructor(private ask: AskFn) {}

  async request(info: PermissionCallInfo, signal?: AbortSignal): Promise<PermissionDecision> {
    try {
      const yes = await this.ask(info, signal);
      if (yes) return { kind: "allow" };
      return signal?.aborted
        ? { kind: "deny", reason: "the turn was aborted while waiting for approval" }
        : { kind: "deny", reason: "the user answered no" };
    } catch (err) {
      return { kind: "deny", reason: `approval channel failed: ${String(err)}` };
    }
  }
}

/** --yes 自动放行（eval 自动化）：走同一通道，决策由 loop 照常入日志审计 */
export class AutoGate implements PermissionGate {
  async request(): Promise<PermissionDecision> {
    return { kind: "allow", auto: true };
  }
}

/** fail-closed 兜底：无审批通道时全部拒绝 */
export class DenyAllGate implements PermissionGate {
  constructor(private reason = "no approval channel configured") {}
  async request(): Promise<PermissionDecision> {
    return { kind: "deny", reason: this.reason };
  }
}
