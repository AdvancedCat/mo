/**
 * glob 工具：按通配模式检索文件路径（M3 spec：只读搜索工具二件套之一）。
 *
 * 纯 JS 实现（M3 决策 §3）：零依赖、可测、行为完全在 harness 控制内。
 * 支持 `**`（跨目录）/ `*`（单段）/ `?`（单字符）；默认忽略 node_modules /
 * .git / traces。结果条数有上限——超限教模型收窄 pattern，而不是吞掉结果。
 */
import { readdirSync } from "node:fs";
import { displayToolPath, resolveToolPath } from "./path.ts";
import { truncateMiddle } from "./truncate.ts";
import { walkFiles } from "./walk.ts";
import type { CredentialRedactor } from "../security/credentials.ts";
import type { Tool, ToolInvokeContext, ToolOutput } from "./types.ts";

/** 结果条数上限：到达即停止收集并在尾部提示收窄（对齐 grep 的同款防线） */
const MAX_RESULTS = 200;

/** glob → RegExp：`**`加斜杠 形式的目录前缀匹配零或多层，`**`、`*` 不跨目录分隔符，`?` 单字符 */
export function globToRegExp(pattern: string): RegExp {
  let re = "";
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i] ?? "";
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        // `**` 后随斜杠 → 零或多层目录前缀；裸 `**` → 任意
        if (pattern[i + 2] === "/") {
          re += "(?:[^/]+/)*";
          i += 3;
        } else {
          re += ".*";
          i += 2;
        }
      } else {
        re += "[^/]*";
        i += 1;
      }
    } else if (ch === "?") {
      re += "[^/]";
      i += 1;
    } else {
      re += ch.replace(/[\\^$.+()[\]{}|]/g, "\\$&");
      i += 1;
    }
  }
  return new RegExp(`^${re}$`);
}

export interface GlobToolOptions {
  /** 工作目录（相对 path 参数的解析基准） */
  cwd: string;
  /** 已知凭证脱敏器（ADR-0010）：16k 截断前先脱敏 */
  redactor?: CredentialRedactor;
}

export class GlobTool implements Tool {
  readonly name = "glob";
  readonly description = `Fast file pattern matching tool. Returns file paths (not contents) matching a glob pattern, sorted, capped at ${MAX_RESULTS} results. Paths are relative to the working directory, or absolute for files outside it.

Usage notes:
- Pattern syntax: \`**\` matches across directory separators (e.g. \`**/*.ts\` finds .ts files at any depth), \`*\` matches within one path segment, \`?\` matches one character. The pattern is matched against paths relative to \`path\`.
- \`path\` accepts an absolute or working-directory-relative directory.
- node_modules, .git and traces directories are always skipped.
- Use this to locate files by name; use grep to search file contents; then view the relevant files with str_replace_editor.
- If results are truncated, make the pattern more specific (extension, directory prefix, deeper path).`;

  readonly parameters = {
    type: "object",
    properties: {
      pattern: {
        type: "string",
        description: "The glob pattern to match paths against, e.g. `src/**/*.test.ts`.",
      },
      path: {
        type: "string",
        description: "Directory to search in — absolute, or relative to the session working directory. Defaults to the working directory.",
      },
    },
    required: ["pattern"],
  } as const;

  private readonly cwd: string;
  private readonly redactor: CredentialRedactor | undefined;

  constructor(options: GlobToolOptions) {
    this.cwd = options.cwd;
    this.redactor = options.redactor;
  }

  async invoke(input: Record<string, unknown>, _ctx?: ToolInvokeContext): Promise<ToolOutput> {
    const pattern = input.pattern;
    if (typeof pattern !== "string" || pattern.trim().length === 0) {
      return { content: "Invalid input: `pattern` must be a non-empty string.", isError: true };
    }
    const base = typeof input.path === "string" && input.path.trim().length > 0 ? input.path : ".";
    const root = resolveToolPath(this.cwd, base);

    // 错误要分类：不是目录（ENOTDIR）≠ 不存在/不可读（ENOENT/EACCES）——
    // 用 readdirSync 一次判定两者（statSync 只查父目录执行权，会放过 chmod 000 目录）
    try {
      readdirSync(root);
    } catch (err) {
      if ((err as NodeJS.ErrnoException | null)?.code === "ENOTDIR") {
        return { content: `Search path is not a directory: ${base}`, isError: true };
      }
      return { content: `Search path does not exist or is not readable: ${base}`, isError: true };
    }

    const re = globToRegExp(pattern);
    const results: string[] = [];
    const { capped: visitCapped } = walkFiles(root, (absPath, relPath) => {
      // 匹配用「相对搜索根」的路径（pattern 的直觉语义），输出用 cwd 视角的路径（可直接复用）
      if (re.test(relPath)) results.push(displayToolPath(this.cwd, absPath));
      return results.length < MAX_RESULTS; // 收够了就提前止损
    });
    results.sort();

    if (results.length === 0) {
      return { content: `No files matched \`${pattern}\` under ${base}.` };
    }
    const capped = results.length >= MAX_RESULTS;
    const tail = capped
      ? `\n…[result list capped at ${MAX_RESULTS} — use a more specific pattern: extension, directory prefix, or deeper path]`
      : "";
    const rawOutput = results.join("\n") + tail;
    const safeOutput = this.redactor ? this.redactor.redactText(rawOutput) : rawOutput;
    return { content: truncateMiddle(safeOutput, 16_000, "result", "Use a more specific glob pattern.") };
  }
}
