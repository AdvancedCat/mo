/**
 * bash 工具：持久 shell（M1 spec 工具一）。
 *
 * 实现路线：长驻 bash 进程（无 PTY、零原生依赖）+ marker 协议——
 * 每条命令尾部追加 printf marker（带 uuid 防碰撞），在输出流里找 marker 行
 * 切出「命令输出 + 退出码」。cwd 与环境变量跨调用保持，因为就是同一个进程。
 * （dsh 用 PTY 做同样的事；无 PTY 的额外收益是交互式命令天然无法作恶，
 * 配合下面的交互式前缀拦截，双保险。）
 *
 * 错误消息设计（M0 笔记共识）：超时/截断都要「教模型下一步怎么办」，不是静默丢弃。
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { truncateMiddle } from "./truncate.ts";
import type { SandboxWrapper } from "../permissions/seatbelt.ts";
import { sanitizeChildEnv, type CredentialRedactor } from "../security/credentials.ts";
import type { Tool, ToolInvokeContext, ToolOutput } from "./types.ts";

/** 交互式命令拦截：无 PTY 下这些命令只会挂死到超时，提前拒绝并给替代方案 */
const ALWAYS_INTERACTIVE = new Set([
  "vim", "vi", "nano", "emacs", "less", "more", "man", "top", "htop", "watch",
  "ssh", "telnet", "mysql", "psql", "sqlite3", "gdb", "tmux", "screen",
]);
/** 裸启动会进 REPL 的解释器：带参数（-e/-c/脚本）时无害，整条命令就是它时拦截 */
const BARE_REPL = new Set(["node", "python", "python3", "irb", "pry", "lua", "R"]);

/** 输出截断上限（字符）——对齐 dsh 的 16000；超限时保留头尾各半（M2 决策：
 *  banner/路径线索在头部，错误与结论在尾部，只留尾会丢前者的可读性） */
const MAX_OUTPUT_CHARS = 16_000;

export interface BashToolOptions {
  /** 工作目录（shell 的初始 cwd） */
  cwd: string;
  /** 单命令超时毫秒，默认 120s */
  timeoutMs?: number;
  /** 系统级沙箱（M5 --sandbox seatbelt）：包装长驻 shell 的 spawn；
   *  会话内所有命令（含子进程）自动受限，越界失败信息照常走 marker 协议回喂模型 */
  sandbox?: SandboxWrapper;
  /** 已知凭证脱敏与环境净化策略（ADR-0010）：首次 16k 截断前脱敏，子进程环境剔除凭证变量 */
  redactor?: CredentialRedactor;
}

export class PersistentBashTool implements Tool {
  readonly name = "bash";
  readonly description = `Run commands in a persistent bash shell. State — including the current working directory, exported environment variables and background jobs — persists across calls, because it is the same shell process for the whole session.

Usage notes:
- Use this tool for terminal operations: building, running tests, git, installing packages, searching as a fallback. Prefer it for anything that needs executing code.
- DO NOT use it for reading, writing or editing files — use the str_replace_editor tool instead. Its output has line numbers and its edits are exact-match; grep/find/sed/echo through bash are error-prone substitutes.
- If multiple commands are independent, issue them as separate bash calls. If they depend on each other, chain them in one call with &&.
- Interactive commands (vim, less, top, ssh, mysql, bare python/node REPL...) are rejected — use non-interactive alternatives (cat or str_replace_editor view, head/tail, batch modes).
- Output longer than ${MAX_OUTPUT_CHARS} characters is truncated, keeping the FIRST and LAST halves. When you see a truncation notice, narrow the output with grep/head/tail or redirect to a file and view the relevant part.
- Non-zero exit codes are reported as an error with the exit code appended; fix the command or investigate the output before retrying blindly.`;

  readonly parameters = {
    type: "object",
    properties: {
      command: {
        type: "string",
        description: "The bash command to run. Relative paths resolve against the shell's current directory.",
      },
    },
    required: ["command"],
  } as const;

  private proc: ChildProcessWithoutNullStreams | null = null;
  private buffer = "";
  private stdoutChunks: string[] = [];
  private readonly timeoutMs: number;
  private readonly cwd: string;
  private readonly sandbox: SandboxWrapper | undefined;
  private readonly redactor: CredentialRedactor | undefined;

  constructor(options: BashToolOptions) {
    this.cwd = options.cwd;
    this.timeoutMs = options.timeoutMs ?? 120_000;
    this.sandbox = options.sandbox;
    this.redactor = options.redactor;
  }

  async invoke(input: Record<string, unknown>, ctx?: ToolInvokeContext): Promise<ToolOutput> {
    const command = input.command;
    if (typeof command !== "string" || command.trim().length === 0) {
      return { content: "Invalid input: `command` must be a non-empty string.", isError: true };
    }
    const guard = this.interactiveGuard(command);
    if (guard) return guard;
    if (ctx?.signal?.aborted) {
      return { content: "Command aborted by the user.", isError: true };
    }

    const id = randomUUID().replace(/-/g, "").slice(0, 12);
    // marker 自带前导换行：即使命令输出不以换行结尾，marker 也能独占一行
    const line = `\n__MO_END_${id}__`;
    const script = `{ ${command} ; } ; printf '\\n__MO_END_${id}__%s\\n' "$?"\n`;

    await this.ensureProcess();
    const proc = this.proc;
    if (!proc?.stdin || !proc.stdout) {
      return { content: "Internal error: shell is not running. Try again.", isError: true };
    }

    return await new Promise<ToolOutput>((resolve) => {
      let settled = false;
      const finish = (output: ToolOutput) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        proc.off("exit", onExit);
        resolve(output);
      };

      const timer = setTimeout(() => {
        // 超时：杀掉 shell（下次调用自动重启），报告部分输出并教模型缩小范围（dsh 文案语义）
        const partial = this.takeOutput(`\n__MO_END_${id}__`);
        this.killAndReset();
        finish({
          content:
            `Your command timed out after ${Math.round(this.timeoutMs / 1000)} seconds. Below is the partial output:\n` +
            `${this.truncate(partial)}\n\nThe shell has been reset (cwd/env from earlier calls are lost). ` +
            `Likely causes: a hanging/interactive process, or a long-running command. ` +
            `Fix the command, run it with a timeout (e.g. \`timeout 30 <cmd>\`), or narrow what you are waiting on.`,
          isError: true,
        });
      }, this.timeoutMs);

      const onExit = (code: number | null) => {
        // shell 本体退出（如模型跑了 exit）：清空状态，下次调用重启
        this.killAndReset();
        finish({
          content: `The persistent shell exited (code ${code ?? "unknown"}) — possibly you ran \`exit\` or killed it. The shell will restart on the next call; cwd/env did not persist.`,
          isError: true,
        });
      };
      proc.once("exit", onExit);

      this.waitForMarker(id, proc, (output, exitCode) => {
        const body = output.length > 0 ? this.truncate(output) : "(no output)";
        finish(
          exitCode === 0
            ? { content: body }
            : { content: `${body}\n[exit code: ${exitCode}]`, isError: true },
        );
      });

      proc.stdin.write(script, (err: Error | null | undefined) => {
        if (err) finish({ content: `Failed to write to shell stdin: ${String(err)}`, isError: true });
      });

      ctx?.signal?.addEventListener(
        "abort",
        () => {
          if (settled) return;
          this.killAndReset();
          finish({ content: "Command aborted by the user.", isError: true });
        },
        { once: true },
      );
    });
  }

  /** 在缓冲里等 marker 行出现；命中后切出输出与退出码，保留 marker 之后的残余给下一次调用 */
  private waitForMarker(
    id: string,
    proc: ChildProcessWithoutNullStreams,
    done: (output: string, exitCode: number) => void,
  ): void {
    const prefix = `\n__MO_END_${id}__`;
    const poll = () => {
      const at = this.buffer.indexOf(prefix);
      if (at === -1) {
        // 还没到：把「不可能再含 marker 的部分」移入可见输出防缓冲膨胀，继续等下一个 chunk
        this.drainIntoVisible();
        proc.stdout.once("data", poll);
        return;
      }
      // 命中：输出 = marker 之前的全部，退出码 = marker 行尾数字，残余留给下一次调用
      this.stdoutChunks.push(this.buffer.slice(0, at));
      const output = this.stdoutChunks.join("");
      this.stdoutChunks = [];
      const afterMarker = this.buffer.slice(at + prefix.length);
      const nl = afterMarker.indexOf("\n");
      const codeSpan = nl === -1 ? afterMarker : afterMarker.slice(0, nl);
      this.buffer = nl === -1 ? "" : afterMarker.slice(nl + 1);
      const exitCode = Number.parseInt(codeSpan.trim(), 10);
      done(output, Number.isNaN(exitCode) ? -1 : exitCode);
    };
    poll();
  }

  /** 把缓冲中「不可能再含 marker 的部分」移入可见输出，避免缓冲无限增长 */
  private drainIntoVisible(): void {
    // marker 最长 ~40 字符；保留尾部 128 字符足够安全
    if (this.buffer.length > 128) {
      this.stdoutChunks.push(this.buffer.slice(0, this.buffer.length - 128));
      this.buffer = this.buffer.slice(this.buffer.length - 128);
    }
  }

  private takeOutput(prefix: string): string {
    const at = this.buffer.indexOf(prefix);
    const out = at === -1 ? this.buffer : this.buffer.slice(0, at);
    this.buffer = at === -1 ? "" : this.buffer.slice(at);
    const all = this.stdoutChunks.join("") + out;
    this.stdoutChunks = [];
    return all;
  }

  private interactiveGuard(command: string): ToolOutput | null {
    const first = command.trim().split(/\s+/)[0] ?? "";
    const base = first.split("/").at(-1) ?? first;
    if (ALWAYS_INTERACTIVE.has(base)) {
      return {
        content:
          `Interactive command \`${base}\` is not allowed — it needs a TTY and would hang until timeout. ` +
          `Alternatives: view files with str_replace_editor (view), page output with head/tail, ` +
          `read docs with \`<cmd> --help\` or grep, run ssh/mysql in batch mode from a script.`,
        isError: true,
      };
    }
    if (BARE_REPL.has(base) && command.trim().split(/\s+/).length === 1) {
      return {
        content:
          `Bare \`${base}\` opens an interactive REPL and would hang. Pass a script (\`${base} script...\`) or \`-e/-c '<code>'\` instead.`,
        isError: true,
      };
    }
    return null;
  }

  private truncate(text: string): string {
    // ADR-0010：先脱敏再截断，避免跨 8k 切点残留半截凭证
    const safe = this.redactor ? this.redactor.redactText(text) : text;
    return truncateMiddle(
      safe,
      MAX_OUTPUT_CHARS,
      "output",
      "Narrow it down — grep for what you need, or use head/tail/sed -n 'N,Mp' to view a specific range.",
    );
  }

  private ensureProcess(): Promise<void> {
    if (this.proc && this.proc.exitCode === null && this.proc.stdin && !this.proc.stdin.destroyed) {
      return Promise.resolve();
    }
    this.proc = null;
    this.buffer = "";
    this.stdoutChunks = [];
    const argv = this.sandbox ? this.sandbox.wrap(["bash", "--noprofile", "--norc"]) : ["bash", "--noprofile", "--norc"];
    this.proc = spawn(argv[0]!, argv.slice(1), {
      cwd: this.cwd,
      env: { ...sanitizeChildEnv(process.env, this.redactor), TERM: "dumb" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.proc.stdout.setEncoding("utf8");
    this.proc.stderr.setEncoding("utf8");
    this.proc.stdout.on("data", (chunk: string) => {
      this.buffer += chunk;
    });
    // stderr 并入同一输出流（无 PTY 下顺序与终端略有差异，但错误信息模型必须能看到）
    this.proc.stderr.on("data", (chunk: string) => {
      this.buffer += chunk;
    });
    return new Promise((resolve, reject) => {
      const p = this.proc!;
      if (p.stdin && p.stdout) return resolve();
      p.once("error", reject);
    });
  }

  private killAndReset(): void {
    if (this.proc) {
      this.proc.removeAllListeners();
      this.proc.kill("SIGKILL");
      this.proc = null;
    }
    this.buffer = "";
    this.stdoutChunks = [];
  }
}
