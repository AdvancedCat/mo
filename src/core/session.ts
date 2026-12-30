/**
 * 会话启动事件的写入（M3 从 cli.ts 移入：主会话与 agent 工具派生的子会话
 * 共享同一实现——session/start 的字段构造只此一处，防两处漂移）。
 *
 * systemPrompt 必须全文入流——M2 replay 的必要条件，这里的字段缺失
 * 曾在自查中真实发生过，靠 tests/cli.test.ts 钉契约防回归。
 */
import type { EventLog } from "./event-log.ts";
import type { SessionPresetSnapshot } from "./types.ts";

export interface SessionStartInfo {
  sessionId: string;
  providerName: string;
  model: string;
  cwd: string;
  mode: "repl" | "print" | "subagent";
  systemPrompt: string;
  /** provider 端点（可选：子会话不单独记录——与主会话共用同一 provider 实例） */
  baseUrl?: string;
  /** 运行形态快照（可选：子会话不记录——子工具集已在 subagent/started 事件中） */
  preset?: SessionPresetSnapshot;
  /** 已知凭证保护策略版本标记（ADR-0010，可选加法字段，不存任何凭证本身） */
  credentialProtection?: { version: number };
}

export function startSession(log: EventLog, info: SessionStartInfo): void {
  log.append("session/start", {
    sessionId: info.sessionId,
    provider: info.providerName,
    model: info.model,
    cwd: info.cwd,
    mode: info.mode,
    systemPrompt: info.systemPrompt,
    ...(info.baseUrl !== undefined ? { baseUrl: info.baseUrl } : {}),
    ...(info.preset !== undefined ? { preset: info.preset } : {}),
    ...(info.credentialProtection !== undefined ? { credentialProtection: info.credentialProtection } : {}),
  });
}
