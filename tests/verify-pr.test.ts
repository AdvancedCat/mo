/**
 * 独立 Verifier 验证器单测（scripts/verify-pr.mjs）。
 */
import { describe, expect, it } from "vitest";
import {
  computeVerdict,
  formatMarkdownReport,
  parseDiffNumstat,
  parseVitestSummary,
} from "../scripts/verify-pr.mjs";

describe("parseVitestSummary", () => {
  it("从含 ANSI 颜色码的输出中准确提取 Test Files 与 Tests 汇总行", () => {
    const sample = [
      "\x1b[2m Test Files \x1b[22m \x1b[1m\x1b[32m34 passed\x1b[39m\x1b[22m \x1b[90m(34)\x1b[39m",
      "\x1b[2m      Tests \x1b[22m \x1b[1m\x1b[32m436 passed\x1b[39m\x1b[22m \x1b[90m(436)\x1b[39m",
    ].join("\n");
    expect(parseVitestSummary(sample)).toEqual({
      testFilesLine: "Test Files  34 passed (34)",
      testsLine: "Tests  436 passed (436)",
    });
  });
});

describe("parseDiffNumstat", () => {
  it("统计文件数、增删行与 src/core 触及文件，并忽略二进制文件的 - 计数", () => {
    const sample = [
      "12\t3\tsrc/core/loop.ts",
      "45\t10\ttests/loop.test.ts",
      "-\t-\tdocs/assets/demo.png",
    ].join("\n");
    expect(parseDiffNumstat(sample)).toEqual({
      files: 3,
      insertions: 57,
      deletions: 13,
      coreFiles: ["src/core/loop.ts"],
      changedPaths: ["src/core/loop.ts", "tests/loop.test.ts", "docs/assets/demo.png"],
    });
  });
});

describe("computeVerdict 三态裁决与防过期凭证约束", () => {
  const allPass = [
    { id: "typecheck", status: "pass" as const, required: true, summary: "ok" },
    { id: "tests", status: "pass" as const, required: true, summary: "ok" },
  ];
  const smallScope = { files: 3, insertions: 80, deletions: 10, coreFiles: [], loopLines: 220 };

  it("干净工作区且全绿窄 PR 返回 PASS 且可颁发凭证", () => {
    expect(
      computeVerdict({ checks: allPass, scope: smallScope, dirtyWorktree: false }),
    ).toEqual({
      verdict: "PASS",
      notes: [],
      certifiable: true,
    });
  });

  it("工作区未提交改动降级为 PASS+NOTES 且禁止颁发凭证", () => {
    const res = computeVerdict({ checks: allPass, scope: smallScope, dirtyWorktree: true });
    expect(res.verdict).toBe("PASS+NOTES");
    expect(res.certifiable).toBe(false);
    expect(res.notes[0]).toContain("未提交改动");
  });

  it("超大改动或触及 src/core 降级为 PASS+NOTES 并给出明确提示", () => {
    const bigScope = {
      files: 20,
      insertions: 500,
      deletions: 100,
      coreFiles: ["src/core/loop.ts"],
      loopLines: 320,
    };
    const res = computeVerdict({ checks: allPass, scope: bigScope, dirtyWorktree: false });
    expect(res.verdict).toBe("PASS+NOTES");
    expect(res.certifiable).toBe(true);
    expect(res.notes).toHaveLength(4);
  });

  it("跳过必检项返回 INCOMPLETE 且不颁发凭证；必检项失败返回 FAIL", () => {
    const skipped = computeVerdict({
      checks: [
        { id: "typecheck", status: "pass", required: true, summary: "ok" },
        { id: "tests", status: "skip", required: true, summary: "skipped" },
      ],
      scope: smallScope,
      dirtyWorktree: false,
    });
    expect(skipped.verdict).toBe("INCOMPLETE");
    expect(skipped.certifiable).toBe(false);

    const failed = computeVerdict({
      checks: [
        { id: "typecheck", status: "fail", required: true, summary: "TS2322" },
        { id: "tests", status: "pass", required: true, summary: "ok" },
      ],
      scope: smallScope,
      dirtyWorktree: false,
    });
    expect(failed.verdict).toBe("FAIL");
    expect(failed.certifiable).toBe(false);
  });
});

describe("formatMarkdownReport", () => {
  it("可认证 PASS 报告嵌入绑定 HEAD SHA 的机器可读凭证标记", () => {
    const md = formatMarkdownReport({
      verdict: "PASS",
      certifiable: true,
      headSha: "abcdef1234567890abcdef1234567890abcdef12",
      baseRef: "main",
      branch: "feat/demo",
      dirtyWorktree: false,
      scope: { files: 2, insertions: 30, deletions: 5, coreFiles: [], changedPaths: [], loopLines: 250 },
      checks: [
        {
          id: "typecheck",
          label: "Typecheck",
          command: "tsc --noEmit",
          required: true,
          status: "pass",
          exitCode: 0,
          summary: "0 errors",
        },
      ],
      notes: [],
    });
    expect(md).toContain("<!-- mo-verifier: PASS sha=abcdef1234567890abcdef1234567890abcdef12 -->");
    expect(md).toContain("### Independent Verifier Verdict: **PASS**");
  });

  it("未认证报告绝不输出可合入的 PASS 标记", () => {
    const md = formatMarkdownReport({
      verdict: "PASS+NOTES",
      certifiable: false,
      headSha: "abcdef1234567890",
      baseRef: "main",
      branch: "feat/demo",
      dirtyWorktree: true,
      scope: { files: 1, insertions: 5, deletions: 0, coreFiles: [], changedPaths: [], loopLines: 250 },
      checks: [],
      notes: ["工作区存在未提交改动"],
    });
    expect(md).not.toContain("<!-- mo-verifier:");
  });
});
