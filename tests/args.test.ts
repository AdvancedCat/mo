import { describe, expect, it } from "vitest";
import { parseArgs, UnknownArgError } from "../src/args.ts";

describe("parseArgs", () => {
  it("-p 带值：设置 prompt", () => {
    expect(parseArgs(["-p", "你好"])).toEqual({ yes: false, pluginFiles: [], prompt: "你好" });
  });

  it("--print 等价于 -p", () => {
    expect(parseArgs(["--print", "任务"])).toEqual({ yes: false, pluginFiles: [], prompt: "任务" });
  });

  it("带值 flag 缺值时明确报错，不静默当新会话启动（第五轮评审 F4）", () => {
    for (const flag of ["-p", "--model", "--base-url", "--api-key", "--trace", "--resume", "--fork", "--at", "--replay", "--ui"]) {
      expect(() => parseArgs([flag])).toThrow(UnknownArgError);
    }
  });

  it("--resume 后紧跟其他 flag：不会被当作文件路径吞掉", () => {
    expect(() => parseArgs(["--resume", "--yes"])).toThrow(/需要一个参数值/);
    expect(() => parseArgs(["--resume", "--fork"])).toThrow(/需要一个参数值/);
  });

  it("单横杠开头的值是合法参数值（-p 的 prompt 内容不受影响）", () => {
    expect(parseArgs(["-p", "-x"]).prompt).toBe("-x");
  });

  it("--ui 解析 tui/line，非法值报错", () => {
    expect(parseArgs(["--ui", "tui"]).ui).toBe("tui");
    expect(parseArgs(["--ui", "line"]).ui).toBe("line");
    expect(() => parseArgs(["--ui", "web"])).toThrow(/--ui/);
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
      pluginFiles: [],
      traceFile: "t.jsonl",
    });
  });

  it("--resume 与 --trace 组合明确报错：续写的是原文件，--trace 无处安放（第六轮评审 F2）", () => {
    expect(() => parseArgs(["--resume", "a.jsonl", "--trace", "b.jsonl"])).toThrow(/--resume/);
  });

  it("--fork 与 --trace 组合合法（显式分叉目标，与 --resume 的拒绝形成对照）", () => {
    expect(parseArgs(["--fork", "a.jsonl", "--trace", "b.jsonl"]).traceFile).toBe("b.jsonl");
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

  it("--preset / --config / --plugin 解析（M4）", () => {
    expect(parseArgs(["--preset", "minimal"]).presetName).toBe("minimal");
    expect(parseArgs(["--config", "my.json"]).configFile).toBe("my.json");
    const multi = parseArgs(["--plugin", "a.ts", "--plugin", "b.mjs"]);
    expect(multi.pluginFiles).toEqual(["a.ts", "b.mjs"]);
  });

  it("--preset 与 --config 互斥（M4）", () => {
    expect(() => parseArgs(["--preset", "minimal", "--config", "my.json"])).toThrow(/互斥/);
  });

  it("--replay 不与形态参数组合（M4）", () => {
    for (const argv of [["--replay", "a.jsonl", "--preset", "minimal"], ["--replay", "a.jsonl", "--config", "my.json"], ["--replay", "a.jsonl", "--plugin", "a.ts"]]) {
      expect(() => parseArgs(argv)).toThrow(/--replay/);
    }
  });

  it("--permission / --sandbox 解析与非法值（M5）", () => {
    expect(parseArgs(["--permission", "auto"]).permission).toBe("auto");
    expect(parseArgs(["--permission", "edit-only"]).permission).toBe("edit-only");
    expect(parseArgs([]).permission).toBeUndefined(); // 默认 ask 在 cli.ts 装配层落
    expect(parseArgs(["--sandbox", "seatbelt"]).sandbox).toBe("seatbelt");
    expect(() => parseArgs(["--permission", "always"])).toThrow(/--permission/);
    expect(() => parseArgs(["--sandbox", "docker"])).toThrow(/--sandbox/);
  });

  it("--yes 与 --permission 互斥：全放行与模式化决策语义冲突（M5）", () => {
    expect(() => parseArgs(["--yes", "--permission", "auto"])).toThrow(/互斥/);
  });

  it("--replay 不与 --permission/--sandbox 组合（M5：不执行工具，无处生效）", () => {
    expect(() => parseArgs(["--replay", "a.jsonl", "--permission", "auto"])).toThrow(/--replay/);
    expect(() => parseArgs(["--replay", "a.jsonl", "--sandbox", "seatbelt"])).toThrow(/--replay/);
  });
});
