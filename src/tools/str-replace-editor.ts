/**
 * str_replace_editor 工具（M1 spec 工具二）：view / create / str_replace 三动作。
 *
 * 设计依据（M0 调研 §三）：str_replace 优于 diff/行号编辑（无行号计数开销、
 * 无转义开销、贴近自然文本）；「old_str 必须唯一」天然产生两类可自纠错错误。
 * 错误消息语义照 dsh/pi 共识写：零匹配强调 exact/whitespace，
 * 多匹配列行号要求补上下文——错误消息就是给模型的接口文档。
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { displayToolPath, resolveToolPath } from "./path.ts";
import type { CredentialRedactor } from "../security/credentials.ts";
import type { Tool, ToolOutput } from "./types.ts";

/** view 默认/单次上限（行）——对齐 Claude Code Read 的 2000 */
const VIEW_DEFAULT_LINES = 2000;

export interface StrReplaceEditorOptions {
  /** 相对路径的解析根（一般是会话工作目录） */
  cwd: string;
  /** 已知凭证脱敏器（ADR-0010）：view 在拆行与 offset/limit 裁剪前脱敏，保留原始行号 */
  redactor?: CredentialRedactor;
}

export class StrReplaceEditorTool implements Tool {
  readonly name = "str_replace_editor";
  readonly description = `File viewing and precise text editing. Three commands:

- view: shows a file with line numbers, formatted as \`line number + tab + content\` (e.g. \`    12\\tconst x = 1\`). Optional \`offset\` (1-based line to start from) and \`limit\` (number of lines, default ${VIEW_DEFAULT_LINES}). Files longer than the limit are truncated with a notice showing the total line count — use offset/limit to read the rest. You MUST view a file before editing it (str_replace refuses otherwise), and re-view after failed edits if unsure of exact content.
- create: creates a new file with the given full content. Fails if the file already exists (view it and use str_replace instead), or if the parent directory does not exist (create it first, e.g. \`mkdir -p\` via bash).
- str_replace: replaces exactly ONE occurrence of \`old_str\` with \`new_str\`.

str_replace rules — read carefully, most failures come from these:
- \`old_str\` must match the file content EXACTLY, including all whitespace, indentation and newlines. Copy it from a fresh view, not from memory.
- \`old_str\` must be UNIQUE in the file. If it appears multiple times the tool refuses and lists the matching line numbers — include more surrounding lines in \`old_str\` to make it unique.
- \`old_str\` must not equal \`new_str\`. Empty \`new_str\` deletes \`old_str\`.
- A failed str_replace does NOT modify the file.

Path resolution: absolute paths are normalized as-is; relative paths resolve against the session working directory.`;

  readonly parameters = {
    type: "object",
    properties: {
      command: {
        type: "string",
        enum: ["view", "create", "str_replace"],
        description: "The operation to perform.",
      },
      path: {
        type: "string",
        description: "Absolute or session working directory-relative path of the target file.",
      },
      offset: { type: "integer", description: "[view] 1-based line number to start from." },
      limit: { type: "integer", description: "[view] How many lines to show." },
      file_text: { type: "string", description: "[create] Full content of the new file." },
      old_str: { type: "string", description: "[str_replace] The exact text to replace (must be unique)." },
      new_str: { type: "string", description: "[str_replace] The replacement text (empty string deletes)." },
    },
    required: ["command", "path"],
  } as const;

  /** 本会话内 view 过的文件（view-before-edit 防呆，Claude Code 同款约束） */
  private viewedFiles = new Set<string>();
  private readonly cwd: string;
  private readonly redactor: CredentialRedactor | undefined;

  constructor(options: StrReplaceEditorOptions) {
    this.cwd = options.cwd;
    this.redactor = options.redactor;
  }

  async invoke(input: Record<string, unknown>): Promise<ToolOutput> {
    const command = input.command;
    const path = typeof input.path === "string" ? input.path : undefined;
    if (typeof command !== "string") return this.usage("command must be a string");
    if (!path) return this.usage("`path` is required");

    const abs = resolveToolPath(this.cwd, path);
    const shown = displayToolPath(this.cwd, abs);
    switch (command) {
      case "view":
        return this.view(abs, shown, input);
      case "create":
        return this.create(abs, shown, input);
      case "str_replace":
        return this.strReplace(abs, shown, input);
      default:
        return this.usage(`unknown command \`${command}\` (expected view | create | str_replace)`);
    }
  }

  private view(abs: string, shown: string, input: Record<string, unknown>): ToolOutput {
    if (!existsSync(abs)) {
      return {
        content: `File does not exist: ${shown}. Check the path (and the current directory) first.`,
        isError: true,
      };
    }
    let raw: string;
    try {
      raw = readFileSync(abs, "utf8");
    } catch (err) {
      return { content: `Cannot read ${shown}: ${String(err)}`, isError: true };
    }
    if (raw.includes("\0")) {
      return { content: `Refusing to view binary/non-UTF-8 file: ${shown}`, isError: true };
    }

    // ADR-0010：在拆行、插行号与 offset/limit 裁剪前先脱敏（保留换行数），防多行已知凭证被拆分泄露
    const safeRaw = this.redactor ? this.redactor.redactMultilinePreservingLines(raw) : raw;
    const lines = safeRaw.split("\n");
    // 末尾换行会产生一个空尾元素；显示时保留总行数为「真实行数」
    const totalLines = safeRaw.endsWith("\n") ? lines.length - 1 : lines.length;
    const offset = typeof input.offset === "number" && input.offset >= 1 ? Math.floor(input.offset) : 1;
    const limit =
      typeof input.limit === "number" && input.limit >= 1 ? Math.floor(input.limit) : VIEW_DEFAULT_LINES;
    const startIdx = offset - 1;
    const endIdx = Math.min(startIdx + limit, totalLines);

    const body: string[] = [];
    for (let i = startIdx; i < endIdx; i++) {
      body.push(`${String(i + 1).padStart(6)}\t${lines[i] ?? ""}`);
    }
    let content = body.join("\n");
    if (endIdx < totalLines) {
      content += `\n[file truncated: showing lines ${startIdx + 1}-${endIdx} of ${totalLines}. Use offset/limit to view more]`;
    }
    this.viewedFiles.add(abs);
    return { content };
  }

  private create(abs: string, shown: string, input: Record<string, unknown>): ToolOutput {
    const fileText = input.file_text;
    if (typeof fileText !== "string") {
      return this.usage("`file_text` is required for create (the full file content)");
    }
    if (existsSync(abs)) {
      return {
        content: `File already exists: ${shown}. To change it, view it first and use str_replace.`,
        isError: true,
      };
    }
    const parent = dirname(abs);
    if (!existsSync(parent)) {
      const shownParent = displayToolPath(this.cwd, parent);
      // 报错文案用 displayToolPath，但给长驻 bash 执行的 mkdir -p 保留绝对路径——shell 可能已 cd 离会话 cwd
      return {
        content: `Parent directory does not exist: ${shownParent}. Create it first (e.g. \`mkdir -p ${parent}\` via the bash tool), then retry create.`,
        isError: true,
      };
    }
    try {
      writeFileSync(abs, fileText, "utf8");
    } catch (err) {
      return { content: `Failed to create ${shown}: ${String(err)}`, isError: true };
    }
    return { content: `File created successfully at: ${shown}` };
  }

  private strReplace(abs: string, shown: string, input: Record<string, unknown>): ToolOutput {
    const oldStr = input.old_str;
    const newStr = input.new_str;
    if (typeof oldStr !== "string" || typeof newStr !== "string") {
      return this.usage("`old_str` and `new_str` are required for str_replace (new_str may be empty)");
    }
    if (oldStr.length === 0) {
      return {
        content: "No replacement was performed: `old_str` is empty. Provide the exact text to replace.",
        isError: true,
      };
    }
    if (oldStr === newStr) {
      return {
        content: "No replacement was performed: `old_str` is identical to `new_str`.",
        isError: true,
      };
    }
    if (!existsSync(abs)) {
      return {
        content: `File does not exist: ${shown}. Check the path first.`,
        isError: true,
      };
    }
    if (!this.viewedFiles.has(abs)) {
      return {
        content: `File has not been viewed in this session: ${shown}. Use the view command first — edits must be based on the current file content, not memory.`,
        isError: true,
      };
    }

    let content: string;
    try {
      content = readFileSync(abs, "utf8");
    } catch (err) {
      return { content: `Cannot read ${shown}: ${String(err)}`, isError: true };
    }

    const occurrences: number[] = [];
    let searchFrom = 0;
    for (;;) {
      const at = content.indexOf(oldStr, searchFrom);
      if (at === -1) break;
      occurrences.push(at);
      searchFrom = at + 1;
    }

    if (occurrences.length === 0) {
      return {
        content:
          `No replacement was performed. \`old_str\` did not appear verbatim in ${shown}.\n` +
          `It must match the file content exactly, including whitespace, indentation and newlines. ` +
          `Use view to re-read the exact text and copy \`old_str\` from it.`,
        isError: true,
      };
    }
    if (occurrences.length > 1) {
      const lineNumbers = occurrences.map((at) => content.slice(0, at).split("\n").length);
      return {
        content:
          `No replacement was performed. \`old_str\` appears ${occurrences.length} times in ${shown}, at lines [${lineNumbers.join(", ")}].\n` +
          `Include more surrounding context in \`old_str\` so it matches exactly once.`,
        isError: true,
      };
    }

    try {
      writeFileSync(abs, content.replace(oldStr, newStr), "utf8");
    } catch (err) {
      return { content: `Failed to write ${shown}: ${String(err)}`, isError: true };
    }
    return { content: `Replaced 1 occurrence in ${shown}.` };
  }

  private usage(message: string): ToolOutput {
    return { content: `Invalid input: ${message}. Expected command (view|create|str_replace) and path.`, isError: true };
  }
}
