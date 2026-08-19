import { describe, expect, it } from "vitest";
import { parseArgs, UnknownArgError } from "../src/args.ts";

describe("parseArgs", () => {
  it("-p 带值：设置 prompt", () => {
    expect(parseArgs(["-p", "你好"])).toEqual({ yes: false, prompt: "你好" });
  });

  it("--print 等价于 -p", () => {
    expect(parseArgs(["--print", "任务"])).toEqual({ yes: false, prompt: "任务" });
  });

  it("-p 缺值时 prompt 为 undefined", () => {
    expect(parseArgs(["-p"])).toEqual({ yes: false, prompt: undefined });
  });

  it("--yes 设置 yes 为 true", () => {
    expect(parseArgs(["--yes"]).yes).toBe(true);
  });

  it("-y 等价于 --yes", () => {
    expect(parseArgs(["-y"]).yes).toBe(true);
  });

  it("默认 yes 为 false", () => {
    expect(parseArgs([]).yes).toBe(false);
  });

  it("--model 带值", () => {
    expect(parseArgs(["--model", "glm-5.3"]).model).toBe("glm-5.3");
  });

  it("--trace 带值", () => {
    expect(parseArgs(["--trace", "traces/x.jsonl"]).traceFile).toBe("traces/x.jsonl");
  });

  it("--base-url / --api-key 带值", () => {
    const args = parseArgs(["--base-url", "http://localhost", "--api-key", "sk-test"]);
    expect(args.baseUrl).toBe("http://localhost");
    expect(args.apiKey).toBe("sk-test");
  });

  it("组合参数", () => {
    const args = parseArgs(["-p", "任务", "--yes", "--model", "m1", "--trace", "t.jsonl"]);
    expect(args).toEqual({
      prompt: "任务",
      yes: true,
      model: "m1",
      traceFile: "t.jsonl",
    });
  });

  it("未知参数抛出 UnknownArgError", () => {
    expect(() => parseArgs(["--nope"])).toThrow(UnknownArgError);
    try {
      parseArgs(["--nope"]);
    } catch (err) {
      expect(err).toBeInstanceOf(UnknownArgError);
      expect((err as UnknownArgError).arg).toBe("--nope");
      expect((err as UnknownArgError).message).toContain("未知参数");
    }
  });
});
