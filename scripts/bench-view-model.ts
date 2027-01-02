/**
 * B1 ViewModelStore & Renderer 分层性能基准脚本（Issue #7）。
 * 用法：pnpm run bench:vm [-- --quick] [-- --json | --markdown] [-- --rounds 5]
 */
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { cpus } from "node:os";
import { performance } from "node:perf_hooks";
import type { Interface } from "node:readline/promises";
import { Editor, TuiMainScreen, type Terminal } from "@earendil-works/pi-tui";
import type { EventEnvelope } from "../src/core/types.ts";
import { CliRenderer } from "../src/render/cli.ts";
import { HistoryStreamComponent, TuiRenderer } from "../src/render/tui.ts";
import type { Renderer } from "../src/render/types.ts";
import { ViewModelStore } from "../src/render/view-model-store.ts";
import { summarizeResumeDeliveryIssues } from "../src/render/view-model.ts";

interface SeriesMetric {
  size: number;
  totalMedianMs: number;
  chunkP50Ms: number;
  chunkP95Ms: number;
  chunkP99Ms: number;
  commitMedianMs: number;
  toolResultMedianMs: number;
  heapDeltaKB: number | null;
  retainedChunkEntries: number;
}

const args = process.argv.slice(2);
const quick = args.includes("--quick");
const asJson = args.includes("--json");
const asMarkdown = args.includes("--markdown");
const roundsIdx = args.indexOf("--rounds");
const rounds = roundsIdx >= 0 ? Math.max(1, Number(args[roundsIdx + 1]) || 5) : quick ? 1 : 5;
const sizes = quick ? [100, 200, 400] : [1000, 2000, 4000];
const historyCount = quick ? 100 : 1000;
const CHUNK_TEXT = "你好";

const noopRenderer: Renderer = { prime() {}, render() {}, ask: async () => false };
const fakeRl = (): Interface => new EventEmitter() as unknown as Interface;

function silentTerminal(): Terminal {
  return {
    columns: 100, rows: 30, kittyProtocolActive: false,
    start() {}, stop() {}, async drainInput() {}, write() {},
    moveBy() {}, hideCursor() {}, showCursor() {}, clearLine() {},
    clearFromCursor() {}, clearScreen() {}, setTitle() {}, setProgress() {},
  };
}

function makeTuiNoDrawRenderer(): TuiRenderer {
  const tui = new TuiMainScreen(silentTerminal());
  // 分离 TuiRenderer.render 的扫描开销与 pi-tui 定时器合帧/终端绘制
  tui.requestRender = () => {};
  const editor = new Editor(tui, {
    borderColor: (t) => t,
    selectList: { selectedPrefix: (t) => t, selectedText: (t) => t, description: (t) => t, scrollInfo: (t) => t, noMatch: (t) => t },
  });
  return new TuiRenderer({ tui, editor });
}

function makePersistedHistory(count: number): EventEnvelope[] {
  const out: EventEnvelope[] = [
    { type: "session/start", seq: 1, time: "", data: { sessionId: "bench", provider: "p", model: "m", cwd: "/tmp", mode: "repl", systemPrompt: "s" } },
  ];
  let seq = 2;
  for (let i = 0; i < count; i++) {
    out.push({ type: "user/message", seq: seq++, time: "", data: { message: { role: "user", content: `历史消息 ${i}` } } });
    if (i % 50 === 0) {
      const callId = `hist-call-${i}`;
      out.push({ type: "tool/started", seq: seq++, time: "", data: { callId, toolName: "read", input: { path: "a.ts" } } });
      out.push({ type: "tool/result", seq: seq++, time: "", data: { callId, toolName: "read", content: "ok", isError: false, durationMs: 2, origin: "executed" } });
    }
  }
  return out;
}

function makeStreamTurn(startSeq: number, chunkCount: number, tag: string): {
  chunks: EventEnvelope[];
  commit: EventEnvelope;
  toolStarted: EventEnvelope;
  toolResult: EventEnvelope;
  turnEnd: EventEnvelope;
} {
  const chunks: EventEnvelope[] = [];
  const seqs: number[] = [];
  let seq = startSeq;
  for (let i = 0; i < chunkCount; i++) {
    seqs.push(seq);
    chunks.push({ type: "assistant/chunk", seq: seq++, time: "", data: { type: "text-delta", index: 0, text: CHUNK_TEXT } });
  }
  const commit: EventEnvelope = {
    type: "assistant/message", seq: seq++, time: "",
    data: { message: { role: "assistant", content: CHUNK_TEXT.repeat(chunkCount) }, usage: { inputTokens: 100, outputTokens: chunkCount }, stopReason: "tool_use", sourceEventSeqs: seqs },
  };
  const callId = `call-${tag}`;
  const toolStarted: EventEnvelope = { type: "tool/started", seq: seq++, time: "", data: { callId, toolName: "bash", input: { command: "echo ok" } } };
  const toolResult: EventEnvelope = { type: "tool/result", seq: seq++, time: "", data: { callId, toolName: "bash", content: "ok\nline2", isError: false, durationMs: 5, origin: "executed" } };
  const turnEnd: EventEnvelope = { type: "turn/end", seq: seq++, time: "", data: { reason: "completed" } };
  return { chunks, commit, toolStarted, toolResult, turnEnd };
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p));
  return sorted[idx]!;
}
const median = (vals: number[]): number => percentile([...vals].sort((a, b) => a - b), 0.5);
const round3 = (n: number): number => Math.round(n * 1000) / 1000;

function measureLayer(makeRenderer: () => Renderer, initialHistory: readonly EventEnvelope[], measureHeap: boolean): SeriesMetric[] {
  const startSeq = initialHistory.length > 0 ? initialHistory[initialHistory.length - 1]!.seq + 1 : 1;
  return sizes.map((size) => {
    const turn = makeStreamTurn(startSeq, size, String(size));
    const runOnce = () => {
      const gc = (globalThis as { gc?: () => void }).gc;
      if (measureHeap && gc) gc();
      const heapBefore = measureHeap && gc ? process.memoryUsage().heapUsed : null;
      const store = new ViewModelStore(makeRenderer(), initialHistory);
      const chunkLatencies: number[] = [];
      const t0 = performance.now();
      for (const ev of turn.chunks) {
        const s = performance.now();
        store.append(ev);
        chunkLatencies.push(performance.now() - s);
      }
      const totalMs = performance.now() - t0;
      const tc = performance.now();
      store.append(turn.commit);
      const commitMs = performance.now() - tc;
      store.append(turn.toolStarted);
      const tr = performance.now();
      store.append(turn.toolResult);
      const toolResultMs = performance.now() - tr;
      store.append(turn.turnEnd);
      const retainedChunkEntries = store.snapshot().entries.filter((e) => e.kind === "assistant-chunk").length;
      if (measureHeap && gc) gc();
      const heapDeltaKB = heapBefore !== null ? (process.memoryUsage().heapUsed - heapBefore) / 1024 : null;
      chunkLatencies.sort((a, b) => a - b);
      return {
        totalMs, commitMs, toolResultMs, retainedChunkEntries, heapDeltaKB,
        p50: percentile(chunkLatencies, 0.5), p95: percentile(chunkLatencies, 0.95), p99: percentile(chunkLatencies, 0.99),
      };
    };
    runOnce(); // 预热 1 轮
    const samples = Array.from({ length: rounds }, () => runOnce());
    const heapDeltas = samples.map((s) => s.heapDeltaKB).filter((v): v is number => v !== null);
    return {
      size,
      totalMedianMs: round3(median(samples.map((s) => s.totalMs))),
      chunkP50Ms: round3(median(samples.map((s) => s.p50))),
      chunkP95Ms: round3(median(samples.map((s) => s.p95))),
      chunkP99Ms: round3(median(samples.map((s) => s.p99))),
      commitMedianMs: round3(median(samples.map((s) => s.commitMs))),
      toolResultMedianMs: round3(median(samples.map((s) => s.toolResultMs))),
      heapDeltaKB: heapDeltas.length > 0 ? round3(median(heapDeltas)) : null,
      retainedChunkEntries: samples[samples.length - 1]!.retainedChunkEntries,
    };
  });
}

function measureWithSilentStdout<T>(fn: () => T): T {
  const orig = process.stdout.write.bind(process.stdout);
  process.stdout.write = (() => true) as typeof process.stdout.write;
  try {
    return fn();
  } finally {
    process.stdout.write = orig;
  }
}

function measureHistoryWrap(): { multiLine2500Ms: number; singleLine200kMs: number } {
  const lineCount = quick ? 250 : 2500;
  const multi = new HistoryStreamComponent();
  for (let i = 0; i < lineCount; i++) multi.appendNotice("中".repeat(80));
  const single = new HistoryStreamComponent();
  single.appendNotice("中".repeat(lineCount * 80));
  const bench = (c: HistoryStreamComponent) => {
    c.render(80);
    const ts = Array.from({ length: rounds }, () => { const s = performance.now(); c.render(80); return performance.now() - s; });
    return round3(median(ts));
  };
  return { multiLine2500Ms: bench(multi), singleLine200kMs: bench(single) };
}

function measureResumeColdStart(persisted: readonly EventEnvelope[]): number {
  const run = () => {
    const s = performance.now();
    summarizeResumeDeliveryIssues(persisted);
    const renderer = makeTuiNoDrawRenderer();
    new ViewModelStore(renderer, persisted);
    renderer.configure({ model: "m", presetName: "standard", traceFile: "bench.jsonl" });
    return performance.now() - s;
  };
  run();
  return round3(median(Array.from({ length: rounds }, run)));
}

const persistedHistory = makePersistedHistory(historyCount);
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { dependencies: Record<string, string> };
const ratio4kTo2k = (m: SeriesMetric[]) => (m.length >= 3 && m[1]!.totalMedianMs > 0 ? round3(m[2]!.totalMedianMs / m[1]!.totalMedianMs) : null);

const layers = {
  storeEmpty: measureLayer(() => noopRenderer, [], true),
  storeWithHistory: measureLayer(() => noopRenderer, persistedHistory, false),
  cliSilentStdout: measureWithSilentStdout(() => measureLayer(() => new CliRenderer(fakeRl()), [], false)),
  tuiNoDraw: measureLayer(() => makeTuiNoDrawRenderer(), [], false),
};
const result = {
  meta: {
    node: process.version, platform: process.platform, arch: process.arch,
    cpu: cpus()[0]?.model ?? "unknown", piTui: pkg.dependencies["@earendil-works/pi-tui"] ?? "unknown",
    gcExposed: typeof (globalThis as { gc?: unknown }).gc === "function", rounds, sizes, historyCount,
  },
  ratios: {
    storeEmpty4kOver2k: ratio4kTo2k(layers.storeEmpty),
    storeWithHistory4kOver2k: ratio4kTo2k(layers.storeWithHistory),
    cliSilentStdout4kOver2k: ratio4kTo2k(layers.cliSilentStdout),
    tuiNoDraw4kOver2k: ratio4kTo2k(layers.tuiNoDraw),
  },
  layers,
  historyWrap80: measureHistoryWrap(),
  resumeColdStartMs: measureResumeColdStart(persistedHistory),
};

if (asJson) {
  console.log(JSON.stringify(result, null, 2));
} else {
  const fmt = (name: string, ms: SeriesMetric[], ratio: number | null) => [
    `### ${name} (4k/2k = ${ratio ?? "n/a"}×)`,
    "| size | total median (ms) | chunk P50/P95/P99 (ms) | commit (ms) | tool/result (ms) | heapΔ (KB) | retained chunks |",
    "|---:|---:|---:|---:|---:|---:|---:|",
    ...ms.map((r) => `| ${r.size} | ${r.totalMedianMs} | ${r.chunkP50Ms} / ${r.chunkP95Ms} / ${r.chunkP99Ms} | ${r.commitMedianMs} | ${r.toolResultMedianMs} | ${r.heapDeltaKB ?? "n/a"} | ${r.retainedChunkEntries} |`),
  ].join("\n");
  const lines = [
    `# ViewModelStore Layered Benchmark (${result.meta.node}, ${result.meta.cpu}, pi-tui ${result.meta.piTui}, rounds=${rounds}, gc=${result.meta.gcExposed})`,
    "",
    fmt("Store (Empty History)", layers.storeEmpty, result.ratios.storeEmpty4kOver2k), "",
    fmt(`Store (${historyCount} History Events)`, layers.storeWithHistory, result.ratios.storeWithHistory4kOver2k), "",
    fmt("CliRenderer (Silent stdout)", layers.cliSilentStdout, result.ratios.cliSilentStdout4kOver2k), "",
    fmt("TuiRenderer (No-Draw Terminal)", layers.tuiNoDraw, result.ratios.tuiNoDraw4kOver2k), "",
    `- HistoryStreamComponent.render(80): multiLine=${result.historyWrap80.multiLine2500Ms}ms, singleLine=${result.historyWrap80.singleLine200kMs}ms`,
    `- Resume cold start (${historyCount} history events): ${result.resumeColdStartMs}ms`,
  ];
  console.log(asMarkdown ? lines.join("\n") : lines.join("\n"));
}
