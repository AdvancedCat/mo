/**
 * 事件日志：append-only JSONL，唯一事实来源（ADR-0003）。
 *
 * - append()：写盘 + 广播（渲染层订阅的就是这条广播流，即 ADR-0002 的 KernelEvent 流）。
 * - broadcast()：瞬态事件（流式 chunk），只广播不落盘，但同样消耗 seq——
 *   这样 assistant/message 的 sourceEventSeqs 能引用 chunk 的因果链（M2 决策：chunk 不落盘，
 *   该字段的语义是「本进程内的因果链」，跨进程为悬空引用，仅供审计）。
 *   代价是文件内 seq 有空洞，重放只保证单调不保证连续。
 * - 加载恢复（M2）：构造传 { load: true } 时从文件重建 store 与 nextSeq，
 *   新事件续写在同一条流上。kill -9 可能留下半行（尾部撕裂）：容忍并截掉，
 *   只允许最后一行残缺——中间行损坏视为文件损坏，抛错。
 * - 内存中不持有任何不可从事件流重建的状态（ADR-0003 决策 4）：
 *   deriveMessages() 只吃 persisted() 的快照。
 */
import { appendFileSync, readFileSync, existsSync, mkdirSync, statSync, truncateSync } from "node:fs";
import { dirname } from "node:path";
import { EVENT_SCHEMA_VERSION, type EventEnvelope } from "./types.ts";

type Listener = (event: EventEnvelope) => void;

export interface EventRedactor {
  redactText(text: string): string;
  redactEventData(type: string, data: unknown): unknown;
}

export interface EventLogLoadOptions {
  /** true：从 filePath 重建 store 与 nextSeq（resume/fork 启动路径） */
  load?: boolean;
  /** 可选已知凭证脱敏器（ADR-0010）：入流落盘与瞬态广播统一对副本脱敏 */
  redactor?: EventRedactor;
}

export class EventLogLoadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EventLogLoadError";
  }
}

export class EventLog {
  private filePath: string | null;
  private store: EventEnvelope[] = [];
  private listeners = new Set<Listener>();
  private nextSeq = 1;
  private readonly redactor: EventRedactor | undefined;

  /** filePath 传 null 表示纯内存模式（测试用） */
  constructor(filePath: string | null, options: EventLogLoadOptions = {}) {
    this.filePath = filePath;
    this.redactor = options.redactor;
    if (filePath) {
      mkdirSync(dirname(filePath), { recursive: true });
      if (options.load) {
        const { events, truncatedBytes } = readEventFileTolerant(filePath);
        validateLoaded(events, filePath);
        this.store = events;
        this.nextSeq = (events.at(-1)?.seq ?? 0) + 1;
        // 尾部撕裂：物理截掉残缺行，否则后续 append 会拼在半行后面把文件写坏
        if (truncatedBytes !== null) {
          truncateSync(filePath, statSync(filePath).size - truncatedBytes);
        }
      }
    }
  }

  append(type: string, data: unknown): EventEnvelope {
    const event = this.makeEvent(type, data);
    this.store.push(event);
    if (this.filePath) {
      appendFileSync(this.filePath, JSON.stringify(event) + "\n", "utf8");
    }
    this.notify(event);
    return event;
  }

  /** 瞬态事件：不落盘，只广播。返回信封（含 seq）供派生关系引用 */
  broadcast(type: string, data: unknown): EventEnvelope {
    const event = this.makeEvent(type, data);
    this.notify(event);
    return event;
  }

  persisted(): readonly EventEnvelope[] {
    return this.store;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private makeEvent(type: string, data: unknown): EventEnvelope {
    const safeData = this.redactor ? this.redactor.redactEventData(type, data) : data;
    return { type, seq: this.nextSeq++, time: new Date().toISOString(), v: EVENT_SCHEMA_VERSION, data: safeData };
  }

  private notify(event: EventEnvelope): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (err) {
        // 渲染层异常不能波及内核；M1 直接吞掉（渲染层自身负责输出诊断）
        const msg = this.redactor ? this.redactor.redactText(String(err)) : String(err);
        console.error(`[mo] 事件订阅者异常: ${msg}`);
      }
    }
  }
}

/** 从 JSONL 文件重放全部事件（resume/fork 的地基，测试也用它验证落盘往返） */
export function readEventFile(filePath: string): EventEnvelope[] {
  if (!existsSync(filePath)) return [];
  return splitLines(readFileSync(filePath, "utf8")).map((line) => JSON.parse(line) as EventEnvelope);
}

/**
 * 宽容读取（字节级，只读不修改）：mo 写的每行都以 \n 结尾，故「文件不以 \n 结尾」
 * 即意味着最后一行是 kill -9 留下的残缺写——无论其内容是否恰好可解析，一律丢弃
 * （语义简单且安全：宁少一条事件，不让 store 与物理文件不一致）。
 * 必须按字节定位边界：多字节 UTF-8 字符撕裂后解码会变 �（3 字节），按解码后字符串
 * 算字节数会虚增，truncateSync 会多截掉上一条完整事件的尾部字节（评审 F1，实测会让
 * 两条 JSON 拼成一行、整条 trace 不可读）。中间行损坏则报文件损坏。
 * 返回残缺尾部的字节数（null = 无撕裂）——EventLog 构造器据此物理截断文件；
 * 只读消费方（forkToFile 等）忽略该值即可。
 */
export function readEventFileTolerant(filePath: string): { events: EventEnvelope[]; truncatedBytes: number | null } {
  if (!existsSync(filePath)) return { events: [], truncatedBytes: null };
  const buf = readFileSync(filePath);
  if (buf.length === 0) return { events: [], truncatedBytes: null };
  const lastNewline = buf.lastIndexOf(0x0a);
  let truncatedBytes: number | null = null;
  let completePart: Buffer;
  if (lastNewline === buf.length - 1) {
    completePart = buf;
  } else {
    // 含 lastNewline === -1（整个文件是一行残缺）的情况：完整部分为空，由上层校验报错
    truncatedBytes = buf.length - (lastNewline + 1);
    completePart = buf.subarray(0, lastNewline + 1);
  }
  try {
    const lines = completePart.toString("utf8").split("\n").filter((line) => line.length > 0);
    return { events: lines.map((line) => JSON.parse(line) as EventEnvelope), truncatedBytes };
  } catch (err) {
    throw new EventLogLoadError(`${filePath} 中间行损坏（非尾部撕裂）：${String(err)}`);
  }
}

function splitLines(raw: string): string[] {
  return raw.split("\n").filter((line) => line.length > 0);
}

/** 加载校验：首事件必须是 session/start；seq 严格单调（空洞合法——chunk 不落盘） */
function validateLoaded(events: EventEnvelope[], filePath: string): void {
  if (events.length === 0) {
    throw new EventLogLoadError(`${filePath} 是空事件文件，无可恢复的会话`);
  }
  if (events[0]!.type !== "session/start") {
    throw new EventLogLoadError(`${filePath} 首事件不是 session/start（实际 ${events[0]!.type}），不是合法的 mo trace`);
  }
  for (let i = 1; i < events.length; i++) {
    if (events[i]!.seq <= events[i - 1]!.seq) {
      throw new EventLogLoadError(`${filePath} seq 非单调：第 ${i} 条 seq=${events[i]!.seq}，前一条 seq=${events[i - 1]!.seq}`);
    }
  }
}
