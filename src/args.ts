import { redactArgToken, redactEmbeddedArgTokens } from "./security/credentials.ts";

/**
 * 命令行参数解析（从 cli.ts 抽出，保持行为不变）。
 */
export interface CliArgs {
  prompt?: string | undefined;
  yes: boolean;
  /** 界面实现：line（默认）| tui；print 与非 TTY 由装配层强制回退 line */
  ui?: "tui" | "line" | undefined;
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
  /** 内置运行形态（M4）：minimal | standard；与 --config 互斥 */
  presetName?: string | undefined;
  /** 自定义 preset 配置文件（M4，JSON；相对路径按启动目录解析） */
  configFile?: string | undefined;
  /** 插件模块路径（M4，可多次；加载即激活） */
  pluginFiles: string[];
  /** 权限模式（M5）：ask（默认）| auto | edit-only；与 --yes 互斥 */
  permission?: "ask" | "auto" | "edit-only" | undefined;
  /** 系统级沙箱（M5）：none（默认）| seatbelt（macOS） */
  sandbox?: "none" | "seatbelt" | undefined;
}

const DEFAULT_MODEL = "glm-5.3";

export const USAGE = `mo — minimal coding agent

用法：
  mo                 交互式 REPL（/exit 或 Ctrl-D 退出；Ctrl-C 中止当前回合）
  mo -p "<任务>"     一次性执行（eval/脚本用）
  mo --resume <file>      从 trace 文件恢复会话（进程被杀后无损续跑，同一条流续写）
  mo --fork <file> [--at <seq>]   从 trace 文件分叉出新会话（拷贝 seq<=N 前缀到新文件）
  mo --replay <file>      确定性验证：本地重放校验事件流（不调 API、不执行工具）
选项：
  --ui <m>           界面实现：line（默认）| tui（交互终端专用；-p/非 TTY 自动回退 line）
  --yes              所有工具自动放行（权限决策仍入 trace；与 --permission 互斥）
  --permission <m>   权限模式（M5）：ask（默认，逐次确认）| auto（白名单内放行）| edit-only（禁 shell，仅文件编辑）
  --sandbox <s>      系统级沙箱（M5）：none（默认）| seatbelt（macOS Seatbelt：工作区+/tmp 可写、网络禁、其余只读）
  --model <id>       模型 id（默认取 MO_MODEL，再默认 ${DEFAULT_MODEL}）
  --base-url <url>   API 端点（默认取 MO_BASE_URL，再默认 GLM Anthropic 兼容端点）
  --api-key <key>    API key（默认取 MO_API_KEY / ANTHROPIC_AUTH_TOKEN / ANTHROPIC_API_KEY，可写入仓库根 .env）
  --trace <file>     trace 文件路径（默认 <cwd>/traces/<sessionId>.jsonl；fork 缺省时即新流位置）
  --preset <name>    运行形态：minimal（bash+editor）| standard（全量，默认）
  --config <file>    自定义 preset（JSON；可 extends 继承内置，见 docs/plugins.md）
  --plugin <path>    加载插件模块（可多次；加载即激活，见 docs/plugins.md）
环境变量：MO_API_KEY / MO_BASE_URL / MO_MODEL（可持久化在仓库根的 .env 里，已有环境变量优先）
`;

/** 未知参数错误：由 cli.ts 捕获后打印用法并 exit(2)（ADR-0010：避免 `--api-key=<val>` 形态回显原文）。 */
export class UnknownArgError extends Error {
  readonly arg: string;

  constructor(arg: string) {
    const safeArg = redactEmbeddedArgTokens(redactArgToken(arg));
    super(`未知参数：${safeArg}`);
    this.name = "UnknownArgError";
    this.arg = safeArg;
  }
}

/** 必填参数值读取（第五轮评审 F4）：缺值或把下一个 flag 当值吞掉时立即报错——
 *  否则 `--resume` 单独出现会被当普通新会话启动，`--resume --yes` 会把 --yes 当文件路径。
 *  只拒绝 `--` 开头的值：单横杠开头的值对 -p（prompt 内容）是合法输入 */
const needValue = (flag: string, rest: string[]): string => {
  const value = rest.shift();
  if (value === undefined || value.startsWith("--")) {
    const shown = value === undefined ? "无" : redactArgToken(value);
    throw new UnknownArgError(`${flag} 需要一个参数值（当前拿到：${shown}）`);
  }
  return value;
};

export function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { yes: false, pluginFiles: [] };
  const rest = [...argv];
  while (rest.length > 0) {
    const arg = rest.shift()!;
    switch (arg) {
      case "-p":
      case "--print":
        args.prompt = needValue(arg, rest);
        break;
      case "--ui": {
        const value = needValue(arg, rest);
        if (value !== "tui" && value !== "line") {
          throw new UnknownArgError(`--ui 只接受 tui | line（当前拿到：${value}）`);
        }
        args.ui = value;
        break;
      }
      case "--yes":
      case "-y":
        args.yes = true;
        break;
      case "--model":
        args.model = needValue(arg, rest);
        break;
      case "--base-url":
        args.baseUrl = needValue(arg, rest);
        break;
      case "--api-key":
        args.apiKey = needValue(arg, rest);
        break;
      case "--trace":
        args.traceFile = needValue(arg, rest);
        break;
      case "--resume":
        args.resumeFile = needValue(arg, rest);
        break;
      case "--fork":
        args.forkFile = needValue(arg, rest);
        break;
      case "--at":
        args.forkAt = Number(needValue(arg, rest));
        break;
      case "--replay":
        args.replayFile = needValue(arg, rest);
        break;
      case "--preset":
        args.presetName = needValue(arg, rest);
        break;
      case "--config":
        args.configFile = needValue(arg, rest);
        break;
      case "--plugin":
        args.pluginFiles.push(needValue(arg, rest));
        break;
      case "--permission": {
        const value = needValue(arg, rest);
        if (value !== "ask" && value !== "auto" && value !== "edit-only") {
          throw new UnknownArgError(`--permission 只接受 ask | auto | edit-only（当前拿到：${value}）`);
        }
        args.permission = value;
        break;
      }
      case "--sandbox": {
        const value = needValue(arg, rest);
        if (value !== "none" && value !== "seatbelt") {
          throw new UnknownArgError(`--sandbox 只接受 none | seatbelt（当前拿到：${value}）`);
        }
        args.sandbox = value;
        break;
      }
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
  if (args.resumeFile && args.traceFile) {
    // resume 续写的就是原 trace 文件，--trace 无处安放；静默忽略会让用户误以为写进了新文件（第六轮评审 F2）。
    // --fork 与 --trace 是合法组合（显式分叉目标），见 cli.ts 的 explicitTarget
    throw new UnknownArgError("--resume 在原 trace 上续写，不支持 --trace（要新开文件请用 --fork --trace）");
  }
  if (args.replayFile && (args.resumeFile || args.forkFile || args.prompt !== undefined)) {
    throw new UnknownArgError("--replay 是独立验证模式，不与 --resume/--fork/-p 组合");
  }
  if (args.presetName !== undefined && args.configFile !== undefined) {
    throw new UnknownArgError("--preset 与 --config 互斥：内置形态用 --preset，自定义组合用 --config");
  }
  if (args.replayFile && (args.presetName !== undefined || args.configFile !== undefined || args.pluginFiles.length > 0)) {
    throw new UnknownArgError("--replay 是本地验证，不装配运行形态，不与 --preset/--config/--plugin 组合");
  }
  if (args.yes && args.permission !== undefined) {
    throw new UnknownArgError("--yes 是全放行档位，与 --permission 的模式化决策互斥；二选一");
  }
  if (args.replayFile && (args.permission !== undefined || args.sandbox !== undefined)) {
    throw new UnknownArgError("--replay 不执行工具，权限模式与沙箱无处生效，不与 --permission/--sandbox 组合");
  }
  if (args.forkAt !== undefined && !args.forkFile) {
    throw new UnknownArgError("--at 只能与 --fork 搭配使用");
  }
  if (args.forkAt !== undefined && (!Number.isInteger(args.forkAt) || args.forkAt < 1)) {
    throw new UnknownArgError("--at 必须是正整数事件 seq");
  }
  return args;
}
