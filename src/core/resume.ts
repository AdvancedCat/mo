/**
 * 会话恢复与分叉（M2）——resume / fork 共享同一条恢复路径（ADR-0003 决策 3）。
 *
 * 恢复语义三层落点（docs/decisions/2026-08-20-m2-kickoff-decisions.md §4）：
 * 1. 可恢复层：EventLog({load:true}) 已重建 store/nextSeq，本模块只做「续跑前的对账」；
 * 2. 未知结果层：尾部 tool_use 若有 tool/started 无 tool/result（kill 发生在副作用窗口内），
 *    在事实层（事件日志）合成 origin:"unknown" 的 result 回喂——模型自行验证副作用，
 *    不自动重试（重放不可幂等命令比让模型验证更危险）。无 started 的未配对调用
 *    确定未执行，合成 origin:"cancelled"（fork 切点在其之前）；
 * 3. 工具内部状态层：新进程天然重置（bash 冷 shell、viewedFiles 空），state/reset 如实记录，
 *    context/inject 注入对模型可见的恢复说明。
 *
 * systemPrompt 沿用原 session/start 里落盘的版本——日志=事实：重新生成会让日期等
 * 会话期信息与流中记录不一致，破坏 replay 确定性。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { readEventFileTolerant, type EventLog } from "./event-log.ts";
import type { AssistantMessageData, EventEnvelope, SessionStartData } from "./types.ts";
import type { CredentialRedactor } from "../security/credentials.ts";

/** 未知结果的回喂文案：教模型验证副作用，而不是盲目重试（ADR-0010：400 字符截断前先脱敏） */
const unknownResultText = (
  toolName: string,
  input: Record<string, unknown>,
  redactor?: CredentialRedactor,
): string => {
  const safeInput = redactor ? redactor.redactValue(input) : input;
  return (
    `Tool "${toolName}" was started, but the session was interrupted before its result was recorded — the side effect MAY OR MAY NOT have happened. ` +
    `Verify the outcome yourself (re-view the file, re-run an idempotent check like ls/cat/git status/diff) instead of blindly re-running it. ` +
    `Original input: ${JSON.stringify(safeInput).slice(0, 400)}`
  );
};

const notStartedResultText = (toolName: string): string =>
  `Tool "${toolName}" was not executed: the session was forked or interrupted before this call started. Re-issue it if still needed.`;

const resumeNotice = (unknown: string[], notStarted: string[], reason: "resume" | "fork"): string => {
  const lines = [
    `[session ${reason === "resume" ? "resumed from the event log" : "forked from an earlier point of the event log"} — context above is intact]`,
    "- The persistent shell was reset: the current directory and exported env from earlier bash calls are lost. Re-run cd / export if needed.",
    "- The editor's viewed-file memory was cleared: view a file with str_replace_editor before editing it.",
  ];
  if (unknown.length > 0 || notStarted.length > 0) {
    lines.push(
      "- Some tool calls near the interruption point have synthetic results in this session:",
      ...(unknown.length > 0
        ? [`  - outcome UNKNOWN (side effect may or may not have happened — verify before retrying): ${unknown.join(", ")}`]
        : []),
      ...(notStarted.length > 0 ? [`  - NOT executed (safe to re-issue): ${notStarted.join(", ")}`] : []),
    );
  }
  return lines.join("\n");
};

export interface ResumeOutcome {
  originalSessionId: string;
  /** 原会话的工作目录（来自 session/start.cwd）——恢复进程应 chdir 到这里再装配工具，
   *  否则系统提示词声明的是原仓库、工具却操作当前目录（评审 F2） */
  originalCwd: string;
  /** 沿用原 session/start 的系统提示词（日志=事实） */
  systemPrompt: string;
  /** 恢复时从文件加载的事件条数（加载时刻的快照，不含恢复过程新追加的事件——评审 F7） */
  eventsLoaded: number;
  unknownResults: string[];
  notStartedResults: string[];
}

export interface ResumeOptions {
  reason: "resume" | "fork";
  /** fork 切点（session/fork 事件的 atSeq）；缺省 = 加载流的最后一个事件 seq */
  forkAtSeq?: number;
  /** 可选已知凭证脱敏器（ADR-0010）：用于合成 unknownResultText 400 字符截断前脱敏 */
  redactor?: CredentialRedactor;
}

/** 只读地取出 trace 的 session/start 数据（不加载 EventLog、不写任何事件）——
 *  CLI 在 resume/fork 前先用它校验原 cwd 是否存在：校验必须发生在任何 trace 写入
 *  或目标文件创建之前，否则失败退出会留下「成功恢复」的假象事件（第三轮评审 F3）。
 *  只解析首行（字节级找首个换行）——kill -9 留下的撕裂尾行天然不影响首事件，
 *  严禁在这里抛「尾行不完整」：那会在 EventLog 的容错加载运行之前阻断恢复
 *  （第四轮评审 F1）。物理修复仍由 EventLog({load:true}) 在 cwd 校验通过后执行 */
export function readSessionStart(filePath: string): SessionStartData {
  if (!existsSync(filePath)) {
    throw new Error(`${filePath} 不存在，无法恢复/分叉`);
  }
  const buf = readFileSync(filePath);
  const nl = buf.indexOf(0x0a);
  const firstLine = (nl === -1 ? buf : buf.subarray(0, nl)).toString("utf8").trim();
  if (firstLine.length === 0) {
    throw new Error(`${filePath} 是空事件文件`);
  }
  let event: EventEnvelope;
  try {
    event = JSON.parse(firstLine) as EventEnvelope;
  } catch (err) {
    throw new Error(`${filePath} 首事件无法解析（${String(err instanceof Error ? err.message : err)}），不是合法的 mo trace`);
  }
  if (event.type !== "session/start") {
    throw new Error(`${filePath} 首事件不是 session/start（实际 ${event.type}），不是合法的 mo trace`);
  }
  return event.data as SessionStartData;
}

/** 在已加载的 EventLog 上执行续跑对账：合成尾部缺失 result、记录状态重置、注入恢复说明。
 *  调用前提：log 由 {load:true} 构造（store 已含旧流）。 */
export function resumeSession(log: EventLog, options: ResumeOptions): ResumeOutcome {
  const events = log.persisted();
  // 加载时刻的快照：persisted() 返回内部数组引用，后续 append 会同步改变它——
  // 审计字段（eventsLoaded / atSeq）必须取加载时的值，否则读到的是追加后的（评审 F7）
  const loadedCount = events.length;
  const sourceTailSeq = events.at(-1)?.seq ?? 0;
  const start = events.find((e) => e.type === "session/start");
  if (!start) {
    // EventLog load 已校验首事件，此为类型收窄守卫
    throw new Error("resumeSession: 流中缺少 session/start");
  }
  const startData = start.data as SessionStartData;

  // ① 尾部未配对 tool_use 对账（串行执行下单切点只可能造成尾部未配对，见 M1 derive 注释）
  const { unknown, notStarted } = synthesizeTailResults(log, events, options.redactor);

  // ② 工具内部状态重置如实记录（新进程天然重置，事件只是把这件事写进事实）
  log.append("state/reset", { scope: "bash-shell", reason: options.reason });
  log.append("state/reset", { scope: "editor-viewedFiles", reason: options.reason });

  // ③ 对模型可见的恢复说明（derive 投影为 user 消息）
  log.append("context/inject", { reason: options.reason, text: resumeNotice(unknown, notStarted, options.reason) });

  // ④ 恢复标记（审计：何时恢复过、加载了多少、合成了什么）
  if (options.reason === "resume") {
    log.append("session/resume", {
      originalSessionId: startData.sessionId,
      eventsLoaded: loadedCount,
      unknownResults: unknown.length,
    });
  } else {
    log.append("session/fork", {
      forkedFromSessionId: startData.sessionId,
      atSeq: options.forkAtSeq ?? sourceTailSeq,
    });
  }

  return {
    originalSessionId: startData.sessionId,
    originalCwd: startData.cwd,
    systemPrompt: startData.systemPrompt,
    eventsLoaded: loadedCount,
    unknownResults: unknown,
    notStartedResults: notStarted,
  };
}

/** 合成尾部缺失的 tool_result。区分两种窗口：
 *  有 started 无 result（副作用是否发生不可判定）→ unknown；
 *  无 started 无 result（确定没执行）→ cancelled（fork 切点/中断发生在执行前）。 */
function synthesizeTailResults(
  log: EventLog,
  events: readonly EventEnvelope[],
  redactor?: CredentialRedactor,
): { unknown: string[]; notStarted: string[] } {
  const lastAssistant = [...events].reverse().find((e) => e.type === "assistant/message");
  if (!lastAssistant) return { unknown: [], notStarted: [] };
  const data = lastAssistant.data as AssistantMessageData;
  if (typeof data.message.content === "string") return { unknown: [], notStarted: [] };
  const toolUses = data.message.content.filter((b) => b.type === "tool_use");
  if (toolUses.length === 0) return { unknown: [], notStarted: [] };

  // 最后一条 assistant 之后的 started/result 记录（含 input，供 unknown 文案引用）
  const after = events.filter((e) => e.seq > lastAssistant.seq);
  const hasResult = new Set(after.filter((e) => e.type === "tool/result").map((e) => (e.data as { callId: string }).callId));
  const startedInput = new Map<string, Record<string, unknown>>();
  for (const e of after) {
    if (e.type === "tool/started") {
      const d = e.data as { callId: string; input: Record<string, unknown> };
      startedInput.set(d.callId, d.input);
    }
  }

  const unknown: string[] = [];
  const notStarted: string[] = [];
  for (const use of toolUses) {
    if (hasResult.has(use.id)) continue;
    const input = startedInput.get(use.id);
    if (input !== undefined) {
      log.append("tool/result", {
        callId: use.id,
        toolName: use.name,
        content: unknownResultText(use.name, input, redactor),
        isError: true,
        durationMs: 0,
        origin: "unknown",
      });
      unknown.push(use.id);
    } else {
      log.append("tool/result", {
        callId: use.id,
        toolName: use.name,
        content: notStartedResultText(use.name),
        isError: true,
        durationMs: 0,
        origin: "cancelled",
      });
      notStarted.push(use.id);
    }
  }
  return { unknown, notStarted };
}

/**
 * fork 第一步：把源文件中 seq <= atSeq 的前缀物理拷贝到新文件（pi 式 fork，ADR-0003 落地修正 2）。
 * 返回拷贝的事件条数。之后对目标文件走 {load:true} + resumeSession(reason:"fork") 即完成分叉。
 * 拒绝目标与源相同（writeFileSync 会截断源文件，永久删除 seq > atSeq 的历史——违反
 * append-only）；拒绝已存在的目标（防误覆盖既有 trace）。两者均来自评审 F6。
 */
export function forkToFile(sourceFile: string, targetFile: string, atSeq?: number): number {
  if (resolve(sourceFile) === resolve(targetFile)) {
    throw new Error("fork 目标与源是同一个文件——这会截断源 trace（append-only 铁律），拒绝执行");
  }
  if (existsSync(targetFile)) {
    throw new Error(`fork 目标已存在：${targetFile}（不覆盖既有 trace；用 --trace 指定一个新路径）`);
  }
  // 容错读取（只读，不修改源文件）：撕裂尾行被丢弃、不进拷贝前缀——
  // 与 --resume 的 EventLog 容错加载对齐，同一条 kill -9 trace 可恢复也可分叉（第五轮评审 F2）
  const { events } = readEventFileTolerant(sourceFile);
  if (events.length === 0) {
    throw new Error(`${sourceFile} 是空事件文件，无法分叉`);
  }
  if (events[0]!.type !== "session/start") {
    throw new Error(`${sourceFile} 首事件不是 session/start，不是合法的 mo trace`);
  }
  const sourceTailSeq = events.at(-1)!.seq;
  if (atSeq !== undefined && atSeq > sourceTailSeq) {
    // 与「小于首事件拒绝」对称：超尾切点记录进 session/fork 会成为虚假审计（第三轮评审 F4）
    throw new Error(`--at ${atSeq} 超过源尾 seq（${sourceTailSeq}），拒绝执行`);
  }
  const prefix = atSeq === undefined ? events : events.filter((e) => e.seq <= atSeq);
  if (prefix.length === 0) {
    throw new Error(`--at ${atSeq} 小于首事件 seq（${events[0]!.seq}），分叉前缀为空`);
  }
  mkdirSync(dirname(targetFile), { recursive: true });
  writeFileSync(targetFile, prefix.map((e) => JSON.stringify(e) + "\n").join(""), "utf8");
  return prefix.length;
}
