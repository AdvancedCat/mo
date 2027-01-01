#!/usr/bin/env node
/**
 * 独立 Verifier 确定性验证器（本地、子 Agent 与 PR 证据生成共用单一实现）。
 *
 * 严格遵循：
 * 1. 验证三律：只认进程退出码与完整 Tests 行，不看截断尾巴；
 * 2. Green CI ≠ Done：除 typecheck / arch / hygiene / vitest 外，额外校验真实 CLI 入口行为与窄 PR 边界；
 * 3. SHA 绑定防过期：在 Markdown 证据中嵌入 `<!-- mo-verifier: VERDICT sha=<headSha> -->`，
 *    供 pr-stack shipping 校验“当前 HEAD 是否已通过完整验证”。
 *
 * 用法：
 *   node scripts/verify-pr.mjs                      # 默认对比 main，输出可读报告
 *   node scripts/verify-pr.mjs --base main --markdown  # 输出可直接粘贴到 PR 正文/评论的证据块
 *   node scripts/verify-pr.mjs --json               # 输出结构化 JSON
 *   node scripts/verify-pr.mjs --skip-tests         # 仅快速复查静态/冒烟（不颁发可合入凭证）
 */
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** 窄 PR 建议阈值：超过时降级为 PASS+NOTES，提醒评估拆分 Stacked PR */
export const NARROW_PR_THRESHOLDS = {
  maxChangedFiles: 15,
  maxChangedLines: 450,
  coreLoopLineTripwire: 300,
};

/**
 * 从 vitest 标准输出中提取 Test Files 与 Tests 汇总行（剥离 ANSI 转义序列）。
 * @param {string} output
 * @returns {{ testFilesLine: string | null; testsLine: string | null }}
 */
export function parseVitestSummary(output) {
  const clean = output.replace(/\x1b\[[0-9;]*m/g, "");
  const lines = clean.split(/\r?\n/).map((l) => l.trim());
  let testFilesLine = null;
  let testsLine = null;
  for (const line of lines) {
    if (/^Test Files\s+/.test(line)) testFilesLine = line;
    if (/^Tests\s+/.test(line)) testsLine = line;
  }
  return { testFilesLine, testsLine };
}

/**
 * 解析 `git diff --numstat` 输出，统计变动文件数、增删行与 src/core 触及情况。
 * @param {string} numstatText
 * @returns {{ files: number; insertions: number; deletions: number; coreFiles: string[]; changedPaths: string[] }}
 */
export function parseDiffNumstat(numstatText) {
  const changedPaths = [];
  const coreFiles = [];
  let insertions = 0;
  let deletions = 0;

  for (const rawLine of numstatText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const [insStr, delStr, filePath] = parts;
    const ins = insStr === "-" ? 0 : Number.parseInt(insStr, 10) || 0;
    const del = delStr === "-" ? 0 : Number.parseInt(delStr, 10) || 0;
    insertions += ins;
    deletions += del;
    changedPaths.push(filePath);
    if (filePath.startsWith("src/core/")) {
      coreFiles.push(filePath);
    }
  }

  return {
    files: changedPaths.length,
    insertions,
    deletions,
    coreFiles,
    changedPaths,
  };
}

/**
 * 根据各项检查结果与范围观测，计算三态裁决与注意事项。
 * @param {{
 *   checks: Array<{ id: string; status: "pass" | "fail" | "skip"; required: boolean; summary: string }>;
 *   scope: { files: number; insertions: number; deletions: number; coreFiles: string[]; loopLines: number };
 *   dirtyWorktree: boolean;
 * }} input
 * @returns {{ verdict: "PASS" | "PASS+NOTES" | "FAIL" | "INCOMPLETE"; notes: string[]; certifiable: boolean }}
 */
export function computeVerdict({ checks, scope, dirtyWorktree }) {
  const notes = [];
  const failedRequired = checks.filter((c) => c.required && c.status === "fail");
  const skippedRequired = checks.filter((c) => c.required && c.status === "skip");

  if (failedRequired.length > 0) {
    return {
      verdict: "FAIL",
      notes: failedRequired.map((c) => `硬门禁失败：${c.id}（${c.summary}）`),
      certifiable: false,
    };
  }

  if (skippedRequired.length > 0) {
    return {
      verdict: "INCOMPLETE",
      notes: [
        `跳过必检项：${skippedRequired.map((c) => c.id).join(", ")}（不颁发可合入凭证）`,
      ],
      certifiable: false,
    };
  }

  if (dirtyWorktree) {
    notes.push("工作区存在未提交改动：当前验证结果尚未绑定到干净 commit，提交后请重跑验证");
  }

  const totalLines = scope.insertions + scope.deletions;
  if (scope.files > NARROW_PR_THRESHOLDS.maxChangedFiles) {
    notes.push(
      `变更文件数 ${scope.files} 超过窄 PR 建议值（${NARROW_PR_THRESHOLDS.maxChangedFiles}），建议评估是否拆分为 Stacked PRs`,
    );
  }
  if (totalLines > NARROW_PR_THRESHOLDS.maxChangedLines) {
    notes.push(
      `净变更行数 ${totalLines}（+${scope.insertions}/-${scope.deletions}）超过窄 PR 建议值（${NARROW_PR_THRESHOLDS.maxChangedLines}），建议确认范围守恒`,
    );
  }
  if (scope.coreFiles.length > 0) {
    notes.push(`改动触及内核层（${scope.coreFiles.join(", ")}），请重点核对 ADR-0005 边界`);
  }
  if (scope.loopLines > NARROW_PR_THRESHOLDS.coreLoopLineTripwire) {
    notes.push(
      `src/core/loop.ts 当前 ${scope.loopLines} 行（超过 ${NARROW_PR_THRESHOLDS.coreLoopLineTripwire} 行警示线），如属刻意增长请在 retro/PR 中说明`,
    );
  }

  return {
    verdict: notes.length > 0 ? "PASS+NOTES" : "PASS",
    notes,
    certifiable: !dirtyWorktree,
  };
}

/**
 * 渲染可粘贴进 PR 正文或独立 Verifier 评论的 Markdown 证据块。
 * 当 certifiable=true 时嵌入机器可读标记，供 pr-stack shipping 校验 HEAD SHA。
 * @param {{
 *   verdict: "PASS" | "PASS+NOTES" | "FAIL" | "INCOMPLETE";
 *   certifiable: boolean;
 *   headSha: string;
 *   baseRef: string;
 *   branch: string;
 *   checks: Array<{ id: string; label: string; command: string; status: string; exitCode: number | null; summary: string }>;
 *   scope: { files: number; insertions: number; deletions: number; coreFiles: string[]; loopLines: number };
 *   notes: string[];
 * }} report
 * @returns {string}
 */
export function formatMarkdownReport(report) {
  const shortSha = report.headSha.slice(0, 12);
  const lines = [];
  if (report.certifiable && (report.verdict === "PASS" || report.verdict === "PASS+NOTES")) {
    lines.push(`<!-- mo-verifier: ${report.verdict} sha=${report.headSha} -->`);
  } else if (report.verdict === "FAIL") {
    lines.push(`<!-- mo-verifier: FAIL sha=${report.headSha} -->`);
  }
  lines.push(`### Independent Verifier Verdict: **${report.verdict}**`);
  lines.push("");
  lines.push(
    `- **Branch / HEAD**: \`${report.branch}\` @ \`${shortSha}\` (base: \`${report.baseRef}\`)`,
  );
  lines.push(
    `- **Diff Scope**: ${report.scope.files} files, +${report.scope.insertions} / -${report.scope.deletions} lines (\`src/core/loop.ts\`: ${report.scope.loopLines} lines)`,
  );
  lines.push("");
  lines.push("| Check | Status | Exit | Evidence |");
  lines.push("|---|---|---|---|");
  for (const c of report.checks) {
    const icon = c.status === "pass" ? "PASS" : c.status === "fail" ? "FAIL" : "SKIP";
    const exitStr = c.exitCode === null ? "-" : String(c.exitCode);
    lines.push(`| ${c.label} | ${icon} | ${exitStr} | ${c.summary.replace(/\|/g, "\\|")} |`);
  }
  if (report.notes.length > 0) {
    lines.push("");
    lines.push("#### Notes");
    for (const n of report.notes) {
      lines.push(`- ${n}`);
    }
  }
  return lines.join("\n");
}

function runSubprocess(cmd, args, cwd) {
  const res = spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
  });
  return {
    status: res.status ?? 1,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
    error: res.error ? res.error.message : null,
  };
}

function gitText(args, cwd) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function runCliSmoke(repoRoot) {
  const cases = [
    {
      name: "--help",
      args: ["bin/mo.js", "--help"],
      expectZero: true,
      expectMatch: /用法：|mo —/,
    },
    {
      name: "unknown-flag fail-fast",
      args: ["bin/mo.js", "--unknown-flag-verifier-smoke"],
      expectZero: false,
      expectMatch: /未知参数/,
    },
    {
      name: "missing --resume value fail-fast",
      args: ["bin/mo.js", "--resume"],
      expectZero: false,
      expectMatch: /需要一个参数值/,
    },
  ];

  const failures = [];
  for (const tc of cases) {
    const r = runSubprocess(process.execPath, tc.args, repoRoot);
    const combined = `${r.stdout}\n${r.stderr}`;
    const okExit = tc.expectZero ? r.status === 0 : r.status !== 0;
    const okText = tc.expectMatch.test(combined);
    if (!okExit || !okText) {
      failures.push(`${tc.name}(exit=${r.status})`);
    }
  }
  return {
    ok: failures.length === 0,
    exitCode: failures.length === 0 ? 0 : 1,
    summary:
      failures.length === 0
        ? `3/3 CLI smoke checks passed (--help, unknown-flag, missing-value)`
        : `failed: ${failures.join(", ")}`,
  };
}

/**
 * 执行完整 PR 验证并返回结构化报告。
 * @param {string} repoRoot
 * @param {{ baseRef?: string; skipTests?: boolean }} [opts]
 */
export function runVerification(repoRoot, opts = {}) {
  const baseRef = opts.baseRef ?? "main";
  const skipTests = Boolean(opts.skipTests);

  const headSha = gitText(["rev-parse", "HEAD"], repoRoot);
  const branch = gitText(["rev-parse", "--abbrev-ref", "HEAD"], repoRoot);
  const dirtyWorktree = gitText(["status", "--porcelain"], repoRoot).length > 0;

  let diffNumstat = "";
  let commitRangeExists = false;
  try {
    const mergeBase = gitText(["merge-base", baseRef, "HEAD"], repoRoot);
    diffNumstat = gitText(["diff", "--numstat", mergeBase], repoRoot);
    commitRangeExists = mergeBase !== headSha;
  } catch {
    diffNumstat = gitText(["diff", "--numstat"], repoRoot);
  }
  const parsedScope = parseDiffNumstat(diffNumstat);
  const loopLines = readFileSync(resolve(repoRoot, "src/core/loop.ts"), "utf8")
    .split(/\r?\n/)
    .length;
  const scope = { ...parsedScope, loopLines };

  const checks = [];

  // 1. Typecheck
  const tscBin = resolve(repoRoot, "node_modules/.bin/tsc");
  const tscRes = runSubprocess(tscBin, ["--noEmit"], repoRoot);
  checks.push({
    id: "typecheck",
    label: "Typecheck (`tsc --noEmit`)",
    command: "tsc --noEmit",
    required: true,
    status: tscRes.status === 0 ? "pass" : "fail",
    exitCode: tscRes.status,
    summary:
      tscRes.status === 0
        ? "0 type errors"
        : (tscRes.stdout || tscRes.stderr).trim().split(/\r?\n/).slice(0, 2).join(" | "),
  });

  // 2. Architecture boundary guard
  const archRes = runSubprocess(
    process.execPath,
    ["scripts/check-arch-boundaries.mjs"],
    repoRoot,
  );
  checks.push({
    id: "arch",
    label: "Architecture Guard (`pnpm run arch`)",
    command: "node scripts/check-arch-boundaries.mjs",
    required: true,
    status: archRes.status === 0 ? "pass" : "fail",
    exitCode: archRes.status,
    summary:
      archRes.status === 0
        ? archRes.stdout.trim()
        : archRes.stderr.trim().split(/\r?\n/).slice(0, 2).join(" | "),
  });

  // 3. Repo hygiene
  const hygRes = runSubprocess(process.execPath, ["scripts/check-repo-hygiene.mjs"], repoRoot);
  checks.push({
    id: "hygiene",
    label: "Repo Hygiene (`pnpm run hygiene`)",
    command: "node scripts/check-repo-hygiene.mjs",
    required: true,
    status: hygRes.status === 0 ? "pass" : "fail",
    exitCode: hygRes.status,
    summary:
      hygRes.status === 0
        ? hygRes.stdout.trim()
        : hygRes.stderr.trim().split(/\r?\n/).slice(0, 2).join(" | "),
  });

  // 4. Commit message convention (only when HEAD has commits ahead of base)
  if (commitRangeExists) {
    const commitRes = runSubprocess(
      process.execPath,
      ["scripts/check-repo-hygiene.mjs", "--check-commits", `${baseRef}..HEAD`],
      repoRoot,
    );
    checks.push({
      id: "commits",
      label: `Commit Convention (\`${baseRef}..HEAD\`)`,
      command: `node scripts/check-repo-hygiene.mjs --check-commits ${baseRef}..HEAD`,
      required: true,
      status: commitRes.status === 0 ? "pass" : "fail",
      exitCode: commitRes.status,
      summary:
        commitRes.status === 0
          ? commitRes.stdout.trim()
          : commitRes.stderr.trim().split(/\r?\n/).slice(0, 2).join(" | "),
    });
  } else {
    checks.push({
      id: "commits",
      label: `Commit Convention (\`${baseRef}..HEAD\`)`,
      command: `node scripts/check-repo-hygiene.mjs --check-commits ${baseRef}..HEAD`,
      required: false,
      status: "pass",
      exitCode: 0,
      summary: `no new commits ahead of ${baseRef} yet`,
    });
  }

  // 5. Unit & integration tests
  if (skipTests) {
    checks.push({
      id: "tests",
      label: "Test Suite (`vitest run`)",
      command: "vitest run",
      required: true,
      status: "skip",
      exitCode: null,
      summary: "skipped via --skip-tests",
    });
  } else {
    const vitestBin = resolve(repoRoot, "node_modules/.bin/vitest");
    const testRes = runSubprocess(vitestBin, ["run"], repoRoot);
    const { testFilesLine, testsLine } = parseVitestSummary(
      `${testRes.stdout}\n${testRes.stderr}`,
    );
    const summaryParts = [testFilesLine, testsLine].filter(Boolean);
    checks.push({
      id: "tests",
      label: "Test Suite (`vitest run`)",
      command: "vitest run",
      required: true,
      status: testRes.status === 0 ? "pass" : "fail",
      exitCode: testRes.status,
      summary:
        summaryParts.length > 0
          ? summaryParts.join(" ; ")
          : `vitest exited with code ${testRes.status}`,
    });
  }

  // 6. Real CLI surface smoke
  const smoke = runCliSmoke(repoRoot);
  checks.push({
    id: "cli-smoke",
    label: "CLI Surface Smoke (`bin/mo.js`)",
    command: "node bin/mo.js --help + fail-fast args",
    required: true,
    status: smoke.ok ? "pass" : "fail",
    exitCode: smoke.exitCode,
    summary: smoke.summary,
  });

  const { verdict, notes, certifiable } = computeVerdict({
    checks,
    scope,
    dirtyWorktree,
  });

  return {
    verdict,
    certifiable,
    headSha,
    baseRef,
    branch,
    dirtyWorktree,
    scope,
    checks,
    notes,
  };
}

function main() {
  const args = process.argv.slice(2);
  if (args[0] === "--") args.shift();
  let baseRef = "main";
  let jsonMode = false;
  let markdownMode = false;
  let skipTests = false;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--json") jsonMode = true;
    else if (a === "--markdown") markdownMode = true;
    else if (a === "--skip-tests") skipTests = true;
    else if (a === "--base") {
      baseRef = args[++i];
      if (!baseRef) {
        console.error("Missing value for --base");
        process.exit(2);
      }
    } else {
      console.error(
        `Usage: node scripts/verify-pr.mjs [--base <ref>] [--json] [--markdown] [--skip-tests]`,
      );
      process.exit(2);
    }
  }

  const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
  const report = runVerification(repoRoot, { baseRef, skipTests });

  if (jsonMode) {
    console.log(JSON.stringify(report, null, 2));
  } else if (markdownMode) {
    console.log(formatMarkdownReport(report));
  } else {
    console.log(formatMarkdownReport(report));
  }

  const ok = report.verdict === "PASS" || report.verdict === "PASS+NOTES";
  process.exit(ok ? 0 : 1);
}

const isMain =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  main();
}
