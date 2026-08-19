import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventLog, readEventFile } from "../src/core/event-log.ts";
import type { EventEnvelope } from "../src/core/types.ts";

describe("EventLog", () => {
  it("seq 从 1 开始单调递增", () => {
    const log = new EventLog(null);
    const a = log.append("user/message", { message: { role: "user", content: "hi" } });
    const b = log.append("turn/start", {});
    expect(a.seq).toBe(1);
    expect(b.seq).toBe(a.seq + 1);
    expect(a.time).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("append 持久化到 JSONL，broadcast 只广播不持久化", () => {
    const dir = mkdtempSync(join(tmpdir(), "mo-log-"));
    try {
      const file = join(dir, "s.jsonl");
      const log = new EventLog(file);
      const seen: string[] = [];
      log.subscribe((e) => seen.push(e.type));

      log.append("user/message", { x: 1 });
      log.broadcast("assistant/chunk", { type: "text-delta" });
      log.append("turn/start", {});

      // 广播两者都收到
      expect(seen).toEqual(["user/message", "assistant/chunk", "turn/start"]);
      // 落盘只有 append 的
      const persisted = readEventFile(file);
      expect(persisted.map((e: EventEnvelope) => e.type)).toEqual(["user/message", "turn/start"]);
      // broadcast 消耗 seq：文件内 seq 有空洞（1、3），但单调
      expect(persisted.map((e: EventEnvelope) => e.seq)).toEqual([1, 3]);
      // persisted() 快照一致
      expect(log.persisted().map((e) => e.type)).toEqual(["user/message", "turn/start"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("订阅者抛异常不影响后续事件与其他订阅者", () => {
    const log = new EventLog(null);
    const ok: string[] = [];
    log.subscribe(() => {
      throw new Error("renderer boom");
    });
    log.subscribe((e) => ok.push(e.type));
    expect(() => log.append("turn/start", {})).not.toThrow();
    expect(ok).toEqual(["turn/start"]);
  });
});
