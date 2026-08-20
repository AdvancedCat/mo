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
  /** 从既有 trace 文件恢复会话（M2）：同一条流续写 */
  resumeFile?: string | undefined;
  /** 从既有 trace 文件分叉（M2）：拷贝前缀到新文件 */
  forkFile?: string | undefined;
  /** fork 切点（事件 seq）：保留 seq <= at 的前缀；缺省 = 整条流 */
  forkAt?: number | undefined;
  /** 确定性验证器（M2）：本地重放校验，不调 API 不执行工具 */
  replayFile?: string | undefined;
}

const DEFAULT_MODEL = "glm-5.3";

export const USAGE = `mo — minimal coding agent（学习项目）

用法：
  mo                 交互式 REPL（/exit 或 Ctrl-D 退出；Ctrl-C 中止当前回合）
  mo -p "<任务>"     一次性执行（eval/脚本用）
  mo --resume <file>      从 trace 文件恢复会话（进程被杀后无损续跑，同一条流续写）
  mo --fork <file> [--at <seq>]   从 trace 文件分叉出新会话（拷贝 seq<=N 前缀到新文件）
  mo --replay <file>      确定性验证：本地重放校验事件流（不调 API、不执行工具）
选项：
  --yes              所有工具自动放行（权限决策仍入 trace）
  --model <id>       模型 id（默认取 MO_MODEL，再默认 ${DEFAULT_MODEL}）
  --base-url <url>   API 端点（默认取 MO_BASE_URL，再默认 GLM Anthropic 兼容端点）
  --api-key <key>    API key（默认取 MO_API_KEY / ANTHROPIC_AUTH_TOKEN / ANTHROPIC_API_KEY，可写入仓库根 .env）
  --trace <file>     trace 文件路径（默认 <cwd>/traces/<sessionId>.jsonl；fork 缺省时即新流位置）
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
      case "--resume":
        args.resumeFile = rest.shift();
        break;
      case "--fork":
        args.forkFile = rest.shift();
        break;
      case "--at":
        args.forkAt = Number(rest.shift());
        break;
      case "--replay":
        args.replayFile = rest.shift();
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
  if (args.resumeFile && args.forkFile) {
    throw new UnknownArgError("--resume 与 --fork 互斥，一次只能选一种启动方式");
  }
  if (args.replayFile && (args.resumeFile || args.forkFile || args.prompt !== undefined)) {
    throw new UnknownArgError("--replay 是独立验证模式，不与 --resume/--fork/-p 组合");
  }
  if (args.forkAt !== undefined && !args.forkFile) {
    throw new UnknownArgError("--at 只能与 --fork 搭配使用");
  }
  if (args.forkAt !== undefined && (!Number.isInteger(args.forkAt) || args.forkAt < 1)) {
    throw new UnknownArgError("--at 必须是正整数事件 seq");
  }
  return args;
}
