import { describe, expect, it } from "vitest";
import { ToolRegistry } from "../src/tools/registry.ts";
import type { Tool, ToolOutput } from "../src/tools/types.ts";

/** 最小 Tool 桩：只携带 name，其余字段占位 */
function stubTool(name: string): Tool {
  return {
    name,
    description: `${name} 的行为规范`,
    parameters: { type: "object", properties: {} },
    async invoke(): Promise<ToolOutput> {
      return { content: "ok" };
    },
  };
}

describe("ToolRegistry", () => {
  it("注册并按注册顺序枚举", () => {
    const registry = new ToolRegistry().register(stubTool("bash")).register(stubTool("grep"));
    expect(registry.tools().map((t) => t.name)).toEqual(["bash", "grep"]);
  });

  it("重名注册当场抛出，不静默覆盖", () => {
    const registry = new ToolRegistry().register(stubTool("bash"));
    expect(() => registry.register(stubTool("bash"))).toThrow(/重复注册/);
    // 第一次注册不受失败的第二次影响
    expect(registry.tools()).toHaveLength(1);
  });

  it("describe 产出与 loop 内 map 同构的 ToolSchema", () => {
    const registry = new ToolRegistry().register(stubTool("grep"));
    expect(registry.describe()).toEqual([
      {
        name: "grep",
        description: "grep 的行为规范",
        parameters: { type: "object", properties: {} },
      },
    ]);
  });

  it("tools() 返回副本——外部改动不污染注册表", () => {
    const registry = new ToolRegistry().register(stubTool("bash"));
    const tools = registry.tools();
    tools.pop();
    expect(registry.tools()).toHaveLength(1);
  });
});
