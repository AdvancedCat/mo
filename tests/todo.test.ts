import { describe, expect, it } from "vitest";
import { TodoWriteTool } from "../src/tools/todo.ts";

const tool = new TodoWriteTool();

const validList = [
  { content: "定位入口", status: "completed" as const },
  { content: "改配置加载", status: "in_progress" as const, priority: "high" as const },
  { content: "补测试", status: "pending" as const },
];

describe("TodoWriteTool", () => {
  it("全量替换：回显完整列表与状态标记", async () => {
    const out = await tool.invoke({ todos: validList });
    expect(out.isError).toBeUndefined();
    expect(out.content).toContain("Task list updated (3 items)");
    expect(out.content).toContain("☑ 定位入口");
    expect(out.content).toContain("◐ 改配置加载 (high)");
    expect(out.content).toContain("☐ 补测试");
  });

  it("多项 in_progress 回显警告（不拒绝——软约束教模型）", async () => {
    const out = await tool.invoke({
      todos: [
        { content: "a", status: "in_progress" },
        { content: "b", status: "in_progress" },
      ],
    });
    expect(out.isError).toBeUndefined();
    expect(out.content).toContain("2 tasks are in_progress");
  });

  it("空列表合法（清空计划）", async () => {
    const out = await tool.invoke({ todos: [] });
    expect(out.isError).toBeUndefined();
    expect(out.content).toContain("0 items");
  });

  it("非法输入逐项报错并指出下标", async () => {
    expect((await tool.invoke({ todos: "no" })).isError).toBe(true);
    expect((await tool.invoke({})).isError).toBe(true);
    const badStatus = await tool.invoke({ todos: [{ content: "x", status: "done" }] });
    expect(badStatus.isError).toBe(true);
    expect(badStatus.content).toContain("todos[0].status");
    const empty = await tool.invoke({ todos: [{ content: "  ", status: "pending" }] });
    expect(empty.isError).toBe(true);
    expect(empty.content).toContain("todos[0].content");
    const badPrio = await tool.invoke({ todos: [{ content: "x", status: "pending", priority: "urgent" }] });
    expect(badPrio.isError).toBe(true);
    expect(badPrio.content).toContain("todos[0].priority");
  });
});
