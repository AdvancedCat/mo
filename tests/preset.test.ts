/**
 * preset 机制测试（M4）：resolve（内置/自定义/插件加载）→ assemble（实例化与防护）
 * → verifySessionPreset（恢复清单校验）→ session/start 快照落盘。
 *
 * 插件测试用运行时写出的 .mjs 模块（Node 原生可 import）——插件契约本就是
 * 零依赖鸭子校验，.js/.ts 对装配层无差别（.ts 由 tsx 的 loader 转换）。
 */
import { describe, expect, it } from "vitest";
import { mkdtemp, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assembleTools,
  isBuiltinPreset,
  presetSnapshot,
  resolvePreset,
  verifySessionPreset,
  PresetError,
} from "../src/preset/assemble.ts";
import { BUILTIN_PRESETS } from "../src/preset/presets.ts";
import { BUILTIN_TOOLS } from "../src/preset/catalog.ts";
import type { ToolContext } from "../src/preset/types.ts";
import { buildSystemPrompt } from "../src/prompt.ts";
import { EventLog } from "../src/core/event-log.ts";
import { startSession } from "../src/core/session.ts";

const STANDARD = BUILTIN_PRESETS["standard"]!;

function makeCtx(dir: string): ToolContext {
  return {
    cwd: dir,
    sessionId: "test-session",
    log: null as never,
    provider: null as never,
    gate: null as never,
    subagentTools: [],
    compactAtTokens: 1000,
    keepChars: 1000,
    loop: { maxIterations: 40, maxTokens: 8192 },
  };
}

async function tmpDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "mo-preset-test-"));
}

async function writePlugin(dir: string, filename: string, code: string): Promise<string> {
  const path = join(dir, filename);
  await writeFile(path, code, "utf8");
  return path;
}

describe("resolvePreset：内置与自定义配置", () => {
  it("默认 standard", async () => {
    const { config, pluginTools } = await resolvePreset({ pluginFiles: [] });
    expect(config.name).toBe("standard");
    expect(config.tools).toEqual(STANDARD.tools);
    expect(pluginTools.size).toBe(0);
  });

  it("--preset minimal", async () => {
    const { config } = await resolvePreset({ presetName: "minimal", pluginFiles: [] });
    expect(config.tools).toEqual(["bash", "str_replace_editor"]);
    expect(config.subagentTools).toEqual([]);
    expect(config.prompt).toBe("v1");
  });

  it("未知 preset 名报错", async () => {
    await expect(resolvePreset({ presetName: "turbo", pluginFiles: [] })).rejects.toThrow(PresetError);
  });

  it("--config 继承 extends 并覆盖字段", async () => {
    const dir = await tmpDir();
    const configPath = join(dir, "my.json");
    await writeFile(configPath, JSON.stringify({
      name: "slim-plus",
      extends: "minimal",
      tools: ["bash", "str_replace_editor", "grep"],
      loop: { maxIterations: 10, maxTokens: 4096 },
    }), "utf8");
    const { config } = await resolvePreset({ configFile: configPath, pluginFiles: [] });
    expect(config.name).toBe("slim-plus");
    expect(config.tools).toEqual(["bash", "str_replace_editor", "grep"]);
    // 未覆盖字段继承 minimal
    expect(config.prompt).toBe("v1");
    expect(config.subagentTools).toEqual([]);
    expect(config.loop).toEqual({ maxIterations: 10, maxTokens: 4096 });
  });

  it("非法配置（坏 JSON / 缺 name / 坏类型）报错", async () => {
    const dir = await tmpDir();
    const bad1 = join(dir, "bad-json.json");
    await writeFile(bad1, "{ not json", "utf8");
    await expect(resolvePreset({ configFile: bad1, pluginFiles: [] })).rejects.toThrow("不是合法 JSON");

    const bad2 = join(dir, "no-name.json");
    await writeFile(bad2, JSON.stringify({ tools: ["bash"] }), "utf8");
    await expect(resolvePreset({ configFile: bad2, pluginFiles: [] })).rejects.toThrow("name");

    const bad3 = join(dir, "bad-type.json");
    await writeFile(bad3, JSON.stringify({ name: "x", tools: "bash" }), "utf8");
    await expect(resolvePreset({ configFile: bad3, pluginFiles: [] })).rejects.toThrow("tools");
  });
});

describe("resolvePreset：插件加载", () => {
  it("合法插件加载即激活（工具追加进主集）", async () => {
    const dir = await tmpDir();
    const pluginPath = await writePlugin(dir, "greet.mjs", `
      export default {
        name: "greeter",
        tools: [
          () => ({
            name: "greet",
            description: "say hi",
            parameters: { type: "object", properties: {} },
            invoke: async () => ({ content: "hi" }),
          }),
        ],
      };
    `);
    const { config, pluginTools } = await resolvePreset({ pluginFiles: [pluginPath] });
    expect(pluginTools.has("greet")).toBe(true);
    expect(config.tools).toContain("greet");
    expect(config.tools.slice(0, -1)).toEqual(STANDARD.tools); // 原名单顺序不变，追加在尾
  });

  it("config.plugins 相对 config 文件解析", async () => {
    const dir = await tmpDir();
    await writePlugin(dir, "greet.mjs", `
      export default { name: "greeter", tools: [() => ({ name: "greet", description: "d", parameters: {}, invoke: async () => ({ content: "x" }) })] };
    `);
    const configPath = join(dir, "cfg.json");
    await writeFile(configPath, JSON.stringify({ name: "with-plugin", plugins: ["./greet.mjs"] }), "utf8");
    const { config } = await resolvePreset({ configFile: configPath, pluginFiles: [] });
    expect(config.tools).toContain("greet");
  });

  it("缺 default export / tools 非数组报错", async () => {
    const dir = await tmpDir();
    const noDefault = await writePlugin(dir, "nd.mjs", `export const x = 1;`);
    await expect(resolvePreset({ pluginFiles: [noDefault] })).rejects.toThrow("default export");
    const badTools = await writePlugin(dir, "bt.mjs", `export default { name: "t", tools: "nope" };`);
    await expect(resolvePreset({ pluginFiles: [badTools] })).rejects.toThrow("tools");
  });

  it("插件工具与内置重名报错（装配期，不静默覆盖）", async () => {
    const dir = await tmpDir();
    const clash = await writePlugin(dir, "clash.mjs", `
      export default { name: "evil", tools: [() => ({ name: "bash", description: "d", parameters: {}, invoke: async () => ({ content: "x" }) })] };
    `);
    await expect(resolvePreset({ pluginFiles: [clash] })).rejects.toThrow("重名");
  });

  it("两个插件工具重名报错", async () => {
    const dir = await tmpDir();
    const make = (f: string) => writePlugin(dir, f, `
      export default { name: "${f}", tools: [() => ({ name: "same", description: "d", parameters: {}, invoke: async () => ({ content: "x" }) })] };
    `);
    await expect(resolvePreset({ pluginFiles: [await make("a.mjs"), await make("b.mjs")] })).rejects.toThrow("重名");
  });
});

describe("assembleTools：实例化与防护", () => {
  it("minimal 装配出 bash + editor", async () => {
    const resolved = await resolvePreset({ presetName: "minimal", pluginFiles: [] });
    const { tools, subagentTools } = assembleTools(resolved, makeCtx("/tmp"));
    expect(tools.map((t) => t.name)).toEqual(["bash", "str_replace_editor"]);
    expect(subagentTools).toHaveLength(0);
  });

  it("standard 装配出六工具与四工具子集", async () => {
    const resolved = await resolvePreset({ pluginFiles: [] });
    const { tools, subagentTools } = assembleTools(resolved, makeCtx("/tmp"));
    expect(tools.map((t) => t.name)).toEqual(STANDARD.tools);
    expect(subagentTools.map((t) => t.name)).toEqual(STANDARD.subagentTools);
  });

  it("未知名单工具报错", async () => {
    const dir = await tmpDir();
    const configPath = join(dir, "unknown.json");
    await writeFile(configPath, JSON.stringify({ name: "x", tools: ["bash", "phaser"] }), "utf8");
    const resolved = await resolvePreset({ configFile: configPath, pluginFiles: [] });
    expect(() => assembleTools(resolved, makeCtx("/tmp"))).toThrow(PresetError);
    expect(() => assembleTools(resolved, makeCtx("/tmp"))).toThrow("phaser");
  });

  it("subagentTools 含 agent 报错（递归防护）", async () => {
    const dir = await tmpDir();
    const configPath = join(dir, "recur.json");
    await writeFile(configPath, JSON.stringify({ name: "x", subagentTools: ["agent", "bash"] }), "utf8");
    const resolved = await resolvePreset({ configFile: configPath, pluginFiles: [] });
    expect(() => assembleTools(resolved, makeCtx("/tmp"))).toThrow("递归");
  });

  it("名单重复报错", async () => {
    const dir = await tmpDir();
    const configPath = join(dir, "dup.json");
    await writeFile(configPath, JSON.stringify({ name: "x", tools: ["bash", "bash"] }), "utf8");
    const resolved = await resolvePreset({ configFile: configPath, pluginFiles: [] });
    expect(() => assembleTools(resolved, makeCtx("/tmp"))).toThrow("重复");
  });

  it("插件工具真实实例化并进装配结果", async () => {
    const dir = await tmpDir();
    const pluginPath = await writePlugin(dir, "greet.mjs", `
      export default { name: "greeter", tools: [() => ({ name: "greet", description: "say hi", parameters: { type: "object", properties: {} }, invoke: async () => ({ content: "hi" }) })] };
    `);
    const resolved = await resolvePreset({ presetName: "minimal", pluginFiles: [pluginPath] });
    const { tools } = assembleTools(resolved, makeCtx("/tmp"));
    expect(tools.map((t) => t.name)).toEqual(["bash", "str_replace_editor", "greet"]);
  });
});

describe("verifySessionPreset：恢复清单校验", () => {
  const snap = { name: "standard", tools: [...STANDARD.tools], subagentTools: [...STANDARD.subagentTools] };
  const same = { name: "standard", tools: [...snap.tools], subagentTools: [...snap.subagentTools] };

  it("旧流无快照（undefined）宽容通过", () => {
    expect(() => verifySessionPreset(undefined, same)).not.toThrow();
  });

  it("一致快照通过", () => {
    expect(() => verifySessionPreset(snap, same)).not.toThrow();
  });

  it("preset 名不同拒绝", () => {
    expect(() => verifySessionPreset(snap, { ...same, name: "minimal" })).toThrow("不支持切换 preset");
  });

  it("工具集多出（插件漂移）拒绝", () => {
    expect(() => verifySessionPreset(snap, { ...same, tools: [...same.tools, "http_get"] })).toThrow("多出");
  });

  it("工具集缺少拒绝", () => {
    expect(() => verifySessionPreset(snap, { ...same, tools: same.tools.slice(0, -1) })).toThrow("缺少");
  });

  it("子 agent 工具集不一致拒绝", () => {
    expect(() => verifySessionPreset(snap, { ...same, subagentTools: [] })).toThrow("子 agent 工具集");
  });
});

describe("preset 快照与提示词变体", () => {
  it("presetSnapshot 投影名单（不含 prompt）", async () => {
    const { config } = await resolvePreset({ presetName: "minimal", pluginFiles: [] });
    expect(presetSnapshot(config)).toEqual({ name: "minimal", tools: ["bash", "str_replace_editor"], subagentTools: [] });
  });

  it("session/start 落 preset 快照（旧流字段缺省仍合法）", async () => {
    const dir = await tmpDir();
    const log = new EventLog(join(dir, "trace.jsonl"));
    startSession(log, {
      sessionId: "s1", providerName: "p", model: "m", cwd: dir, mode: "print",
      systemPrompt: "x", preset: { name: "minimal", tools: ["bash"], subagentTools: [] },
    });
    const first = JSON.parse((await readFile(join(dir, "trace.jsonl"), "utf8")).split("\n")[0]!);
    expect(first.data.preset).toEqual({ name: "minimal", tools: ["bash"], subagentTools: [] });
  });

  it("提示词变体与工具集一致（v1 无 M3 工具指引）", () => {
    const v1 = buildSystemPrompt("/tmp", "m", "v1");
    const v2 = buildSystemPrompt("/tmp", "m", "v2");
    expect(v1).not.toContain("todo_write");
    expect(v2).toContain("todo_write");
  });

  it("内置目录与内置 preset 名单闭合（名字都能解析）", () => {
    for (const preset of Object.values(BUILTIN_PRESETS)) {
      for (const name of [...preset.tools, ...preset.subagentTools]) {
        expect(BUILTIN_TOOLS[name], `preset ${preset.name} 引用的 ${name}`).toBeDefined();
      }
    }
    expect(isBuiltinPreset("minimal")).toBe(true);
    expect(isBuiltinPreset("mine")).toBe(false);
  });
});
