#!/usr/bin/env node
/**
 * 仓库开源卫生与提交规范校验（本地与 CI 共用单一实现，见验证三律 #3）。
 *
 * 用法：
 *   node scripts/check-repo-hygiene.mjs                         # 默认：检查禁止入库文件 + eval run JSON 路径脱敏
 *   node scripts/check-repo-hygiene.mjs --check-pr-title        # 从环境变量 PR_TITLE 读取并校验英文 Conventional 标题
 *   node scripts/check-repo-hygiene.mjs --check-commits A..B    # 校验范围内所有非 merge commit（subject + body）
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** 允许的 Conventional Commit 类型前缀（支持可选多 scope，如 fix(tools,permissions): ...） */
const CONVENTIONAL_HEADER_RE =
  /^(feat|fix|docs|chore|refactor|test|ci|build|perf|style|revert)(\([a-z0-9._/,-]+\))?!?: \S/;
/** GitHub Revert 按钮生成的标准标题 */
const REVERT_HEADER_RE = /^Revert ".+"$/;
/** CJK 字符检测（自 2026-08-27 起 commit message 与 PR 标题统一英文） */
const CJK_RE = /[\u3400-\u9FFF\uF900-\uFAFF]/;
/** 本机用户绝对路径模式（eval 产出物须相对仓库根，见 docs/decisions/2026-08-27-open-source-prep.md） */
const LOCAL_ABS_PATH_RE =
  /(?:\/Users\/[A-Za-z0-9._-]+|\/home\/[A-Za-z0-9._-]+|[A-Za-z]:\\Users\\[A-Za-z0-9._-]+)/g;

/**
 * 校验单行标题（commit subject 或 PR title）。
 * @param {string} header
 * @returns {string[]} 错误列表（空数组表示通过）
 */
export function validateCommitHeader(header) {
  const trimmed = header.trim();
  const errors = [];
  if (!trimmed) {
    errors.push("header must not be empty");
    return errors;
  }
  if (!CONVENTIONAL_HEADER_RE.test(trimmed) && !REVERT_HEADER_RE.test(trimmed)) {
    errors.push(
      `header must follow "type(scope): subject" (e.g. "fix(tools): handle symlink"), got: ${JSON.stringify(trimmed)}`,
    );
  }
  if (CJK_RE.test(trimmed)) {
    errors.push(`header must be in English (contains CJK characters): ${JSON.stringify(trimmed)}`);
  }
  return errors;
}

/**
 * 校验完整 commit message（subject + body 均须英文，subject 须符合 Conventional Commit）。
 * @param {string} message
 * @returns {string[]}
 */
export function validateCommitMessage(message) {
  const normalized = message.replace(/\r\n/g, "\n").trim();
  const [subject = "", ...rest] = normalized.split("\n");
  const errors = validateCommitHeader(subject);
  const body = rest.join("\n");
  if (body && CJK_RE.test(body)) {
    errors.push("commit body must be in English (contains CJK characters)");
  }
  return errors;
}

/**
 * 判断被 git 追踪的相对路径是否违反禁止入库规则。
 * @param {string} relPath
 * @returns {boolean}
 */
export function isForbiddenTrackedPath(relPath) {
  const p = relPath.replace(/\\/g, "/");
  if (p === "traces" || p.startsWith("traces/")) return true;
  if (p === ".env") return true;
  if (p.startsWith(".env.") && p !== ".env.example") return true;
  return false;
}

/**
 * 递归检查 JSON 值中的字符串是否泄露本机绝对用户路径。
 * @param {unknown} value
 * @param {string} [jsonPath]
 * @returns {Array<{ path: string; match: string }>}
 */
export function findLocalAbsolutePaths(value, jsonPath = "$") {
  /** @type {Array<{ path: string; match: string }>} */
  const hits = [];
  if (typeof value === "string") {
    for (const m of value.matchAll(LOCAL_ABS_PATH_RE)) {
      hits.push({ path: jsonPath, match: m[0] });
    }
    return hits;
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => {
      hits.push(...findLocalAbsolutePaths(item, `${jsonPath}[${i}]`));
    });
    return hits;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      hits.push(...findLocalAbsolutePaths(v, `${jsonPath}.${k}`));
    }
  }
  return hits;
}

function git(args, cwd) {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

function checkTrackedRepo(repoRoot) {
  const errors = [];
  const tracked = git(["ls-files", "-z"], repoRoot)
    .split("\0")
    .filter(Boolean);

  for (const file of tracked) {
    if (isForbiddenTrackedPath(file)) {
      errors.push(`forbidden tracked file: ${file}`);
    }
  }

  const runJsonFiles = tracked.filter((f) => /^docs\/eval\/runs\/[^/]+\.json$/.test(f));
  for (const file of runJsonFiles) {
    const abs = resolve(repoRoot, file);
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(abs, "utf8"));
    } catch (err) {
      errors.push(`${file}: invalid JSON (${err instanceof Error ? err.message : String(err)})`);
      continue;
    }
    const hits = findLocalAbsolutePaths(parsed);
    for (const hit of hits) {
      errors.push(`${file} (${hit.path}): contains local absolute path "${hit.match}"`);
    }
  }

  return errors;
}

function checkCommitRange(repoRoot, range) {
  const errors = [];
  // %x1e 分隔各 commit，%x1f 分隔 hash 与完整 message，避免正文换行或特殊字符截断
  const raw = git(["log", "--no-merges", "--format=%H%x1f%B%x1e", range], repoRoot);
  const records = raw.split("\x1e").filter((r) => r.trim().length > 0);

  for (const rec of records) {
    const sep = rec.indexOf("\x1f");
    if (sep === -1) continue;
    const sha = rec.slice(0, sep).trim().slice(0, 7);
    const msg = rec.slice(sep + 1);
    for (const err of validateCommitMessage(msg)) {
      errors.push(`commit ${sha}: ${err}`);
    }
  }
  return errors;
}

function main() {
  const args = process.argv.slice(2);
  const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));

  if (args[0] === "--check-pr-title") {
    const title = args[1] ?? process.env.PR_TITLE ?? "";
    const errors = validateCommitHeader(title);
    if (errors.length > 0) {
      for (const e of errors) console.error(`✗ PR title: ${e}`);
      process.exit(1);
    }
    console.log(`✓ PR title valid: ${title.trim()}`);
    return;
  }

  if (args[0] === "--check-commits") {
    const range = args[1];
    if (!range) {
      console.error("Usage: node scripts/check-repo-hygiene.mjs --check-commits <base>..<head>");
      process.exit(2);
    }
    const errors = checkCommitRange(repoRoot, range);
    if (errors.length > 0) {
      for (const e of errors) console.error(`✗ ${e}`);
      process.exit(1);
    }
    console.log(`✓ All non-merge commits in ${range} pass English Conventional Commit check`);
    return;
  }

  if (args.length > 0) {
    console.error(`Unknown argument: ${args[0]}`);
    process.exit(2);
  }

  const errors = checkTrackedRepo(repoRoot);
  if (errors.length > 0) {
    for (const e of errors) console.error(`✗ ${e}`);
    process.exit(1);
  }
  console.log("✓ Repo hygiene check passed (no forbidden tracked files, eval run JSONs clean)");
}

const isMain =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  main();
}
