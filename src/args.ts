/**
 * 命令行参数解析（从 cli.ts 抽出，保持行为不变）。
 */
export interface CliArgs {
  prompt?: string | undefined;
  yes: boolean;
  model?: string | undefined;
  baseUrl?: string | undefined;
  apiKey?: string | undefined;
  traceFile?: string | undefined;
}

const DEFAULT_MODEL = "glm-5.3";

export const USAGE = `mo — minimal coding agent（学习项目）

用法：
  mo                 交互式 REPL（/exit 或 Ctrl-D 退出；Ctrl-C 中止当前回合）
  mo -p "<任务>"     一次性执行（eval/脚本用）
选项：
  --yes              所有工具自动放行（权限决策仍入 trace）
  --model <id>       模型 id（默认取 MO_MODEL，再默认 ${DEFAULT_MODEL}）
  --base-url <url>   API 端点（默认取 MO_BASE_URL，再默认 GLM Anthropic 兼容端点）
  --api-key <key>    API key（默认取 MO_API_KEY / ANTHROPIC_AUTH_TOKEN / ANTHROPIC_API_KEY，可写入仓库根 .env）
  --trace <file>     trace 文件路径（默认 <cwd>/traces/<sessionId>.jsonl）
环境变量：MO_API_KEY / MO_BASE_URL / MO_MODEL（可持久化在仓库根的 .env 里，已有环境变量优先）
`;

/** 未知参数错误：由 cli.ts 捕获后打印用法并 exit(2)。 */
export class UnknownArgError extends Error {
  readonly arg: string;

  constructor(arg: string) {
    super(`未知参数：${arg}`);
    this.name = "UnknownArgError";
    this.arg = arg;
  }
}

export function parseArgs(argv: string[]): CliArgs {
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
        throw new UnknownArgError(arg);
    }
  }
  return args;
}
