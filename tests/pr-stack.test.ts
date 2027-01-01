/**
 * Stacked PR 拓扑解析、Verifier SHA 校验与自下而上合入规划单测（scripts/pr-stack.mjs）。
 */
import { describe, expect, it } from "vitest";
import {
  buildPRStacks,
  evaluatePRReadiness,
  formatGhError,
  parseVerifierVerdict,
  planBottomUpMerge,
  resolveGhBin,
  summarizeChecks,
} from "../scripts/pr-stack.mjs";

const SHA_A = "aaaaaaa111111122222223333333444444455555";
const SHA_B = "bbbbbbb111111122222223333333444444455555";
const SHA_C = "ccccccc111111122222223333333444444455555";

function makePR(overrides: Record<string, unknown>) {
  return {
    number: 1,
    title: "feat(demo): sample",
    isDraft: false,
    baseRefName: "main",
    headRefName: "feat/a",
    headRefOid: SHA_A,
    mergeable: "MERGEABLE",
    reviewDecision: "",
    body: `<!-- mo-verifier: PASS sha=${SHA_A} -->`,
    comments: [],
    statusCheckRollup: [
      { name: "Typecheck & Tests (Ubuntu)", status: "COMPLETED", conclusion: "SUCCESS" },
    ],
    ...overrides,
  };
}

describe("parseVerifierVerdict", () => {
  it("以最新一条凭证为准，且严格校验 HEAD SHA 匹配", () => {
    const texts = [
      `<!-- mo-verifier: FAIL sha=${SHA_A} -->`,
      `<!-- mo-verifier: PASS sha=${SHA_A} -->`,
    ];
    expect(parseVerifierVerdict(texts, SHA_A)).toEqual({
      status: "FRESH",
      verdict: "PASS",
      recordedSha: SHA_A,
    });

    // 推送了新 commit（SHA_B）后，旧 SHA_A 的 PASS 自动失效为 STALE
    expect(parseVerifierVerdict(texts, SHA_B)).toEqual({
      status: "STALE",
      verdict: "PASS",
      recordedSha: SHA_A,
    });

    expect(parseVerifierVerdict(["plain PR description"], SHA_A)).toEqual({
      status: "MISSING",
      verdict: null,
      recordedSha: null,
    });
  });
});

describe("summarizeChecks", () => {
  it("默认将非阻断 macOS Seatbelt 失败记为 advisoryFailed，阻断主 CI 失败记为 failed", () => {
    const res = summarizeChecks([
      { name: "Typecheck & Tests (Ubuntu)", status: "COMPLETED", conclusion: "SUCCESS" },
      { name: "macOS Seatbelt Tests", status: "COMPLETED", conclusion: "CANCELLED" },
    ]);
    expect(res.passed).toEqual(["Typecheck & Tests (Ubuntu)"]);
    expect(res.failed).toEqual([]);
    expect(res.advisoryFailed).toEqual(["macOS Seatbelt Tests(CANCELLED)"]);

    // 显式开启 strictMacos 时将其升级为阻断失败
    const strict = summarizeChecks(
      [{ name: "macOS Seatbelt Tests", status: "COMPLETED", conclusion: "CANCELLED" }],
      { strictMacos: true },
    );
    expect(strict.failed).toEqual(["macOS Seatbelt Tests(CANCELLED)"]);
  });
});

describe("buildPRStacks", () => {
  it("从 main 向上构建线性与分叉 PR 栈，并识别孤儿 PR", () => {
    const prs = [
      makePR({ number: 10, baseRefName: "main", headRefName: "feat/base" }),
      makePR({ number: 11, baseRefName: "feat/base", headRefName: "feat/mid" }),
      makePR({ number: 12, baseRefName: "feat/mid", headRefName: "feat/top" }),
      makePR({ number: 20, baseRefName: "deleted-branch", headRefName: "feat/orphan" }),
    ];
    const { stacks, orphans } = buildPRStacks(prs, "main");
    expect(stacks).toHaveLength(1);
    expect(stacks[0]?.map((p) => p.number)).toEqual([10, 11, 12]);
    expect(orphans.map((p) => p.number)).toEqual([20]);
  });
});

describe("evaluatePRReadiness 与 planBottomUpMerge", () => {
  it("遵循自下而上规则：中间 PR 缺少新鲜 PASS 时立即截断，绝不越级合入顶层 PR", () => {
    const bottom = makePR({
      number: 1,
      baseRefName: "main",
      headRefName: "feat/step-1",
      headRefOid: SHA_A,
      body: `<!-- mo-verifier: PASS sha=${SHA_A} -->`,
    });
    const middle = makePR({
      number: 2,
      baseRefName: "feat/step-1",
      headRefName: "feat/step-2",
      headRefOid: SHA_B,
      // 只有过期 SHA_A 凭证，缺少 SHA_B 凭证
      body: `<!-- mo-verifier: PASS sha=${SHA_A} -->`,
    });
    const top = makePR({
      number: 3,
      baseRefName: "feat/step-2",
      headRefName: "feat/step-3",
      headRefOid: SHA_C,
      body: `<!-- mo-verifier: PASS sha=${SHA_C} -->`,
    });

    const plan = planBottomUpMerge([bottom, middle, top]);
    expect(plan.landable.map((x) => x.pr.number)).toEqual([1]);
    expect(plan.blockedAt?.pr.number).toBe(2);
    expect(plan.blockedAt?.evaluation.blockers.some((b) => b.includes("已过期"))).toBe(true);
    expect(plan.skippedAbove.map((x) => x.pr.number)).toEqual([3]);
  });

  it("PASS+NOTES 默认阻断，显式传 allowNotes 后放行", () => {
    const pr = makePR({
      body: `<!-- mo-verifier: PASS+NOTES sha=${SHA_A} -->`,
    });
    expect(evaluatePRReadiness(pr).ready).toBe(false);
    expect(evaluatePRReadiness(pr, { allowNotes: true }).ready).toBe(true);
  });

  it("Draft、冲突、CI 失败、Changes Requested 均阻断合入", () => {
    const bad = makePR({
      isDraft: true,
      mergeable: "CONFLICTING",
      reviewDecision: "CHANGES_REQUESTED",
      statusCheckRollup: [
        { name: "Typecheck & Tests (Ubuntu)", status: "COMPLETED", conclusion: "FAILURE" },
      ],
    });
    const ev = evaluatePRReadiness(bad);
    expect(ev.ready).toBe(false);
    expect(ev.blockers.length).toBeGreaterThanOrEqual(4);
  });
});

describe("resolveGhBin 与 formatGhError", () => {
  it("支持 GH_BIN 环境变量覆写，并将未安装/未登录错误转为清晰提示", () => {
    expect(resolveGhBin({})).toBe("gh");
    expect(resolveGhBin({ GH_BIN: " /opt/custom/gh " })).toBe("/opt/custom/gh");

    expect(formatGhError({ code: "ENOENT" }, "/opt/custom/gh")).toContain("未找到 GitHub CLI");
    expect(
      formatGhError({ stderr: "To get started with GitHub CLI, please run:  gh auth login" }),
    ).toContain("尚未登录");
  });
});
