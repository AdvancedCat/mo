/**
 * grep 工具：按内容检索文件（M3 spec：只读搜索工具二件套之二）。
 *
 * 纯 JS 逐文件逐行扫描（M3 决策 §3）：零依赖、可测、跨平台。目录遍历与
 * 忽略规则复用 walk.ts（同一语义唯一实现）；文件名过滤复用 glob 的模式
 * 编译器。防线：二进制（含 NUL）与超大文件跳过、输出行数上限（head_limit，
 * 默认 100）+ 共享截断，超限教模型收窄而不是吞结果。
 */
import { accessSync, constants, readdirSync, readFileSync, statSync } from "node:fs";
import { globToRegExp } from "./glob.ts";
import { displayToolPath, resolveToolPath } from "./path.ts";
import { truncateMiddle } from "./truncate.ts";
import { walkFiles } from "./walk.ts";
import type { CredentialRedactor } from "../security/credentials.ts";
import type { Tool, ToolInvokeContext, ToolOutput } from "./types.ts";

/** 默认输出匹配行数上限（对齐 Claude Code Grep 的 head_limit 默认值） */
const DEFAULT_HEAD_LIMIT = 100;
/** 超过此大小（字节）的文件跳过：日志/产物文件通常巨大且非源码 */
const MAX_FILE_BYTES = 2 * 1024 * 1024;

export interface GrepToolOptions {
  /** 工作目录（相对 path 参数的解析基准） */
  cwd: string;
  /** 已知凭证脱敏器（ADR-0010）：16k 截断前先脱敏，避免切点残留半截凭证 */
  redactor?: CredentialRedactor;
}

export class GrepTool implements Tool {
  readonly name = "grep";
  readonly description = `Search file contents with a regular expression, returning matching lines as \`path:lineNumber:line\`. Matched paths are relative to the working directory (absolute for files outside it), so you can pass them straight to str_replace_editor view. Read-only; node_modules, .git, traces and protected credential files (.env, private keys) are skipped during directory traversal.

Usage notes:
- \`pattern\` is a JavaScript regular expression; invalid syntax is reported so you can fix it.
- Optional \`glob\` filters which files are searched (e.g. \`*.ts\`; patterns without a slash match at any depth). Use it to cut noise before it matches.
- Optional \`path\` narrows the search to a subdirectory or single file — absolute, or relative to the working directory. Optional \`head_limit\` (default ${DEFAULT_HEAD_LIMIT}) caps output lines.
- Binary files and files larger than 2 MB are skipped. Use this to find where something is defined or used, then view the file with str_replace_editor.
- When output is capped, narrow with a more specific pattern, a glob filter, a path, or a lower head_limit — do not re-run the same search.`;

  readonly parameters = {
    type: "object",
    properties: {
      pattern: {
        type: "string",
        description: "The regular expression to search for in file contents.",
      },
      path: {
        type: "string",
        description: "Directory or single file to search — absolute, or relative to the session working directory. Defaults to the working directory.",
      },
      glob: {
        type: "string",
        description: "Only search files whose path relative to `path` matches this glob (e.g. `*.ts`; ignored when `path` is a single file). Patterns without `/` match at any depth.",
      },
      ignore_case: {
        type: "boolean",
        description: "Case-insensitive matching. Defaults to false.",
      },
      head_limit: {
        type: "number",
        description: `Maximum matching lines to output (default ${DEFAULT_HEAD_LIMIT}).`,
      },
    },
    required: ["pattern"],
  } as const;

  private readonly cwd: string;
  private readonly redactor: CredentialRedactor | undefined;

  constructor(options: GrepToolOptions) {
    this.cwd = options.cwd;
    this.redactor = options.redactor;
  }

  async invoke(input: Record<string, unknown>, _ctx?: ToolInvokeContext): Promise<ToolOutput> {
    const pattern = input.pattern;
    if (typeof pattern !== "string" || pattern.length === 0) {
      return { content: "Invalid input: `pattern` must be a non-empty string.", isError: true };
    }
    const ignoreCase = input.ignore_case === true;
    let re: RegExp;
    try {
      re = new RegExp(pattern, ignoreCase ? "iu" : "u");
    } catch (err) {
      return {
        content: `Invalid regex \`${pattern}\`: ${err instanceof Error ? err.message : String(err)}. Fix the pattern (it is a JavaScript regular expression) and retry.`,
        isError: true,
      };
    }

    const headLimit = typeof input.head_limit === "number" && Number.isInteger(input.head_limit) && input.head_limit > 0
      ? input.head_limit
      : DEFAULT_HEAD_LIMIT;
    // glob 过滤不含斜杠时按任意深度匹配（`*.ts` 的直觉语义）；显式含斜杠则按原样
    const globFilter = typeof input.glob === "string" && input.glob.trim().length > 0
      ? globToRegExp(input.glob.includes("/") ? input.glob : `**/${input.glob}`)
      : null;

    const base = typeof input.path === "string" && input.path.trim().length > 0 ? input.path : ".";
    const target = resolveToolPath(this.cwd, base);

    const lines: string[] = [];
    let searched = 0;
    let capped = false;
    const push = (line: string): boolean => {
      lines.push(line);
      return lines.length < headLimit; // 收够了提前止损
    };
    const searchFile = (absPath: string, relPath?: string): boolean => {
      // glob 过滤按「相对搜索根」的路径判断（`*.ts` 的直觉语义）；单文件目标不传 relPath、不过滤；输出按 cwd 视角（可直接复用）
      if (relPath !== undefined && globFilter && !globFilter.test(relPath)) return true;
      const display = displayToolPath(this.cwd, absPath);
      let content: string;
      try {
        if (statSync(absPath).size > MAX_FILE_BYTES) return true; // 大文件跳过，不计数为错误
        content = readFileSync(absPath, "utf8");
      } catch {
        return true; // 单文件不可读：跳过
      }
      if (content.includes("\0")) return true; // 二进制（ripgrep 同款 NUL 判定）
      // ADR-0010：按原始行执行正则匹配以保留正常搜索语义（不因替换导致漏报/误报），
      // 展示输出从等行数的脱敏视图取对应行，防止多行已知凭证拆行泄露。
      const rawRows = content.split("\n");
      const safeRows = (this.redactor ? this.redactor.redactMultilinePreservingLines(content) : content).split("\n");
      searched += 1;
      for (let i = 0; i < rawRows.length; i++) {
        if (re.test(rawRows[i] ?? "")) {
          if (!push(`${display}:${i + 1}:${safeRows[i] ?? ""}`)) return false;
        }
      }
      return true;
    };

    try {
      const stat = statSync(target);
      if (stat.isFile()) {
        // 显式校验单文件可读：searchFile 内部对不可读文件做跳过容错，根目录/目标文件本身不可读必须显式报错
        accessSync(target, constants.R_OK);
        // 单文件目标：无遍历、无 glob 过滤（调用方已指名道姓）
        searchFile(target);
      } else if (stat.isDirectory()) {
        // 显式校验根目录可读（与 glob 同口径）：statSync 只查父目录执行权，chmod 000 目录进 walkFiles 会被静默吞掉
        readdirSync(target);
        const walk = walkFiles(target, searchFile);
        capped = capped || walk.capped;
      } else {
        return { content: `Search path is not a file or directory: ${base}`, isError: true };
      }
    } catch {
      return { content: `Search path does not exist or is not readable: ${base}`, isError: true };
    }

    if (lines.length === 0) {
      return { content: `No matches for \`${pattern}\`${searched > 0 ? ` in ${searched} file(s)` : ""}.` };
    }
    const hitCap = lines.length >= headLimit || capped;
    const tail = hitCap
      ? `\n…[output capped at ${lines.length} matching line(s) — narrow with a more specific pattern, a glob filter, a path, or a lower head_limit]`
      : "";
    const rawOutput = lines.join("\n") + tail;
    const safeOutput = this.redactor ? this.redactor.redactText(rawOutput) : rawOutput;
    return { content: truncateMiddle(safeOutput, 16_000, "result", "Narrow the search (pattern / glob / path / head_limit).") };
  }
}
