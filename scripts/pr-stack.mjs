#!/usr/bin/env node
/**
 * Stacked PR 栈观测、PR 托管诊断（babysit）与自下而上合入（shipping）引擎。
 *
 * 规则与边界：
 * - 单一实现：babysit 诊断与 shipping 门禁共用同一套 evaluatePRReadiness 判定逻辑（验证三律 #3）；
 * - Green CI ≠ Done：必须持有匹配当前 HEAD SHA 的独立 Verifier 凭证（`<!-- mo-verifier: PASS sha=... -->`）；
 * - Bottom-Up Merging：从栈底（base === main）向上扫描，遇到第一个未通过门禁的 PR 即停止，绝不越级合入；
 * - 默认 dry-run：只有显式传入 `--execute` 才会调用 `gh pr merge`。
 *
 * 用法：
 *   node scripts/pr-stack.mjs status [--base main] [--json]
 *   node scripts/pr-stack.mjs babysit [--pr <number>] [--json]
 *   node scripts/pr-stack.mjs ship [--pr <rootNumber>] [--method squash|merge|rebase] [--allow-notes] [--execute]
 */
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const VERIFIER_MARKER_RE =
  /<!--\s*mo-verifier:\s*(PASS\+NOTES|PASS|FAIL)\s+sha=([0-9a-fA-F]{7,40})\s*-->/g;

/** 与 docs/decisions/2026-12-29-github-ci-pipeline.md 对齐：非强制 macOS Seatbelt job 默认仅告警不阻断 */
const DEFAULT_NON_BLOCKING_CHECK_RE = /macos|seatbelt/i;

/**
 * 从 PR 正文及按时间升序排列的评论文本中解析最新的独立 Verifier 凭证，并校对 HEAD SHA。
 * @param {string[]} texts 按时间顺序排列的文本（通常为 [pr.body, ...comments]）
 * @param {string} expectedHeadSha 当前 PR 的 headRefOid
 * @returns {{
 *   status: "FRESH" | "STALE" | "MISSING";
 *   verdict: "PASS" | "PASS+NOTES" | "FAIL" | null;
 *   recordedSha: string | null;
 * }}
 */
export function parseVerifierVerdict(texts, expectedHeadSha) {
  let latest = null;
  for (const text of texts) {
    if (!text) continue;
    for (const m of text.matchAll(VERIFIER_MARKER_RE)) {
      latest = {
        verdict: /** @type {"PASS" | "PASS+NOTES" | "FAIL"} */ (m[1]),
        recordedSha: m[2].toLowerCase(),
      };
    }
  }
  if (!latest) {
    return { status: "MISSING", verdict: null, recordedSha: null };
  }
  const expected = (expectedHeadSha ?? "").toLowerCase();
  const matches =
    expected.length >= 7 &&
    (expected.startsWith(latest.recordedSha) || latest.recordedSha.startsWith(expected));
  return {
    status: matches ? "FRESH" : "STALE",
    verdict: latest.verdict,
    recordedSha: latest.recordedSha,
  };
}

/**
 * 汇总 GitHub statusCheckRollup 的通过、进行中与失败项。
 * @param {Array<Record<string, any>>} rollup
 * @param {{ strictMacos?: boolean }} [opts]
 * @returns {{
 *   passed: string[];
 *   pending: string[];
 *   failed: string[];
 *   advisoryFailed: string[];
 * }}
 */
export function summarizeChecks(rollup = [], opts = {}) {
  const passed = [];
  const pending = [];
  const failed = [];
  const advisoryFailed = [];
  const strictMacos = Boolean(opts.strictMacos);

  for (const item of rollup ?? []) {
    const name = item.name || item.context || "unnamed-check";
    const isNonBlocking = !strictMacos && DEFAULT_NON_BLOCKING_CHECK_RE.test(name);

    // CheckRun 形态（status + conclusion）
    if ("conclusion" in item || "status" in item) {
      const status = String(item.status ?? "").toUpperCase();
      const conclusion = String(item.conclusion ?? "").toUpperCase();
      if (status && status !== "COMPLETED") {
        if (!isNonBlocking) pending.push(name);
        continue;
      }
      if (["SUCCESS", "NEUTRAL", "SKIPPED"].includes(conclusion)) {
        passed.push(name);
      } else if (isNonBlocking) {
        advisoryFailed.push(`${name}(${conclusion || status || "UNKNOWN"})`);
      } else {
        failed.push(`${name}(${conclusion || status || "UNKNOWN"})`);
      }
      continue;
    }

    // StatusContext 形态（state）
    const state = String(item.state ?? "").toUpperCase();
    if (state === "SUCCESS") {
      passed.push(name);
    } else if (state === "PENDING" || state === "EXPECTED") {
      if (!isNonBlocking) pending.push(name);
    } else if (isNonBlocking) {
      advisoryFailed.push(`${name}(${state || "UNKNOWN"})`);
    } else {
      failed.push(`${name}(${state || "UNKNOWN"})`);
    }
  }

  return { passed, pending, failed, advisoryFailed };
}

/**
 * 根据 PR 的 baseRefName / headRefName 拓扑关系构建 Stacked PR 栈列表与孤儿 PR 列表。
 * @param {Array<{ number: number; baseRefName: string; headRefName: string; [k: string]: any }>} prs
 * @param {string} [defaultBranch]
 * @returns {{
 *   stacks: Array<Array<any>>;
 *   orphans: Array<any>;
 * }}
 */
export function buildPRStacks(prs, defaultBranch = "main") {
  const byBase = new Map();
  for (const pr of prs) {
    const list = byBase.get(pr.baseRefName) ?? [];
    list.push(pr);
    byBase.set(pr.baseRefName, list);
  }
  for (const list of byBase.values()) {
    list.sort((a, b) => a.number - b.number);
  }

  const visited = new Set();
  /** @type {Array<Array<any>>} */
  const stacks = [];

  /**
   * 深度优先将根到叶子的每条分支展开为一条从栈底到栈顶的线性序列。
   * @param {any} node
   * @param {Array<any>} prefix
   * @param {Set<number>} pathSet
   */
  const dfs = (node, prefix, pathSet) => {
    visited.add(node.number);
    const nextPrefix = [...prefix, node];
    const children = (byBase.get(node.headRefName) ?? []).filter(
      (c) => !pathSet.has(c.number),
    );
    if (children.length === 0) {
      stacks.push(nextPrefix);
      return;
    }
    const nextPathSet = new Set(pathSet);
    nextPathSet.add(node.number);
    for (const child of children) {
      dfs(child, nextPrefix, nextPathSet);
    }
  };

  const roots = byBase.get(defaultBranch) ?? [];
  for (const root of roots) {
    dfs(root, [], new Set([root.number]));
  }

  const orphans = prs
    .filter((pr) => !visited.has(pr.number))
    .sort((a, b) => a.number - b.number);

  return { stacks, orphans };
}

/**
 * 评估单个 PR 是否达到可合入门禁（babysit 与 shipping 共用单一实现）。
 * @param {{
 *   number: number;
 *   title?: string;
 *   isDraft?: boolean;
 *   mergeable?: string;
 *   reviewDecision?: string;
 *   headRefOid?: string;
 *   body?: string;
 *   comments?: Array<{ body?: string }>;
 *   statusCheckRollup?: Array<Record<string, any>>;
 * }} pr
 * @param {{ allowNotes?: boolean; strictMacos?: boolean }} [opts]
 */
export function evaluatePRReadiness(pr, opts = {}) {
  const allowNotes = Boolean(opts.allowNotes);
  const blockers = [];
  const warnings = [];

  if (pr.isDraft) {
    blockers.push("PR 仍处于 Draft 状态（先标记 Ready for review）");
  }

  const mergeable = String(pr.mergeable ?? "").toUpperCase();
  if (mergeable === "CONFLICTING") {
    blockers.push("存在合并冲突（需先 rebase / 解冲突）");
  } else if (mergeable === "UNKNOWN") {
    warnings.push("GitHub 合并状态尚未计算完成（mergeable=UNKNOWN）");
  }

  if (String(pr.reviewDecision ?? "").toUpperCase() === "CHANGES_REQUESTED") {
    blockers.push("存在未解决的 Changes Requested 审阅意见");
  }

  const checks = summarizeChecks(pr.statusCheckRollup ?? [], {
    strictMacos: opts.strictMacos,
  });
  if (checks.failed.length > 0) {
    blockers.push(`CI 门禁失败：${checks.failed.join(", ")}`);
  }
  if (checks.pending.length > 0) {
    blockers.push(`CI 门禁仍在运行：${checks.pending.join(", ")}`);
  }
  if (checks.advisoryFailed.length > 0) {
    warnings.push(`非阻断检查未通过：${checks.advisoryFailed.join(", ")}`);
  }

  const commentBodies = (pr.comments ?? []).map((c) => c.body ?? "");
  const verifier = parseVerifierVerdict([pr.body ?? "", ...commentBodies], pr.headRefOid ?? "");

  if (verifier.status === "MISSING") {
    blockers.push("缺少独立 Verifier 凭证（请先运行 pnpm run verify -- --markdown 并附证据）");
  } else if (verifier.status === "STALE") {
    blockers.push(
      `Verifier 凭证已过期（记录 sha=${verifier.recordedSha}，当前 HEAD=${(pr.headRefOid ?? "").slice(0, 12)}，需重跑验证）`,
    );
  } else if (verifier.verdict === "FAIL") {
    blockers.push("独立 Verifier 裁决为 FAIL");
  } else if (verifier.verdict === "PASS+NOTES" && !allowNotes) {
    blockers.push(
      "独立 Verifier 裁决为 PASS+NOTES（人工核对 Notes 确认可接受后，加 --allow-notes 放行）",
    );
  } else if (verifier.verdict === "PASS+NOTES" && allowNotes) {
    warnings.push("已按 --allow-notes 放行 PASS+NOTES 凭证");
  }

  return {
    ready: blockers.length === 0,
    blockers,
    warnings,
    checks,
    verifier,
  };
}

/**
 * 自下而上合入规划（Bottom-Up Merging）：
 * 从栈底（索引 0）向上扫描，遇到第一个未就绪 PR 立即停止，返回连续可合入前缀与阻断位置。
 * @param {Array<any>} stackChain
 * @param {{ allowNotes?: boolean; strictMacos?: boolean }} [opts]
 */
export function planBottomUpMerge(stackChain, opts = {}) {
  const landable = [];
  let blockedAt = null;
  const skippedAbove = [];

  for (let i = 0; i < stackChain.length; i++) {
    const pr = stackChain[i];
    const evalRes = evaluatePRReadiness(pr, opts);
    if (!blockedAt && evalRes.ready) {
      landable.push({ pr, evaluation: evalRes });
    } else if (!blockedAt) {
      blockedAt = { pr, evaluation: evalRes };
    } else {
      skippedAbove.push({ pr, evaluation: evalRes });
    }
  }

  return { landable, blockedAt, skippedAbove };
}

/**
 * 解析 GitHub CLI 可执行路径，支持通过 GH_BIN 环境变量覆写。
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
export function resolveGhBin(env = process.env) {
  const custom = env.GH_BIN?.trim();
  return custom ? custom : "gh";
}

/**
 * 将 gh 子进程错误格式化为简洁可执行的中文提示，避免裸堆栈刷屏。
 * @param {unknown} err
 * @param {string} ghBin
 * @returns {string}
 */
export function formatGhError(err, ghBin = "gh") {
  const e = /** @type {{ code?: string; stderr?: string | Buffer; message?: string }} */ (err ?? {});
  if (e.code === "ENOENT") {
    return `未找到 GitHub CLI（${ghBin}）。请先安装 gh，或通过 GH_BIN=/path/to/gh 指定路径。`;
  }
  const stderr = typeof e.stderr === "string" ? e.stderr : Buffer.isBuffer(e.stderr) ? e.stderr.toString("utf8") : "";
  const detail = (stderr || e.message || String(err)).trim();
  if (/gh auth login|not logged into any GitHub hosts|HTTP 401/i.test(detail)) {
    return `GitHub CLI（${ghBin}）尚未登录。请先执行 \`gh auth login\`，或通过 GH_BIN=<已认证gh路径> 指定已认证的 CLI。`;
  }
  return `调用 ${ghBin} 失败：${detail.split(/\r?\n/).slice(0, 3).join(" | ")}`;
}

function ghJson(args, cwd) {
  const ghBin = resolveGhBin();
  try {
    const out = execFileSync(ghBin, args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return JSON.parse(out);
  } catch (err) {
    console.error(`✗ ${formatGhError(err, ghBin)}`);
    process.exit(1);
  }
}

function fetchOpenPRs(cwd) {
  return ghJson(
    [
      "pr",
      "list",
      "--state",
      "open",
      "--limit",
      "100",
      "--json",
      "number,title,url,isDraft,baseRefName,headRefName,headRefOid,mergeable,reviewDecision,body,comments,statusCheckRollup",
    ],
    cwd,
  );
}

function fetchSinglePR(prRef, cwd) {
  const args = [
    "pr",
    "view",
    ...(prRef ? [String(prRef)] : []),
    "--json",
    "number,title,url,isDraft,baseRefName,headRefName,headRefOid,mergeable,reviewDecision,body,comments,statusCheckRollup",
  ];
  return ghJson(args, cwd);
}

function formatVerifierBadge(v) {
  if (v.status === "MISSING") return "MISSING";
  if (v.status === "STALE") return `STALE(${v.verdict}@${v.recordedSha?.slice(0, 7)})`;
  return v.verdict;
}

function cmdStatus(cwd, { baseBranch, allowNotes, strictMacos, jsonMode }) {
  const prs = fetchOpenPRs(cwd);
  const { stacks, orphans } = buildPRStacks(prs, baseBranch);

  const report = {
    baseBranch,
    stacks: stacks.map((chain) => {
      const plan = planBottomUpMerge(chain, { allowNotes, strictMacos });
      return {
        root: chain[0]?.number ?? null,
        length: chain.length,
        landableNumbers: plan.landable.map((x) => x.pr.number),
        blockedAtNumber: plan.blockedAt?.pr.number ?? null,
        nodes: chain.map((pr) => {
          const ev = evaluatePRReadiness(pr, { allowNotes, strictMacos });
          return {
            number: pr.number,
            title: pr.title,
            base: pr.baseRefName,
            head: pr.headRefName,
            ready: ev.ready,
            verifier: ev.verifier,
            blockers: ev.blockers,
            warnings: ev.warnings,
          };
        }),
      };
    }),
    orphans: orphans.map((pr) => ({
      number: pr.number,
      title: pr.title,
      base: pr.baseRefName,
      head: pr.headRefName,
    })),
  };

  if (jsonMode) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  if (stacks.length === 0 && orphans.length === 0) {
    console.log(`No open PRs found (base: ${baseBranch}).`);
    return;
  }

  stacks.forEach((chain, idx) => {
    const plan = planBottomUpMerge(chain, { allowNotes, strictMacos });
    console.log(
      `Stack #${idx + 1} (${chain.length} PRs, landable from bottom: ${plan.landable.length}/${chain.length}):`,
    );
    chain.forEach((pr, depth) => {
      const ev = evaluatePRReadiness(pr, { allowNotes, strictMacos });
      const indent = "  ".repeat(depth + 1);
      const statusTag = ev.ready ? "READY" : "BLOCKED";
      console.log(
        `${indent}[${statusTag}] #${pr.number} (${pr.baseRefName} <- ${pr.headRefName}) | verifier=${formatVerifierBadge(ev.verifier)} | ${pr.title}`,
      );
      for (const b of ev.blockers) console.log(`${indent}  - blocker: ${b}`);
      for (const w of ev.warnings) console.log(`${indent}  - warning: ${w}`);
    });
  });

  if (orphans.length > 0) {
    console.log("\nOrphan PRs (base not linked to main or another open PR):");
    for (const pr of orphans) {
      console.log(`  #${pr.number} (${pr.baseRefName} <- ${pr.headRefName}): ${pr.title}`);
    }
  }
}

function cmdBabysit(cwd, { prRef, allowNotes, strictMacos, jsonMode }) {
  const pr = fetchSinglePR(prRef, cwd);
  const ev = evaluatePRReadiness(pr, { allowNotes, strictMacos });

  const out = {
    number: pr.number,
    title: pr.title,
    url: pr.url,
    base: pr.baseRefName,
    head: pr.headRefName,
    headSha: pr.headRefOid,
    ready: ev.ready,
    verifier: ev.verifier,
    checks: ev.checks,
    blockers: ev.blockers,
    warnings: ev.warnings,
  };

  if (jsonMode) {
    console.log(JSON.stringify(out, null, 2));
    process.exit(ev.ready ? 0 : 1);
  }

  console.log(`PR #${pr.number}: ${pr.title}`);
  console.log(`  Branch: ${pr.baseRefName} <- ${pr.headRefName} @ ${(pr.headRefOid ?? "").slice(0, 12)}`);
  console.log(`  Verifier: ${formatVerifierBadge(ev.verifier)}`);
  console.log(
    `  CI Checks: ${ev.checks.passed.length} passed, ${ev.checks.pending.length} pending, ${ev.checks.failed.length} failed`,
  );
  if (ev.ready) {
    console.log("  Status: MERGE-READY");
  } else {
    console.log("  Status: ACTION REQUIRED");
    for (const b of ev.blockers) console.log(`    - ${b}`);
  }
  for (const w of ev.warnings) console.log(`  Warning: ${w}`);
  process.exit(ev.ready ? 0 : 1);
}

function cmdShip(cwd, { baseBranch, prRef, method, allowNotes, strictMacos, execute }) {
  const prs = fetchOpenPRs(cwd);
  const { stacks } = buildPRStacks(prs, baseBranch);

  const selectedStacks = prRef
    ? stacks.filter((chain) => chain.some((p) => String(p.number) === String(prRef)))
    : stacks;

  if (selectedStacks.length === 0) {
    console.error(
      prRef
        ? `No stack rooted at ${baseBranch} contains PR #${prRef}.`
        : `No open PR stacks rooted at ${baseBranch}.`,
    );
    process.exit(1);
  }

  const mergeFlag =
    method === "merge" ? "--merge" : method === "rebase" ? "--rebase" : "--squash";

  let totalLandable = 0;
  for (const chain of selectedStacks) {
    const plan = planBottomUpMerge(chain, { allowNotes, strictMacos });
    totalLandable += plan.landable.length;

    console.log(
      `Bottom-Up Plan (root #${chain[0].number}, mode=${execute ? "EXECUTE" : "DRY-RUN"}, method=${method}):`,
    );
    for (const { pr } of plan.landable) {
      console.log(`  [LAND] #${pr.number} (${pr.baseRefName} <- ${pr.headRefName}): ${pr.title}`);
    }
    if (plan.blockedAt) {
      console.log(`  [STOP] #${plan.blockedAt.pr.number}: ${plan.blockedAt.pr.title}`);
      for (const b of plan.blockedAt.evaluation.blockers) {
        console.log(`    - blocker: ${b}`);
      }
    }
    for (const { pr } of plan.skippedAbove) {
      console.log(`  [HOLD] #${pr.number} (waiting on lower PR in stack): ${pr.title}`);
    }

    if (!execute || plan.landable.length === 0) continue;

    // 严格串行自下而上合入；若合入的 PR 上方仍有相邻子节点，先 retarget base 到主干，避免 GitHub 关闭子 PR
    const ghBin = resolveGhBin();
    for (let i = 0; i < plan.landable.length; i++) {
      const { pr } = plan.landable[i];
      const nextInChain = chain[i + 1];
      if (nextInChain && nextInChain.baseRefName === pr.headRefName) {
        console.log(`  -> Retargeting #${nextInChain.number} base to ${baseBranch} before merging #${pr.number}...`);
        execFileSync(ghBin, ["pr", "edit", String(nextInChain.number), "--base", baseBranch], {
          cwd,
          stdio: "inherit",
        });
      }
      console.log(`  -> Merging #${pr.number} (${mergeFlag})...`);
      execFileSync(ghBin, ["pr", "merge", String(pr.number), mergeFlag, "--delete-branch"], {
        cwd,
        stdio: "inherit",
      });
      // 若后续还有待合入上层 PR，由于主干已前移，停止并要求上层 rebase + 重验，不盲目带旧 SHA 合入
      if (i + 1 < plan.landable.length) {
        console.log(
          `  -> Merged #${pr.number}. Remaining upper PRs must rebase onto updated ${baseBranch} and re-verify before landing.`,
        );
        break;
      }
    }
  }

  if (totalLandable === 0) {
    process.exit(1);
  }
}

function main() {
  const args = process.argv.slice(2);
  if (args[0] === "--") args.shift();
  const cmd = args[0];
  if (!cmd || !["status", "babysit", "ship"].includes(cmd)) {
    console.error(
      "Usage:\n" +
        "  node scripts/pr-stack.mjs status [--base main] [--allow-notes] [--strict-macos] [--json]\n" +
        "  node scripts/pr-stack.mjs babysit [--pr <number>] [--allow-notes] [--strict-macos] [--json]\n" +
        "  node scripts/pr-stack.mjs ship [--pr <number>] [--base main] [--method squash|merge|rebase] [--allow-notes] [--strict-macos] [--execute]",
    );
    process.exit(2);
  }

  let baseBranch = "main";
  let prRef = null;
  let method = "squash";
  let allowNotes = false;
  let strictMacos = false;
  let jsonMode = false;
  let execute = false;

  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (a === "--base") baseBranch = args[++i];
    else if (a === "--pr") prRef = args[++i];
    else if (a === "--method") method = args[++i];
    else if (a === "--allow-notes") allowNotes = true;
    else if (a === "--strict-macos") strictMacos = true;
    else if (a === "--json") jsonMode = true;
    else if (a === "--execute") execute = true;
    else {
      console.error(`Unknown argument: ${a}`);
      process.exit(2);
    }
  }

  const cwd = resolve(fileURLToPath(new URL("..", import.meta.url)));
  if (cmd === "status") {
    cmdStatus(cwd, { baseBranch, allowNotes, strictMacos, jsonMode });
  } else if (cmd === "babysit") {
    cmdBabysit(cwd, { prRef, allowNotes, strictMacos, jsonMode });
  } else if (cmd === "ship") {
    cmdShip(cwd, { baseBranch, prRef, method, allowNotes, strictMacos, execute });
  }
}

const isMain =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  main();
}
