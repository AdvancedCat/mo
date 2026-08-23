/**
 * todo_write 工具：任务列表的全量替换式读写（M3 spec，对齐 Claude Code TodoWrite 实践）。
 *
 * 无独立存储（M3 决策 §5）：tool_use 的 input 就是列表状态——事件流是唯一
 * 事实来源（ADR-0003），resume 后从 trace 天然可重放；result 回显格式化列表
 * 供模型自检。这类「元工具」不改变环境，改变的是模型自身的长任务行为：
 * 计划外显、进度可追踪、防跑偏（学习目标：对照 Claude Code 的实践观察）。
 */
import type { Tool, ToolInvokeContext, ToolOutput } from "./types.ts";

const STATUSES = new Set(["pending", "in_progress", "completed"]);
const PRIORITIES = new Set(["high", "medium", "low"]);
const STATUS_MARK: Record<string, string> = {
  pending: "☐",
  in_progress: "◐",
  completed: "☑",
};

interface TodoItem {
  content: string;
  status: string;
  priority?: string;
}

export class TodoWriteTool implements Tool {
  readonly name = "todo_write";
  readonly description = `Use this tool to create and manage a structured task list for the current session. It REPLACES the whole list each call — always send the complete, updated list, not a delta.

When to use:
- For multi-step non-trivial work (roughly 3+ steps): create the list BEFORE starting, mark the single current step in_progress, then update statuses as you go.
- Update the list immediately after finishing a step (call it with the step marked completed), not in batches at the end.
- Keep exactly one task in_progress at a time; finish or park a task before starting the next.

When NOT to use: single-step questions, pure read-only lookups — a list adds noise there.`;

  readonly parameters = {
    type: "object",
    properties: {
      todos: {
        type: "array",
        description: "The complete task list (replaces any previous list).",
        items: {
          type: "object",
          properties: {
            content: { type: "string", description: "The task description (short, imperative)." },
            status: { type: "string", enum: ["pending", "in_progress", "completed"] },
            priority: { type: "string", enum: ["high", "medium", "low"] },
          },
          required: ["content", "status"],
        },
      },
    },
    required: ["todos"],
  } as const;

  async invoke(input: Record<string, unknown>, _ctx?: ToolInvokeContext): Promise<ToolOutput> {
    const raw = input.todos;
    if (!Array.isArray(raw)) {
      return { content: "Invalid input: `todos` must be an array. Send the complete list (this tool replaces the whole list each call).", isError: true };
    }
    const items: TodoItem[] = [];
    for (const [i, entry] of raw.entries()) {
      if (typeof entry !== "object" || entry === null) {
        return { content: `Invalid input: todos[${i}] must be an object.`, isError: true };
      }
      const e = entry as Record<string, unknown>;
      if (typeof e.content !== "string" || e.content.trim().length === 0) {
        return { content: `Invalid input: todos[${i}].content must be a non-empty string.`, isError: true };
      }
      if (typeof e.status !== "string" || !STATUSES.has(e.status)) {
        return { content: `Invalid input: todos[${i}].status must be one of pending | in_progress | completed.`, isError: true };
      }
      if (e.priority !== undefined && (typeof e.priority !== "string" || !PRIORITIES.has(e.priority))) {
        return { content: `Invalid input: todos[${i}].priority must be one of high | medium | low (or omitted).`, isError: true };
      }
      items.push({ content: e.content, status: e.status, ...(e.priority !== undefined ? { priority: e.priority as string } : {}) });
    }
    const inProgress = items.filter((t) => t.status === "in_progress").length;
    const warnings: string[] = [];
    if (inProgress > 1) warnings.push(`note: ${inProgress} tasks are in_progress — keep exactly one at a time`);

    const lines = items.map((t) => {
      const mark = STATUS_MARK[t.status] ?? " ";
      const prio = t.priority ? ` (${t.priority})` : "";
      return `${mark} ${t.content}${prio}`;
    });
    return { content: `Task list updated (${items.length} items):\n${lines.join("\n")}${warnings.length > 0 ? `\n${warnings.join("; ")}` : ""}` };
  }
}
