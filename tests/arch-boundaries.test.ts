/**
 * 架构边界与内核隔离静态守卫单测（scripts/check-arch-boundaries.mjs）。
 */
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkArchitecture,
  checkSourceFile,
  classifySrcPath,
  resolveRelativeImport,
} from "../scripts/check-arch-boundaries.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "..");

describe("classifySrcPath 与 resolveRelativeImport", () => {
  it("正确归类顶层文件与子目录文件", () => {
    expect(classifySrcPath("src/core/loop.ts")).toEqual({
      layer: "core",
      canonical: "core/loop.ts",
    });
    expect(classifySrcPath("src/cli.ts")).toEqual({
      layer: "cli",
      canonical: "cli.ts",
    });
    expect(classifySrcPath("tests/loop.test.ts")).toBeNull();
  });

  it("解析相对路径并归一化 .js 到 .ts，忽略第三方包名", () => {
    expect(resolveRelativeImport("src/core/loop.ts", "../provider/types.ts")).toBe(
      "src/provider/types.ts",
    );
    expect(resolveRelativeImport("src/core/loop.ts", "../provider/anthropic.js")).toBe(
      "src/provider/anthropic.ts",
    );
    expect(resolveRelativeImport("src/core/loop.ts", "node:fs")).toBeNull();
  });
});

describe("checkSourceFile 跨层依赖与内核输出拦截", () => {
  it("拦截 core 依赖具体 provider、render 或具体工具，并给出自愈修复指引", () => {
    const code = `
      import { AnthropicProvider } from "../provider/anthropic.ts";
      import { CliRenderer } from "../render/cli.ts";
      import { bashTool } from "../tools/bash.ts";
      export { AnthropicProvider, CliRenderer, bashTool };
    `;
    const violations = checkSourceFile("src/core/loop.ts", code);
    expect(violations).toHaveLength(3);
    for (const v of violations) {
      expect(v.rule).toBe("layer-boundary");
      expect(v.why).toContain("ADR");
      expect(v.fix.length).toBeGreaterThan(10);
    }
  });

  it("拦截动态 import() 与 export ... from 绕过", () => {
    const code = `
      export * from "../core/loop.ts";
      async function bad() {
        return await import("../tools/bash.ts");
      }
      void bad;
    `;
    const violations = checkSourceFile("src/render/tui.ts", code);
    expect(violations).toHaveLength(2);
    expect(violations.every((v) => v.rule === "layer-boundary")).toBe(true);
  });

  it("不误报注释或字符串字面量里的 import 文本", () => {
    const code = `
      // import { x } from "../render/cli.ts";
      const doc = 'import { y } from "../provider/anthropic.ts"; console.log("hi")';
      export { doc };
    `;
    expect(checkSourceFile("src/core/loop.ts", code)).toEqual([]);
  });

  it("拦截 src/core 中的 console.log 与 process.stdout.write，但放行 event-log.ts 的 console.error 兜底", () => {
    const badCore = `
      export function run() {
        console.log("debug");
        console.error("err");
        process.stdout.write("raw");
        process.stderr.write("raw err");
      }
    `;
    const violations = checkSourceFile("src/core/loop.ts", badCore);
    expect(violations).toHaveLength(4);
    expect(violations.every((v) => v.rule === "core-no-direct-stdio")).toBe(true);

    const allowedFallback = `
      export function emit() {
        console.error("[mo] subscriber error");
      }
    `;
    expect(checkSourceFile("src/core/event-log.ts", allowedFallback)).toEqual([]);
  });

  it("拦截 permissions 依赖具体工具（放行 tools/path.ts 统一路径契约）", () => {
    const code = `
      import { resolveToolPath } from "../tools/path.ts";
      import { bashTool } from "../tools/bash.ts";
      void resolveToolPath;
      void bashTool;
    `;
    const violations = checkSourceFile("src/permissions/policy.ts", code);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.message).toContain("tools/bash.ts");
  });

  it("放行 render 依赖纯交付分类契约 core/delivery.ts，但阻断其他 core 运行时模块", () => {
    const code = `
      import { classifyTerminalAssistant } from "../core/delivery.ts";
      import { runTurn } from "../core/loop.ts";
      void classifyTerminalAssistant;
      void runTurn;
    `;
    const violations = checkSourceFile("src/render/delivery-format.ts", code);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.message).toContain("core/loop.ts");
  });
});

describe("checkArchitecture 真实仓库基线", () => {
  it("当前 src/ 全量代码零违规通过架构边界守卫", () => {
    const result = checkArchitecture(REPO_ROOT);
    expect(result.checkedFiles).toBeGreaterThan(30);
    expect(result.violations).toEqual([]);
    expect(result.ok).toBe(true);
  });
});
