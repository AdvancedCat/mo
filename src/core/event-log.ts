/**
 * 事件日志：append-only JSONL，唯一事实来源（ADR-0003）。
 *
 * - append()：写盘 + 广播（渲染层订阅的就是这条广播流，即 ADR-0002 的 KernelEvent 流）。
 * - broadcast()：瞬态事件（流式 chunk），只广播不落盘，但同样消耗 seq——
 *   这样 assistant/message 的 sourceEventSeqs 能引用 chunk 的因果链，M2 若决定落 chunk 无需改信封。
 *   代价是文件内 seq 有空洞，重放只保证单调不保证连续。
 * - 内存中不持有任何不可从事件流重建的状态（ADR-0003 决策 4）：
 *   deriveMessages() 只吃 persisted() 的快照。
 */
import { appendFileSync, readFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { EventEnvelope } from "./types.ts";

type Listener = (event: EventEnvelope) => void;

export class EventLog {
  private filePath: string | null;
  private store: EventEnvelope[] = [];
  private listeners = new Set<Listener>();
  private nextSeq = 1;

  /** filePath 传 null 表示纯内存模式（测试用） */
  constructor(filePath: string | null) {
    this.filePath = filePath;
    if (filePath) {
      mkdirSync(dirname(filePath), { recursive: true });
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
    return { type, seq: this.nextSeq++, time: new Date().toISOString(), data };
  }

  private notify(event: EventEnvelope): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (err) {
        // 渲染层异常不能波及内核；M1 直接吞掉（渲染层自身负责输出诊断）
        console.error(`[mo] 事件订阅者异常: ${String(err)}`);
      }
    }
  }
}

/** 从 JSONL 文件重放全部事件（M2 resume 的地基，测试也用它验证落盘往返） */
export function readEventFile(filePath: string): EventEnvelope[] {
  if (!existsSync(filePath)) return [];
  return readFileSync(filePath, "utf8")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as EventEnvelope);
}
