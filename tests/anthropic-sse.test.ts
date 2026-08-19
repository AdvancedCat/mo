import { describe, expect, it } from "vitest";
import { parseSse } from "../src/provider/anthropic.ts";

async function collect(chunks: (string | Uint8Array)[]): Promise<unknown[]> {
  const out: unknown[] = [];
  for await (const ev of parseSse((async function* () {
    for (const c of chunks) yield c;
  })())) {
    out.push(ev);
  }
  return out;
}

/** 一次完整响应：text 块 + tool_use 块（参数 JSON 分两个 delta 到达） */
const FULL_STREAM = [
  'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":42}}}\n\n',
  'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"我先看看"}}\n\n',
  'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
  'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_01","name":"bash"}}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"comm"}}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"and\\":\\"ls\\"}"}}\n\n',
  'event: content_block_stop\ndata: {"type":"content_block_stop","index":1}\n\n',
  'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":88}}\n\n',
  'event: message_stop\ndata: {"type":"message_stop"}\n\n',
].join("");

describe("parseSse", () => {
  it("完整事件序列按序产出，字段无损", async () => {
    const events = await collect([FULL_STREAM]);
    expect(events).toEqual([
      { event: "message_start", data: { type: "message_start", message: { usage: { input_tokens: 42 } } } },
      { event: "content_block_start", data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } },
      { event: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "我先看看" } } },
      { event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
      { event: "content_block_start", data: { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_01", name: "bash" } } },
      { event: "content_block_delta", data: { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"comm' } } },
      { event: "content_block_delta", data: { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: 'and":"ls"}' } } },
      { event: "content_block_stop", data: { type: "content_block_stop", index: 1 } },
      { event: "message_delta", data: { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 88 } } },
      { event: "message_stop", data: { type: "message_stop" } },
    ]);
  });

  it("单字符切开也不丢事件（分块边界 torture test）", async () => {
    const whole = await collect([FULL_STREAM]);
    // 按单字符切块——每个 UTF-16 字符一块，等价于最恶劣的 TCP 分片
    const chars = [...FULL_STREAM].map((ch) => ch);
    const piecewise = await collect(chars);
    expect(piecewise).toEqual(whole);
  });

  it("CRLF 行尾按规范处理", async () => {
    const crlf = FULL_STREAM.replace(/\n/g, "\r\n");
    const events = await collect([crlf]);
    expect(events.length).toBe(10);
    expect(events[0]).toEqual({ event: "message_start", data: { type: "message_start", message: { usage: { input_tokens: 42 } } } });
  });

  it("ping/注释行被忽略", async () => {
    const events = await collect([': keep-alive\n\nevent: ping\ndata: {"type":"ping"}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n']);
    expect(events).toEqual([
      { event: "ping", data: { type: "ping" } },
      { event: "message_stop", data: { type: "message_stop" } },
    ]);
  });

  it("字节流（Uint8Array）与字符串流等价", async () => {
    const fromBytes = await collect([new TextEncoder().encode(FULL_STREAM)]);
    const fromString = await collect([FULL_STREAM]);
    expect(fromBytes).toEqual(fromString);
  });

  it("无 message_stop 的截断流也产出已到达的事件", async () => {
    const truncated = FULL_STREAM.slice(0, FULL_STREAM.indexOf('event: message_delta'));
    const events = await collect([truncated]);
    expect(events.length).toBe(8); // message_start 到 content_block_stop(index=1)：4 个块事件 × 2 块
  });
});
