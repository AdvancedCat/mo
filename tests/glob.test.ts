import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GlobTool, globToRegExp } from "../src/tools/glob.ts";

function setupFixture(): string {
  const dir = mkdtempSync(join(tmpdir(), "mo-glob-"));
  const files = [
    "src/index.ts",
    "src/core/loop.ts",
    "src/core/types.ts",
    "src/tools/bash.ts",
    "tests/loop.test.ts",
    "tests/glob.test.ts",
    "docs/plan/roadmap.md",
    "README.md",
  ];
  for (const f of files) {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    writeFileSync(join(dir, f), "x");
  }
  return dir;
}

describe("globToRegExp", () => {
  it("**/*.ts 匹配任意深度的 ts 文件", () => {
    const re = globToRegExp("**/*.ts");
    expect(re.test("a.ts")).toBe(true);
    expect(re.test("src/a.ts")).toBe(true);
    expect(re.test("src/core/deep/a.ts")).toBe(true);
    expect(re.test("a.md")).toBe(false);
  });

  it("* 不跨目录、? 单字符、正则元字符被转义", () => {
    const single = globToRegExp("src/*.ts");
    expect(single.test("src/a.ts")).toBe(true);
    expect(single.test("src/core/a.ts")).toBe(false);
    const q = globToRegExp("a?c.ts");
    expect(q.test("abc.ts")).toBe(true);
    expect(q.test("ac.ts")).toBe(false);
    expect(q.test("a/c.ts")).toBe(false);
    const dot = globToRegExp("a.b+ts");
    expect(dot.test("a.b+ts")).toBe(true);
    expect(dot.test("aXbYts")).toBe(false);
  });
});

describe("GlobTool", () => {
  it("递归匹配并按路径排序返回相对路径", async () => {
    const dir = setupFixture();
    try {
      const tool = new GlobTool({ cwd: dir });
      const out = await tool.invoke({ pattern: "**/*.ts" });
      expect(out.isError).toBeUndefined();
      expect(out.content.split("\n")).toEqual([
        "src/core/loop.ts",
        "src/core/types.ts",
        "src/index.ts",
        "src/tools/bash.ts",
        "tests/glob.test.ts",
        "tests/loop.test.ts",
      ]);
    } finally {
      const { rmSync } = await import("node:fs");
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("忽略 node_modules/.git/traces 与 symlink", async () => {
    const dir = setupFixture();
    try {
      mkdirSync(join(dir, "node_modules/pkg"), { recursive: true });
      writeFileSync(join(dir, "node_modules/pkg/index.ts"), "x");
      mkdirSync(join(dir, ".git"), { recursive: true });
      writeFileSync(join(dir, ".git/config.ts"), "x");
      symlinkSync(join(dir, "src"), join(dir, "linked"));
      const tool = new GlobTool({ cwd: dir });
      const out = await tool.invoke({ pattern: "**/*.ts" });
      expect(out.content).not.toContain("node_modules");
      expect(out.content).not.toContain(".git");
      expect(out.content).not.toContain("linked");
    } finally {
      const { rmSync } = await import("node:fs");
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("无匹配返回明确的空结果（不是错误）", async () => {
    const dir = setupFixture();
    try {
      const tool = new GlobTool({ cwd: dir });
      const out = await tool.invoke({ pattern: "**/*.rs" });
      expect(out.isError).toBeUndefined();
      expect(out.content).toContain("No files matched");
    } finally {
      const { rmSync } = await import("node:fs");
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("搜索路径不存在报错；path 参数限定范围", async () => {
    const dir = setupFixture();
    try {
      const tool = new GlobTool({ cwd: dir });
      const missing = await tool.invoke({ pattern: "**/*.ts", path: "no-such-dir" });
      expect(missing.isError).toBe(true);
      const scoped = await tool.invoke({ pattern: "*.ts", path: "src" });
      expect(scoped.content.trim()).toBe("index.ts");
    } finally {
      const { rmSync } = await import("node:fs");
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("空 pattern 报错", async () => {
    const dir = setupFixture();
    try {
      const tool = new GlobTool({ cwd: dir });
      const out = await tool.invoke({ pattern: "  " });
      expect(out.isError).toBe(true);
      expect(out.content).toContain("pattern");
    } finally {
      const { rmSync } = await import("node:fs");
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
