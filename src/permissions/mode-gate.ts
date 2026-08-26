/**
 * 权限模式门禁（M5）：规则引擎 verdict × 模式处置（kickoff §2 矩阵）。
 *
 * | 模式       | deny verdict | allow verdict | ask verdict |
 * |-----------|--------------|---------------|-------------|
 * | ask（默认）| 拦（不问人）  | 仍逐次问人    | 问人        |
 * | auto      | 拦           | 自动放行      | 问人        |
 * | edit-only | 拦 + bash 全禁| 自动放行      | 问人        |
 *
 * deny 前置拦截在所有模式生效：危险命令不给「问人后放行」的通道（kickoff §2）；
 * edit-only 的 bash 禁止（DoD 2）是模式规则，先于命令规则——文案面向模型引导改道。
 * --yes（AutoGate）与模式互斥，不经过本类。
 */
import type { AskFn, PermissionCallInfo, PermissionDecision, PermissionGate } from "./gate.ts";
import { evaluateCall, type PolicyContext } from "./policy.ts";

export type PermissionMode = "ask" | "auto" | "edit-only";

export class ModeGate implements PermissionGate {
  constructor(
    private readonly mode: PermissionMode,
    private readonly ask: AskFn,
    private readonly ctx: PolicyContext,
  ) {}

  async request(info: PermissionCallInfo, signal?: AbortSignal): Promise<PermissionDecision> {
    if (this.mode === "edit-only" && info.toolName === "bash") {
      return {
        kind: "deny",
        reason: "edit-only 模式禁止 shell 执行；请改用 str_replace_editor 完成文件修改、glob/grep 完成检索",
        source: "mode",
        matched: "mode:edit-only-no-shell",
      };
    }

    const verdict = evaluateCall(info.toolName, info.input, this.ctx);
    if (verdict.kind === "deny") {
      return { kind: "deny", reason: verdict.reason, source: "rule", matched: verdict.ruleId };
    }

    // auto / edit-only：白名单 allow 自动放行；ask 模式保持 M1 的逐次确认语义（allow 也问人）
    if (verdict.kind === "allow" && this.mode !== "ask") {
      return { kind: "allow", auto: true, source: "rule", matched: verdict.ruleId };
    }

    // 问人：ask verdict（所有模式），以及 ask 模式下的 allow verdict
    try {
      const yes = await this.ask(info, signal);
      if (yes) return { kind: "allow", source: "user" };
      return signal?.aborted
        ? { kind: "deny", reason: "the turn was aborted while waiting for approval", source: "user" }
        : { kind: "deny", reason: "the user answered no", source: "user" };
    } catch (err) {
      return { kind: "deny", reason: `approval channel failed: ${String(err)}`, source: "user" };
    }
  }
}
