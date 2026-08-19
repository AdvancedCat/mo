/**
 * CLI 入口（ADR-0002：最薄的 stdin/stdout 实现）。
 *
 * 职责只有装配：解析参数 → 建事件日志/provider/工具/门禁/渲染 → 把它们交给 runLoop。
 * REPL 与 -p（一次性，eval 自动化用）两种入口共享同一内核。
 */
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import readline from "node:readline";
import { randomBytes } from "node:crypto";
import { EventLog } from "./core/event-log.ts";
import { runTurn } from "./core/loop.ts";
import { AnthropicCompatProvider } from "./provider/anthropic.ts";
import { PersistentBashTool } from "./tools/bash.ts";
import { StrReplaceEditorTool } from "./tools/str-replace-editor.ts";
import { AutoGate, CliGate, type PermissionGate } from "./permissions/gate.ts";
import { CliRenderer } from "./render/cli.ts";
import { buildSystemPrompt } from "./prompt.ts";

interface CliArgs {
  prompt?: string | undefined;
  yes: boolean;
  model?: string | undefined;
  baseUrl?: string | undefined;
  apiKey?: string | undefined;
  traceFile?: string | undefined;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { yes: false };
  const rest = [...argv];
  while (rest.length > 0) {
    const arg = rest.shift()!;
    switch (arg) {
      case "-p":
      case "--print":
        args.prompt = rest.shift();
        break;
      case "--yes":
      case "-y":
        args.yes = true;
        break;
      case "--model":
        args.model = rest.shift();
        break;
      case "--base-url":
        args.baseUrl = rest.shift();
        break;
      case "--api-key":
        args.apiKey = rest.shift();
        break;
      case "--trace":
        args.traceFile = rest.shift();
        break;
      case "--help":
      case "-h":
        process.stdout.write(USAGE);
        process.exit(0);
        break;
      default:
        process.stderr.write(`未知参数：${arg}\n${USAGE}`);
        process.exit(2);
    }
  }
  return args;
}

const DEFAULT_MODEL = "glm-5.3";

const USAGE = `mo — minimal coding agent（学习项目）

用法：
  mo                 交互式 REPL（/exit 或 Ctrl-D 退出；Ctrl-C 中止当前回合）
  mo -p "<任务>"     一次性执行（eval/脚本用）
选项：
  --yes              所有工具自动放行（权限决策仍入 trace）
  --model <id>       模型 id（默认取 MO_MODEL，再默认 ${DEFAULT_MODEL}）
  --base-url <url>   API 端点（默认取 MO_BASE_URL，再默认 GLM Anthropic 兼容端点）
  --api-key <key>    API key（默认取 MO_API_KEY / ANTHROPIC_AUTH_TOKEN / ANTHROPIC_API_KEY）
  --trace <file>     trace 文件路径（默认 <cwd>/traces/<sessionId>.jsonl）
环境变量：MO_API_KEY / MO_BASE_URL / MO_MODEL
`;

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const cwd = process.cwd();
  const apiKey = args.apiKey ?? process.env.MO_API_KEY ?? process.env.ANTHROPIC_AUTH_TOKEN ?? process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    process.stderr.write("缺少 API key：设置 MO_API_KEY（或 ANTHROPIC_API_KEY），或用 --api-key 传入\n");
    process.exit(2);
  }
  const baseUrl = args.baseUrl ?? process.env.MO_BASE_URL ?? "https://open.bigmodel.cn/api/anthropic";
  const model = args.model ?? process.env.MO_MODEL ?? DEFAULT_MODEL;

  const sessionId = `${new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14)}-${randomBytes(3).toString("hex")}`;
  const traceFile = args.traceFile
    ? resolve(args.traceFile)
    : (() => {
        mkdirSync(join(cwd, "traces"), { recursive: true });
        return join(cwd, "traces", `${sessionId}.jsonl`);
      })();

  // 装配（依赖全部在此注入，内核零感知）
  const log = new EventLog(traceFile);
  const renderer = new CliRenderer();
  log.subscribe((event) => renderer.handle(event));
  const provider = new AnthropicCompatProvider({ apiKey, baseUrl, model });
  const tools = [new PersistentBashTool({ cwd }), new StrReplaceEditorTool({ cwd })];
  const gate: PermissionGate = args.yes ? new AutoGate() : new CliGate(renderer.ask);
  const systemPrompt = buildSystemPrompt(cwd, model);
  const mode = args.prompt !== undefined ? "print" : "repl";

  log.append("session/start", { sessionId, provider: provider.name, model, cwd, mode });

  let turnController: AbortController | null = null;
  process.on("SIGINT", () => {
    // 回合进行中：中止当前回合；空闲（REPL 等待输入由 readline 处理）：这里兜底退出
    if (turnController) turnController.abort();
    else process.exit(130);
  });

  const runOneTurn = async (userText: string): Promise<string> => {
    log.append("user/message", { message: { role: "user", content: userText } });
    turnController = new AbortController();
    try {
      const reason = await runTurn(
        { log, provider, tools, gate, systemPrompt },
        turnController.signal,
      );
      return reason;
    } finally {
      turnController = null;
    }
  };

  if (mode === "print") {
    const reason = await runOneTurn(args.prompt!);
    process.stdout.write(`\n[trace: ${traceFile} · turn: ${reason}]\n`);
    process.exit(reason === "completed" ? 0 : 1);
  }

  // REPL
  process.stdout.write(`mo 已启动 · ${model} · trace: ${traceFile}\n（/exit 退出 · Ctrl-C 中止当前回合）\n`);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: "❯ " });
  rl.on("SIGINT", () => {
    if (turnController) turnController.abort();
    else {
      process.stdout.write("\n再见\n");
      process.exit(0);
    }
  });
  rl.on("line", async (line) => {
    const text = line.trim();
    if (text === "/exit" || text === "exit") {
      rl.close();
      process.exit(0);
    }
    if (text.length === 0) {
      rl.prompt();
      return;
    }
    rl.pause();
    try {
      await runOneTurn(text);
    } finally {
      rl.resume();
      rl.prompt();
    }
  });
  rl.on("close", () => process.exit(0));
  rl.prompt();
}

main().catch((err) => {
  process.stderr.write(`致命错误：${String(err)}\n`);
  process.exit(1);
});
