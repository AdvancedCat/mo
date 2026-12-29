import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StrReplaceEditorTool } from "../src/tools/str-replace-editor.ts";

let dir: string;
let tool: StrReplaceEditorTool;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mo-edit-"));
  tool = new StrReplaceEditorTool({ cwd: dir });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("str_replace_editor · view", () => {
  it("行号 + tab 前缀格式（cat -n 风格）", async () => {
    writeFileSync(join(dir, "a.txt"), "first\nsecond\nthird\n", "utf8");
    const out = await tool.invoke({ command: "view", path: "a.txt" });
    expect(out.content.split("\n")).toEqual([
      "     1\tfirst",
      "     2\tsecond",
      "     3\tthird",
    ]);
  });

  it("长文件截断并提示总行数与 offset/limit 用法", async () => {
    writeFileSync(join(dir, "big.txt"), Array.from({ length: 3000 }, (_, i) => `line${i}`).join("\n"), "utf8");
    const out = await tool.invoke({ command: "view", path: "big.txt" });
    expect(out.content).toContain("[file truncated: showing lines 1-2000 of 3000");
    const part = await tool.invoke({ command: "view", path: "big.txt", offset: 2999, limit: 5 });
    expect(part.content).toContain("2999\tline2998");
    expect(part.content).not.toContain("truncated");
  });

  it("文件不存在时给可行动错误", async () => {
    const out = await tool.invoke({ command: "view", path: "nope.txt" });
    expect(out.isError).toBe(true);
    expect(out.content).toContain("does not exist");
  });

  it("二进制文件拒绝查看", async () => {
    writeFileSync(join(dir, "bin.dat"), Buffer.from([0x00, 0x01, 0x02]));
    const out = await tool.invoke({ command: "view", path: "bin.dat" });
    expect(out.isError).toBe(true);
    expect(out.content).toContain("binary");
  });
});

describe("str_replace_editor · create", () => {
  it("创建新文件", async () => {
    const out = await tool.invoke({ command: "create", path: "new.ts", file_text: "export const x = 1;\n" });
    expect(out.isError).toBeFalsy();
    expect(readFileSync(join(dir, "new.ts"), "utf8")).toBe("export const x = 1;\n");
  });

  it("已存在：拒绝并指向 view + str_replace", async () => {
    writeFileSync(join(dir, "exists.txt"), "old", "utf8");
    const out = await tool.invoke({ command: "create", path: "exists.txt", file_text: "new" });
    expect(out.isError).toBe(true);
    expect(out.content).toContain("already exists");
    expect(out.content).toContain("str_replace");
  });

  it("父目录缺失：教模型先 mkdir -p", async () => {
    const out = await tool.invoke({ command: "create", path: "a/b/c.txt", file_text: "x" });
    expect(out.isError).toBe(true);
    expect(out.content).toContain("Parent directory does not exist");
    expect(out.content).toContain("mkdir -p");
  });
});

describe("str_replace_editor · str_replace", () => {
  const FILE = "code.ts";

  function setup(content: string) {
    writeFileSync(join(dir, FILE), content, "utf8");
  }

  it("唯一匹配替换成功；空 new_str 表示删除", async () => {
    setup("const a = 1;\nconst b = 2;\n");
    await tool.invoke({ command: "view", path: FILE });
    const out = await tool.invoke({ command: "str_replace", path: FILE, old_str: "const b = 2;\n", new_str: "const b = 20;\n" });
    expect(out.isError).toBeFalsy();
    expect(readFileSync(join(dir, FILE), "utf8")).toBe("const a = 1;\nconst b = 20;\n");

    const del = await tool.invoke({ command: "str_replace", path: FILE, old_str: "const a = 1;\n", new_str: "" });
    expect(del.isError).toBeFalsy();
    expect(readFileSync(join(dir, FILE), "utf8")).toBe("const b = 20;\n");
  });

  it("零匹配：强调 exact/whitespace，文件未被修改", async () => {
    setup("const a = 1;\n");
    await tool.invoke({ command: "view", path: FILE });
    const out = await tool.invoke({ command: "str_replace", path: FILE, old_str: "const  a = 1;", new_str: "x" });
    expect(out.isError).toBe(true);
    expect(out.content).toContain("did not appear verbatim");
    expect(out.content).toContain("exactly");
    expect(readFileSync(join(dir, FILE), "utf8")).toBe("const a = 1;\n");
  });

  it("多匹配：列出行号并要求补上下文", async () => {
    setup("todo: one\ncode\ntodo: two\n");
    await tool.invoke({ command: "view", path: FILE });
    const out = await tool.invoke({ command: "str_replace", path: FILE, old_str: "todo:", new_str: "done:" });
    expect(out.isError).toBe(true);
    expect(out.content).toContain("appears 2 times");
    expect(out.content).toContain("lines [1, 3]");
    expect(readFileSync(join(dir, FILE), "utf8")).toBe("todo: one\ncode\ntodo: two\n");
  });

  it("view-before-edit 防呆：没 view 过拒绝编辑", async () => {
    setup("hello\n");
    const out = await tool.invoke({ command: "str_replace", path: FILE, old_str: "hello", new_str: "world" });
    expect(out.isError).toBe(true);
    expect(out.content).toContain("has not been viewed");
  });

  it("old_str == new_str 与空 old_str 拒绝", async () => {
    setup("hello\n");
    await tool.invoke({ command: "view", path: FILE });
    const same = await tool.invoke({ command: "str_replace", path: FILE, old_str: "hello", new_str: "hello" });
    expect(same.content).toContain("identical");
    const empty = await tool.invoke({ command: "str_replace", path: FILE, old_str: "", new_str: "x" });
    expect(empty.content).toContain("empty");
  });
});

describe("str_replace_editor · 路径与参数", () => {
  it("相对路径基于 cwd 解析，绝对路径直用", async () => {
    mkdirSync(join(dir, "sub"));
    writeFileSync(join(dir, "sub", "f.txt"), "rel\n", "utf8");
    const rel = await tool.invoke({ command: "view", path: "sub/f.txt" });
    expect(rel.content).toContain("rel");
    const abs = await tool.invoke({ command: "view", path: join(dir, "sub", "f.txt") });
    expect(abs.content).toContain("rel");
  });

  it("反馈文案遵循 displayToolPath 契约：cwd 内输出相对路径，cwd 外输出绝对路径", async () => {
    const created = await tool.invoke({ command: "create", path: "sub-new.ts", file_text: "const x = 1;\n" });
    expect(created.isError).toBeFalsy();
    expect(created.content).toBe("File created successfully at: sub-new.ts");

    await tool.invoke({ command: "view", path: join(dir, "sub-new.ts") });
    const replaced = await tool.invoke({
      command: "str_replace",
      path: join(dir, "sub-new.ts"),
      old_str: "const x = 1;",
      new_str: "const x = 2;",
    });
    expect(replaced.content).toBe("Replaced 1 occurrence in sub-new.ts.");

    const missingParent = await tool.invoke({ command: "create", path: "nested/dir/a.ts", file_text: "x" });
    expect(missingParent.isError).toBe(true);
    expect(missingParent.content).toContain("Parent directory does not exist: nested/dir.");
    // mkdir -p 面向长驻 bash（可能已 cd 离会话 cwd），保留绝对路径避免建错位置
    expect(missingParent.content).toContain(`mkdir -p ${join(dir, "nested", "dir")}`);

    const outside = mkdtempSync(join(tmpdir(), "mo-edit-out-"));
    try {
      const outFile = join(outside, "ext.ts");
      const extCreate = await tool.invoke({ command: "create", path: outFile, file_text: "hello\n" });
      expect(extCreate.isError).toBeFalsy();
      expect(extCreate.content).toBe(`File created successfully at: ${outFile}`);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("未知 command 与缺 path 给 usage 错误", async () => {
    const bad = await tool.invoke({ command: "delete", path: "x" });
    expect(bad.isError).toBe(true);
    expect(bad.content).toContain("unknown command");
    const noPath = await tool.invoke({ command: "view" });
    expect(noPath.isError).toBe(true);
    expect(noPath.content).toContain("path");
  });
});
