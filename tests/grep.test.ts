import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GrepTool } from "../src/tools/grep.ts";

function setupFixture(): string {
  const dir = mkdtempSync(join(tmpdir(), "mo-grep-"));
  const files: Array<[string, string]> = [
    ["src/a.ts", "const alpha = 1;\nconst beta = alpha + 1;\n"],
    ["src/b.ts", "// TODO: refactor alpha\nexport const gamma = 2;\n"],
    ["docs/notes.md", "Alpha notes\nunrelated line\n"],
    ["src/node_modules/dep.ts", "const alpha = 99;\n"],
    ["binary.bin", "ok\x00\x01const alpha = 3;\n"],
  ];
  for (const [f, content] of files) {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    writeFileSync(join(dir, f), content);
  }
  return dir;
}

function cleanup(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}

describe("GrepTool", () => {
  it("跨文件匹配，输出 path:line:content 格式", async () => {
    const dir = setupFixture();
    try {
      const out = await new GrepTool({ cwd: dir }).invoke({ pattern: "alpha" });
      expect(out.isError).toBeUndefined();
      const lines = out.content.split("\n");
      expect(lines.some((l) => l === "src/a.ts:1:const alpha = 1;")).toBe(true);
      expect(lines.some((l) => l === "src/a.ts:2:const beta = alpha + 1;")).toBe(true);
      expect(lines.some((l) => l === "src/b.ts:1:// TODO: refactor alpha")).toBe(true);
    } finally {
      cleanup(dir);
    }
  });

  it("默认大小写敏感，ignore_case 打开则不敏感", async () => {
    const dir = setupFixture();
    try {
      const tool = new GrepTool({ cwd: dir });
      const sensitive = await tool.invoke({ pattern: "alpha" });
      expect(sensitive.content).not.toContain("docs/notes.md");
      const insensitive = await tool.invoke({ pattern: "alpha", ignore_case: true });
      expect(insensitive.content).toContain("docs/notes.md:1:Alpha notes");
    } finally {
      cleanup(dir);
    }
  });

  it("glob 过滤：不含斜杠时匹配任意深度", async () => {
    const dir = setupFixture();
    try {
      const out = await new GrepTool({ cwd: dir }).invoke({ pattern: "alpha", glob: "*.ts" });
      expect(out.content).toContain("src/a.ts:1:");
      expect(out.content).not.toContain("docs/notes.md");
    } finally {
      cleanup(dir);
    }
  });

  it("忽略 node_modules、跳过二进制文件", async () => {
    const dir = setupFixture();
    try {
      const out = await new GrepTool({ cwd: dir }).invoke({ pattern: "alpha", glob: "*.ts" });
      expect(out.content).not.toContain("node_modules");
      expect(out.content).not.toContain("binary.bin");
    } finally {
      cleanup(dir);
    }
  });

  it("path 指向单文件时直接搜该文件", async () => {
    const dir = setupFixture();
    try {
      const out = await new GrepTool({ cwd: dir }).invoke({ pattern: "gamma", path: "src/b.ts" });
      expect(out.content).toBe("src/b.ts:2:export const gamma = 2;");
    } finally {
      cleanup(dir);
    }
  });

  it("head_limit 截断输出并教收窄", async () => {
    const dir = setupFixture();
    try {
      const out = await new GrepTool({ cwd: dir }).invoke({ pattern: "alpha", head_limit: 1 });
      expect(out.content.split("\n").filter((l) => l.includes(":"))).toHaveLength(1);
      expect(out.content).toContain("output capped");
      expect(out.content).toContain("head_limit");
    } finally {
      cleanup(dir);
    }
  });

  it("无效正则报错并提示修复；无匹配返回明确空结果", async () => {
    const dir = setupFixture();
    try {
      const tool = new GrepTool({ cwd: dir });
      const bad = await tool.invoke({ pattern: "([unclosed" });
      expect(bad.isError).toBe(true);
      expect(bad.content).toContain("Invalid regex");
      const none = await tool.invoke({ pattern: "definitely_not_present_xyz" });
      expect(none.isError).toBeUndefined();
      expect(none.content).toContain("No matches");
    } finally {
      cleanup(dir);
    }
  });

  it("搜索路径不存在报错", async () => {
    const dir = setupFixture();
    try {
      const out = await new GrepTool({ cwd: dir }).invoke({ pattern: "x", path: "no-such-dir" });
      expect(out.isError).toBe(true);
    } finally {
      cleanup(dir);
    }
  });
});
