import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventLog, EventLogLoadError, readEventFile } from "../src/core/event-log.ts";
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

  it("信封带 schema 版本 v=1（M2）", () => {
    const log = new EventLog(null);
    const a = log.append("turn/start", {});
    expect(a.v).toBe(1);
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

  it("父目录不存在时构造器自动创建（cli 层已不做无条件 mkdir traces/——第六轮评审 F3）", () => {
    const dir = mkdtempSync(join(tmpdir(), "mo-log-"));
    try {
      const file = join(dir, "nested/deep/s.jsonl");
      const log = new EventLog(file);
      log.append("turn/start", {});
      expect(existsSync(file)).toBe(true);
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

  describe("加载恢复（M2：resume/fork 的地基）", () => {
    it("load 重建 store 与 nextSeq，新事件续写在同一条流上", () => {
      const dir = mkdtempSync(join(tmpdir(), "mo-load-"));
      try {
        const file = join(dir, "s.jsonl");
        const first = new EventLog(file);
        first.append("session/start", { sessionId: "s1", systemPrompt: "p" });
        first.append("user/message", { message: { role: "user", content: "hi" } });
        first.append("turn/end", { reason: "completed" });

        const resumed = new EventLog(file, { load: true });
        // store 已重建：persisted 能看到旧事件
        expect(resumed.persisted().map((e) => e.type)).toEqual(["session/start", "user/message", "turn/end"]);
        // nextSeq 续在最大 seq 之后（这里恰好连续）
        const next = resumed.append("user/message", { message: { role: "user", content: "again" } });
        expect(next.seq).toBe(4);
        // 文件物理上是同一条流
        expect(readEventFile(file).map((e) => e.seq)).toEqual([1, 2, 3, 4]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("seq 有空洞（chunk 消耗过 seq）也能恢复：nextSeq 接在 max 之后", () => {
      const dir = mkdtempSync(join(tmpdir(), "mo-gap-"));
      try {
        const file = join(dir, "s.jsonl");
        // 手工构造带空洞的合法流（模拟 chunk 消耗 seq 不落盘）
        const lines = [
          { type: "session/start", seq: 1, time: "t", data: { sessionId: "s" } },
          { type: "user/message", seq: 3, time: "t", data: {} },
          { type: "turn/end", seq: 7, time: "t", data: { reason: "completed" } },
        ];
        writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");

        const resumed = new EventLog(file, { load: true });
        expect(resumed.append("turn/start", {}).seq).toBe(8);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("kill -9 尾部撕裂：残缺半行被丢弃并物理截断，其余事件完整恢复", () => {
      const dir = mkdtempSync(join(tmpdir(), "mo-torn-"));
      try {
        const file = join(dir, "s.jsonl");
        const first = new EventLog(file);
        first.append("session/start", { sessionId: "s1" });
        first.append("user/message", { message: { role: "user", content: "hi" } });
        // 模拟写一半被杀：追加一条没有换行结尾的残缺行
        const raw = readFileSync(file, "utf8");
        writeFileSync(file, raw + '{"type":"turn/start","seq":3,"time":"t","da');

        const resumed = new EventLog(file, { load: true });
        expect(resumed.persisted().map((e) => e.type)).toEqual(["session/start", "user/message"]);
        // 文件已被物理截断到完整行末尾，后续 append 不会拼在半行上
        const next = resumed.append("turn/end", { reason: "completed" });
        expect(next.seq).toBe(3);
        const reloaded = readEventFile(file);
        expect(reloaded.map((e) => e.type)).toEqual(["session/start", "user/message", "turn/end"]);
        expect(reloaded.every((e) => e.type !== undefined)).toBe(true);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("撕裂发生在多字节 UTF-8 字符中间：字节级定位，不破坏上一条完整事件（评审 F1）", () => {
      const dir = mkdtempSync(join(tmpdir(), "mo-torn2-"));
      try {
        const file = join(dir, "s.jsonl");
        const log = new EventLog(file);
        log.append("session/start", { sessionId: "s", systemPrompt: "中文系统提示词".repeat(3) });
        log.append("user/message", { message: { role: "user", content: "中文消息内容" } });

        // kill -9 写到一半且撕在多字节字符中间（'中' = E4 B8 AD，只落盘了 E4）。
        // 解码视角：残缺字节变 �（3 字节），旧实现按解码字符串算字节数会虚增、
        // truncateSync 多截掉上一条完整事件的尾部——恢复后两条 JSON 拼成一行
        const raw = readFileSync(file);
        writeFileSync(file, Buffer.concat([raw, Buffer.from([0x22, 0x2c, 0x20, 0x22, 0xe4])]));

        const resumed = new EventLog(file, { load: true });
        resumed.append("turn/end", { reason: "completed" });
        const reloaded = readEventFile(file); // 不抛异常 = 文件完好
        expect(reloaded.map((e) => e.type)).toEqual(["session/start", "user/message", "turn/end"]);
        expect((reloaded[0]!.data as { systemPrompt: string }).systemPrompt).toBe("中文系统提示词".repeat(3));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("首事件不是 session/start 拒绝加载", () => {
      const dir = mkdtempSync(join(tmpdir(), "mo-bad-"));
      try {
        const file = join(dir, "s.jsonl");
        writeFileSync(file, JSON.stringify({ type: "user/message", seq: 1, time: "t", data: {} }) + "\n");
        expect(() => new EventLog(file, { load: true })).toThrow(EventLogLoadError);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("seq 非单调（中间行乱序）拒绝加载", () => {
      const dir = mkdtempSync(join(tmpdir(), "mo-seq-"));
      try {
        const file = join(dir, "s.jsonl");
        const lines = [
          { type: "session/start", seq: 1, time: "t", data: {} },
          { type: "turn/start", seq: 5, time: "t", data: {} },
          { type: "turn/end", seq: 4, time: "t", data: {} }, // 回退
        ];
        writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
        expect(() => new EventLog(file, { load: true })).toThrow(/seq 非单调/);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("空文件拒绝加载", () => {
      const dir = mkdtempSync(join(tmpdir(), "mo-empty-"));
      try {
        const file = join(dir, "s.jsonl");
        writeFileSync(file, "");
        expect(() => new EventLog(file, { load: true })).toThrow(/空事件文件/);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});
