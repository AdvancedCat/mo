import { describe, expect, it } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

  it("path 为子目录时输出 cwd 相对路径（可直接喂给 view）", async () => {
    const dir = setupFixture();
    try {
      const out = await new GrepTool({ cwd: dir }).invoke({ pattern: "alpha", path: "src" });
      expect(out.isError).toBeUndefined();
      const lines = out.content.split("\n");
      expect(lines).toContain("src/a.ts:1:const alpha = 1;");
      // 不是相对搜索根的 `a.ts:1:` 形式
      expect(lines).not.toContain("a.ts:1:const alpha = 1;");
    } finally {
      cleanup(dir);
    }
  });

  it("目录搜索配含斜杠 glob 时：过滤按相对搜索根，输出按 cwd 视角（两者分离）", async () => {
    const dir = setupFixture();
    try {
      mkdirSync(join(dir, "src", "core"), { recursive: true });
      writeFileSync(join(dir, "src", "core", "inner.ts"), "const alpha = 42;\n");
      const tool = new GrepTool({ cwd: dir });

      // 相对搜索根 `src` 匹配 `core/*.ts`，输出带 cwd 前缀 `src/core/inner.ts`，并排除 `src/a.ts`
      const hit = await tool.invoke({ pattern: "alpha", path: "src", glob: "core/*.ts" });
      expect(hit.isError).toBeUndefined();
      expect(hit.content.trim()).toBe("src/core/inner.ts:1:const alpha = 42;");

      // 带搜索根前缀的 `src/core/*.ts` 相对 `src` 不匹配——锁死过滤口径不是 display 路径
      const miss = await tool.invoke({ pattern: "alpha", path: "src", glob: "src/core/*.ts" });
      expect(miss.isError).toBeUndefined();
      expect(miss.content).toContain("No matches");
    } finally {
      cleanup(dir);
    }
  });

  it("绝对路径搜索根可用：cwd 内输出相对路径，cwd 外输出绝对路径", async () => {
    const dir = setupFixture();
    const outside = mkdtempSync(join(tmpdir(), "mo-grep-out-"));
    try {
      mkdirSync(join(outside, "pkg"), { recursive: true });
      writeFileSync(join(outside, "pkg", "a.ts"), "const alpha = 7;\n");
      const tool = new GrepTool({ cwd: dir });

      const inside = await tool.invoke({ pattern: "alpha", path: join(dir, "src") });
      expect(inside.isError).toBeUndefined();
      expect(inside.content.split("\n")).toContain("src/a.ts:1:const alpha = 1;");

      const outer = await tool.invoke({ pattern: "alpha", path: outside });
      expect(outer.isError).toBeUndefined();
      expect(outer.content.trim()).toBe(`${join(outside, "pkg", "a.ts")}:1:const alpha = 7;`);

      const outerFile = await tool.invoke({ pattern: "alpha", path: join(outside, "pkg", "a.ts") });
      expect(outerFile.isError).toBeUndefined();
      expect(outerFile.content.trim()).toBe(`${join(outside, "pkg", "a.ts")}:1:const alpha = 7;`);
    } finally {
      cleanup(dir);
      cleanup(outside);
    }
  });

  it("单文件目标（含绝对路径）同时传 glob 时不误过滤", async () => {
    const dir = setupFixture();
    const outside = mkdtempSync(join(tmpdir(), "mo-grep-single-"));
    try {
      mkdirSync(join(outside, "pkg"), { recursive: true });
      const outerFilePath = join(outside, "pkg", "a.ts");
      writeFileSync(outerFilePath, "const alpha = 7;\n");
      const tool = new GrepTool({ cwd: dir });

      // 绝对路径单文件 + glob 过滤：此前 base 以 `/` 开头导致 globFilter 恒 false
      const outerWithGlob = await tool.invoke({ pattern: "alpha", path: outerFilePath, glob: "*.ts" });
      expect(outerWithGlob.isError).toBeUndefined();
      expect(outerWithGlob.content.trim()).toBe(`${outerFilePath}:1:const alpha = 7;`);

      // cwd 内绝对路径单文件 + glob 过滤
      const innerAbsWithGlob = await tool.invoke({ pattern: "alpha", path: join(dir, "src", "a.ts"), glob: "*.ts" });
      expect(innerAbsWithGlob.isError).toBeUndefined();
      expect(innerAbsWithGlob.content.split("\n")).toContain("src/a.ts:1:const alpha = 1;");

      // 调用方已指名单个文件时，即使 glob 不匹配扩展名也不应静默跳过
      const explicitFile = await tool.invoke({ pattern: "gamma", path: "src/b.ts", glob: "*.md" });
      expect(explicitFile.isError).toBeUndefined();
      expect(explicitFile.content).toBe("src/b.ts:2:export const gamma = 2;");
    } finally {
      cleanup(dir);
      cleanup(outside);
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

  it("搜索根无读权限（目录或单文件）时报错，不静默返回 No matches", async () => {
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    const dir = setupFixture();
    const lockedDir = join(dir, "locked-dir");
    const lockedFile = join(dir, "locked.ts");
    mkdirSync(lockedDir);
    writeFileSync(join(lockedDir, "a.ts"), "const alpha = 1;\n");
    writeFileSync(lockedFile, "const alpha = 2;\n");
    chmodSync(lockedDir, 0o000);
    chmodSync(lockedFile, 0o000);
    try {
      const tool = new GrepTool({ cwd: dir });
      const dirOut = await tool.invoke({ pattern: "alpha", path: "locked-dir" });
      expect(dirOut.isError).toBe(true);
      expect(dirOut.content).toContain("does not exist or is not readable");

      const fileOut = await tool.invoke({ pattern: "alpha", path: "locked.ts" });
      expect(fileOut.isError).toBe(true);
      expect(fileOut.content).toContain("does not exist or is not readable");
    } finally {
      chmodSync(lockedDir, 0o755);
      chmodSync(lockedFile, 0o644);
      cleanup(dir);
    }
  });
});
