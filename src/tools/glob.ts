/**
 * glob 工具：按通配模式检索文件路径（M3 spec：只读搜索工具二件套之一）。
 *
 * 纯 JS 实现（M3 决策 §3）：零依赖、可测、行为完全在 harness 控制内。
 * 支持 `**`（跨目录）/ `*`（单段）/ `?`（单字符）；默认忽略 node_modules /
 * .git / traces。结果条数有上限——超限教模型收窄 pattern，而不是吞掉结果。
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { truncateMiddle } from "./truncate.ts";
import type { Tool, ToolInvokeContext, ToolOutput } from "./types.ts";

/** 结果条数上限：到达即停止收集并在尾部提示收窄（对齐 grep 的同款防线） */
const MAX_RESULTS = 200;
/** 遍历安全阀：防止畸形目录树把遍历拖死；触达即如实报告 */
const MAX_VISITED = 50_000;
/** 默认忽略的目录名（mo 自身的 traces、VCS、依赖树——前两者是噪音，后者是性能） */
const IGNORED_DIRS = new Set(["node_modules", ".git", "traces"]);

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
}

export class GlobTool implements Tool {
  readonly name = "glob";
  readonly description = `Fast file pattern matching tool. Returns file paths (not contents) matching a glob pattern, relative to the search path, sorted, capped at ${MAX_RESULTS} results.

Usage notes:
- Pattern syntax: \`**\` matches across directory separators (e.g. \`**/*.ts\` finds .ts files at any depth), \`*\` matches within one path segment, \`?\` matches one character.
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
        description: "Directory to search in. Relative paths resolve against the session working directory. Defaults to it.",
      },
    },
    required: ["pattern"],
  } as const;

  private readonly cwd: string;

  constructor(options: GlobToolOptions) {
    this.cwd = options.cwd;
  }

  async invoke(input: Record<string, unknown>, _ctx?: ToolInvokeContext): Promise<ToolOutput> {
    const pattern = input.pattern;
    if (typeof pattern !== "string" || pattern.trim().length === 0) {
      return { content: "Invalid input: `pattern` must be a non-empty string.", isError: true };
    }
    const base = typeof input.path === "string" && input.path.trim().length > 0 ? input.path : ".";
    const root = join(this.cwd, base);

    let rootOk: boolean;
    try {
      rootOk = readdirSync(root, { withFileTypes: true }).every((e) => e.name !== undefined);
    } catch {
      return { content: `Search path does not exist or is not readable: ${base}`, isError: true };
    }
    if (!rootOk) return { content: `Search path is not a directory: ${base}`, isError: true };

    const re = globToRegExp(pattern);
    const results: string[] = [];
    let visited = 0;
    let visitCapped = false;
    const walk = (dir: string, rel: string): void => {
      if (results.length >= MAX_RESULTS || visitCapped) return;
      if (++visited > MAX_VISITED) {
        visitCapped = true;
        return;
      }
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return; // 单目录不可读：跳过而不是整体失败
      }
      for (const entry of entries) {
        if (results.length >= MAX_RESULTS) break;
        // symlink 一律不跟进：防目录环，也避免结果超出调用者的仓库边界
        if (entry.isSymbolicLink()) continue;
        const relPath = rel.length === 0 ? entry.name : `${rel}/${entry.name}`;
        if (entry.isDirectory()) {
          if (!IGNORED_DIRS.has(entry.name)) walk(join(dir, entry.name), relPath);
        } else if (entry.isFile() && re.test(relPath)) {
          results.push(relPath);
        }
      }
    };
    walk(root, "");
    results.sort();

    if (results.length === 0) {
      return { content: `No files matched \`${pattern}\` under ${base}.` };
    }
    const capped = results.length >= MAX_RESULTS;
    const tail = capped
      ? `\n…[result list capped at ${MAX_RESULTS} — use a more specific pattern: extension, directory prefix, or deeper path]`
      : "";
    return { content: truncateMiddle(results.join("\n") + tail, 16_000, "result", "Use a more specific glob pattern.") };
  }
}
