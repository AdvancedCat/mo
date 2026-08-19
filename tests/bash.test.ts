import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PersistentBashTool } from "../src/tools/bash.ts";

function makeTool(timeoutMs?: number) {
  const dir = mkdtempSync(join(tmpdir(), "mo-bash-"));
  const tool = new PersistentBashTool({ cwd: dir, ...(timeoutMs ? { timeoutMs } : {}) });
  return { tool, dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

describe("PersistentBashTool", () => {
  it("基本执行：stdout 与退出码", async () => {
    const { tool, cleanup } = makeTool();
    try {
      const ok = await tool.invoke({ command: "echo hello" });
      expect(ok).toEqual({ content: "hello\n" });

      const fail = await tool.invoke({ command: "false" });
      expect(fail.isError).toBe(true);
      expect(fail.content).toContain("[exit code: 1]");
    } finally {
      cleanup();
    }
  });

  it("持久性：cwd 与环境变量跨调用保持（同一 shell 进程）", async () => {
    const { tool, cleanup } = makeTool();
    try {
      await tool.invoke({ command: "cd /tmp && export MO_TEST_VAR=42" });
      const pwd = await tool.invoke({ command: "pwd" });
      expect(pwd.content.trim()).toBe("/tmp");
      const env = await tool.invoke({ command: "echo $MO_TEST_VAR" });
      expect(env.content.trim()).toBe("42");
    } finally {
      cleanup();
    }
  });

  it("stderr 并入输出：模型能看到错误信息", async () => {
    const { tool, cleanup } = makeTool();
    try {
      const out = await tool.invoke({ command: "echo oops >&2; true" });
      expect(out.content).toContain("oops");
      expect(out.isError).toBeFalsy();
    } finally {
      cleanup();
    }
  });

  it("输出不以换行结尾时 marker 不污染输出", async () => {
    const { tool, cleanup } = makeTool();
    try {
      const out = await tool.invoke({ command: "printf no-newline" });
      expect(out.content).toBe("no-newline");
    } finally {
      cleanup();
    }
  });

  it("交互式命令被拦截并给出替代建议", async () => {
    const { tool, cleanup } = makeTool();
    try {
      const vim = await tool.invoke({ command: "vim src/index.ts" });
      expect(vim.isError).toBe(true);
      expect(vim.content).toContain("Interactive command");
      expect(vim.content).toContain("str_replace_editor");

      const bareNode = await tool.invoke({ command: "node" });
      expect(bareNode.isError).toBe(true);
      expect(bareNode.content).toContain("REPL");

      // 带参数的解释器调用不受影响
      const evalOk = await tool.invoke({ command: "node -e 'console.log(1+1)'" });
      expect(evalOk.content.trim()).toBe("2");
    } finally {
      cleanup();
    }
  });

  it("超时：报告部分输出、重置 shell、教模型下一步", async () => {
    const { tool, cleanup } = makeTool(500);
    try {
      const out = await tool.invoke({ command: "echo before-hang; sleep 30" });
      expect(out.isError).toBe(true);
      expect(out.content).toContain("timed out");
      expect(out.content).toContain("before-hang");
      // shell 已重置：环境变量丢失
      const after = await tool.invoke({ command: "echo alive" });
      expect(after.content.trim()).toBe("alive");
    } finally {
      cleanup();
    }
  });

  it("长输出截断：保留尾部并告知获取全量的方法", async () => {
    const { tool, cleanup } = makeTool();
    try {
      const out = await tool.invoke({ command: "seq 1 20000" });
      expect(out.content.length).toBeLessThanOrEqual(17000);
      expect(out.content).toContain("[output truncated:");
      expect(out.content).toContain("tail");
      // 尾部保留：最后一行是 20000
      expect(out.content.trimEnd().endsWith("20000")).toBe(true);
    } finally {
      cleanup();
    }
  });

  it("参数校验：非字符串 command", async () => {
    const { tool, cleanup } = makeTool();
    try {
      const out = await tool.invoke({ command: 123 });
      expect(out.isError).toBe(true);
      expect(out.content).toContain("command");
    } finally {
      cleanup();
    }
  });
});
