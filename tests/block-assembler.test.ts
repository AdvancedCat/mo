import { describe, expect, it } from "vitest";
import { BlockAssembler } from "../src/core/block-assembler.ts";
import type { StreamChunk } from "../src/core/types.ts";

function assemble(chunks: StreamChunk[]) {
  const assembler = new BlockAssembler();
  for (const chunk of chunks) assembler.push(chunk);
  return assembler;
}

describe("BlockAssembler", () => {
  it("组装 text 与 tool_use 混合块，保留顺序", () => {
    const a = assemble([
      { type: "block-start", index: 0, blockType: "text" },
      { type: "text-delta", index: 0, text: "我先" },
      { type: "text-delta", index: 0, text: "看看" },
      { type: "block-end", index: 0 },
      { type: "block-start", index: 1, blockType: "tool_use", id: "call_1", name: "bash" },
      { type: "tool-call-delta", index: 1, argumentsDelta: '{"comm' },
      { type: "tool-call-delta", index: 1, argumentsDelta: 'and": "ls"}' },
      { type: "block-end", index: 1 },
      { type: "finish", reason: "tool_use" },
    ]);
    expect(a.blocks()).toEqual([
      { type: "text", text: "我先看看" },
      { type: "tool_use", id: "call_1", name: "bash", input: { command: "ls" } },
    ]);
    expect(a.stopReason).toBe("tool_use");
  });

  it("参数 JSON 解析失败标记 inputError 而不是抛异常", () => {
    const a = assemble([
      { type: "block-start", index: 0, blockType: "tool_use", id: "c2", name: "bash" },
      { type: "tool-call-delta", index: 0, argumentsDelta: '{"command": "ls' }, // 缺闭合引号
      { type: "block-end", index: 0 },
    ]);
    const [block] = a.blocks();
    expect(block).toMatchObject({ type: "tool_use", id: "c2" });
    expect(block?.type === "tool_use" && block.inputError).toBeTruthy();
  });

  it("参数是数组/字符串等非对象时同样标记 inputError", () => {
    const a = assemble([
      { type: "block-start", index: 0, blockType: "tool_use", id: "c3", name: "bash" },
      { type: "tool-call-delta", index: 0, argumentsDelta: "[1,2]" },
      { type: "block-end", index: 0 },
    ]);
    const [block] = a.blocks();
    expect(block?.type === "tool_use" && block.inputError).toContain("JSON object");
  });

  it("无参数增量的 tool_use 得到空 input（合法）", () => {
    const a = assemble([
      { type: "block-start", index: 0, blockType: "tool_use", id: "c4", name: "noop" },
      { type: "block-end", index: 0 },
    ]);
    expect(a.blocks()).toEqual([{ type: "tool_use", id: "c4", name: "noop", input: {} }]);
  });

  it("thinking 块被丢弃，不进消息", () => {
    const a = assemble([
      { type: "block-start", index: 0, blockType: "thinking" },
      { type: "text-delta", index: 0, text: "思考中……" },
      { type: "block-end", index: 0 },
      { type: "block-start", index: 1, blockType: "text" },
      { type: "text-delta", index: 1, text: "答案" },
      { type: "block-end", index: 1 },
    ]);
    expect(a.blocks()).toEqual([{ type: "text", text: "答案" }]);
  });

  it("截断场景：未收到 block-end 的残块也收编（参数不完整 → inputError）", () => {
    const a = assemble([
      { type: "block-start", index: 0, blockType: "tool_use", id: "c5", name: "bash" },
      { type: "tool-call-delta", index: 0, argumentsDelta: '{"command": "sleep' },
    ]);
    const [block] = a.blocks();
    expect(block?.type === "tool_use" && block.inputError).toBeTruthy();
  });

  it("usage chunk 累计", () => {
    const a = assemble([{ type: "usage", usage: { inputTokens: 10, outputTokens: 0 } }, { type: "usage", usage: { outputTokens: 25 } }]);
    expect(a.usage).toEqual({ inputTokens: 10, outputTokens: 25 });
  });
});
