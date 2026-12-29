/**
 * 仓库卫生与提交规范校验单测（scripts/check-repo-hygiene.mjs）。
 */
import { describe, expect, it } from "vitest";
import {
  findLocalAbsolutePaths,
  isForbiddenTrackedPath,
  validateCommitHeader,
  validateCommitMessage,
} from "../scripts/check-repo-hygiene.mjs";

describe("validateCommitHeader", () => {
  it("放行合法的英文 Conventional Commit（含多 scope、无 scope、breaking、Revert）", () => {
    const valid = [
      "feat(ci): add GitHub Actions workflow",
      "fix(tools,permissions): align path resolution",
      "docs: reposition mo to product-grade codeagent",
      "refactor(core/loop)!: simplify turn boundary",
      'Revert "feat(ci): add GitHub Actions workflow"',
    ];
    for (const h of valid) {
      expect(validateCommitHeader(h)).toEqual([]);
    }
  });

  it("拒绝缺前缀、未知 type、空标题或含中文的标题", () => {
    expect(validateCommitHeader("")).not.toEqual([]);
    expect(validateCommitHeader("update readme")).not.toEqual([]);
    expect(validateCommitHeader("wip(ci): try something")).not.toEqual([]);
    expect(validateCommitHeader("feat(ci): 添加流水线")).not.toEqual([]);
    expect(validateCommitHeader("docs(中文): add doc")).not.toEqual([]);
  });
});

describe("validateCommitMessage", () => {
  it("放行英文多行正文，拒绝正文含中文", () => {
    expect(
      validateCommitMessage("chore(ci): add workflow\n\n- add Ubuntu and macOS test jobs\n- add gitleaks check\n"),
    ).toEqual([]);

    const errs = validateCommitMessage("chore(ci): add workflow\n\n补充中文说明");
    expect(errs.some((e) => e.includes("body must be in English"))).toBe(true);
  });
});

describe("isForbiddenTrackedPath", () => {
  it("拦截 traces/ 与真实 .env，放行 .env.example 与普通文件", () => {
    expect(isForbiddenTrackedPath("traces/session.jsonl")).toBe(true);
    expect(isForbiddenTrackedPath("traces")).toBe(true);
    expect(isForbiddenTrackedPath(".env")).toBe(true);
    expect(isForbiddenTrackedPath(".env.local")).toBe(true);
    expect(isForbiddenTrackedPath(".env.production")).toBe(true);

    expect(isForbiddenTrackedPath(".env.example")).toBe(false);
    expect(isForbiddenTrackedPath("docs/eval/runs/20261229.json")).toBe(false);
    expect(isForbiddenTrackedPath("src/env.ts")).toBe(false);
  });
});

describe("findLocalAbsolutePaths", () => {
  it("检出嵌套 JSON 中的 macOS / Linux / Windows 用户目录绝对路径", () => {
    const sample = {
      ok: "traces/20261229-demo.jsonl",
      tasks: [
        { trace: "/Users/alice/mo/traces/a.jsonl" },
        { workDir: "/home/bob/work/t1" },
        { log: "C:\\Users\\carol\\mo\\out.log" },
      ],
    };
    const hits = findLocalAbsolutePaths(sample);
    expect(hits).toEqual([
      { path: "$.tasks[0].trace", match: "/Users/alice" },
      { path: "$.tasks[1].workDir", match: "/home/bob" },
      { path: "$.tasks[2].log", match: "C:\\Users\\carol" },
    ]);
  });

  it("相对路径与 /tmp 路径不误报", () => {
    const clean = {
      tasks: [{ trace: "traces/a.jsonl", workDir: "/tmp/mo-eval-123" }],
    };
    expect(findLocalAbsolutePaths(clean)).toEqual([]);
  });
});
