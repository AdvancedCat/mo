import { describe, expect, it } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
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
      // 输出按 cwd 视角：子目录搜索根的结果带上子目录前缀，可直接喂给 view
      const scoped = await tool.invoke({ pattern: "*.ts", path: "src" });
      expect(scoped.content.trim()).toBe("src/index.ts");
    } finally {
      const { rmSync } = await import("node:fs");
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("path 指向普通文件时报「不是目录」，不误报「不存在」", async () => {
    const dir = setupFixture();
    try {
      const tool = new GlobTool({ cwd: dir });
      const out = await tool.invoke({ pattern: "**/*.ts", path: "src/index.ts" });
      expect(out.isError).toBe(true);
      expect(out.content).toContain("is not a directory");
      expect(out.content).not.toContain("does not exist");
    } finally {
      const { rmSync } = await import("node:fs");
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("path 指向无读权限目录时报「不存在或不可读」，不静默返回空匹配", async () => {
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    const dir = setupFixture();
    const locked = join(dir, "locked");
    mkdirSync(locked);
    writeFileSync(join(locked, "secret.ts"), "x");
    chmodSync(locked, 0o000);
    try {
      const tool = new GlobTool({ cwd: dir });
      const out = await tool.invoke({ pattern: "**/*.ts", path: "locked" });
      expect(out.isError).toBe(true);
      expect(out.content).toContain("does not exist or is not readable");
    } finally {
      chmodSync(locked, 0o755);
      const { rmSync } = await import("node:fs");
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("绝对路径搜索根可用：cwd 内输出相对路径，cwd 外输出绝对路径", async () => {
    const dir = setupFixture();
    const outside = mkdtempSync(join(tmpdir(), "mo-glob-out-"));
    try {
      mkdirSync(join(outside, "pkg"), { recursive: true });
      writeFileSync(join(outside, "pkg", "a.ts"), "x");
      const tool = new GlobTool({ cwd: dir });

      const inside = await tool.invoke({ pattern: "**/*.ts", path: join(dir, "src") });
      expect(inside.isError).toBeUndefined();
      expect(inside.content.split("\n")).toEqual([
        "src/core/loop.ts",
        "src/core/types.ts",
        "src/index.ts",
        "src/tools/bash.ts",
      ]);

      const outer = await tool.invoke({ pattern: "**/*.ts", path: outside });
      expect(outer.isError).toBeUndefined();
      expect(outer.content.trim()).toBe(join(outside, "pkg", "a.ts"));
    } finally {
      const { rmSync } = await import("node:fs");
      rmSync(dir, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("搜索根是 cwd 上级目录时混合输出：cwd 内用相对路径，cwd 外用绝对路径", async () => {
    const parent = mkdtempSync(join(tmpdir(), "mo-glob-parent-"));
    try {
      const repo = join(parent, "repo");
      const sibling = join(parent, "sibling");
      mkdirSync(join(repo, "src"), { recursive: true });
      mkdirSync(sibling, { recursive: true });
      writeFileSync(join(repo, "src", "in.ts"), "x");
      writeFileSync(join(sibling, "out.ts"), "x");

      const tool = new GlobTool({ cwd: repo });
      const out = await tool.invoke({ pattern: "**/*.ts", path: ".." });
      expect(out.isError).toBeUndefined();
      expect(out.content.split("\n")).toEqual([
        join(sibling, "out.ts"),
        "src/in.ts",
      ]);
    } finally {
      const { rmSync } = await import("node:fs");
      rmSync(parent, { recursive: true, force: true });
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
