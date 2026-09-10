/**
 * CLI 入口（ADR-0002：最薄的 stdin/stdout 实现）。
 *
 * 职责只有装配：解析参数 → 建事件日志/provider/工具/门禁/渲染 → 把它们交给 runLoop。
 * REPL 与 -p（一次性，eval 自动化用）两种入口共享同一内核。
 */
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { randomBytes } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { EventLog } from "./core/event-log.ts";
import { startSession } from "./core/session.ts";
import { forkToFile, readSessionStart, resumeSession } from "./core/resume.ts";
import type { SessionPresetSnapshot, TurnEndReason } from "./core/types.ts";
import { formatReplayReport, replayTrace } from "./core/replay.ts";
import { ContextManager, DEFAULT_COMPACT_AT_TOKENS, DEFAULT_KEEP_CHARS, makeProviderSummarizer } from "./core/context-manager.ts";
import { runTurn } from "./core/loop.ts";
import { AnthropicCompatProvider } from "./provider/anthropic.ts";
import { assembleTools, isBuiltinPreset, presetSnapshot, resolvePreset, verifySessionPreset, PresetError } from "./preset/assemble.ts";
import { AutoGate, type PermissionGate } from "./permissions/gate.ts";
import { ModeGate } from "./permissions/mode-gate.ts";
import { SeatbeltSandbox, checkSeatbeltAvailable, type SandboxWrapper } from "./permissions/seatbelt.ts";
import { CliRenderer } from "./render/cli.ts";
import type { Renderer } from "./render/types.ts";
import { LineFrontend } from "./frontend/line.ts";
import { TuiFrontend } from "./frontend/tui.ts";
import { buildSystemPrompt } from "./prompt.ts";
import { parseArgs, UnknownArgError, USAGE, type CliArgs } from "./args.ts";
import { loadDotEnv } from "./env.ts";

const DEFAULT_MODEL = "glm-5.3";

export interface UiSelectionResult {
  ui: "tui" | "line";
  reason: "explicit" | "default" | "print" | "non-tty";
}

/** 界面装配决策：TUI 只服务交互 REPL；print 与非 TTY 一律回退 line。 */
export function selectUi(
  args: Pick<CliArgs, "ui" | "prompt">,
  stdin: { isTTY?: boolean } = process.stdin,
  stdout: { isTTY?: boolean } = process.stdout,
): UiSelectionResult {
  if (args.prompt !== undefined) return { ui: "line", reason: "print" };
  if (args.ui !== "tui") return { ui: "line", reason: args.ui === undefined ? "default" : "explicit" };
  if (stdin.isTTY !== true || stdout.isTTY !== true) return { ui: "line", reason: "non-tty" };
  return { ui: "tui", reason: "explicit" };
}

/** 恢复/分叉时切回原会话的工作目录（评审 F2）：系统提示词声明的是原 cwd，
 *  工具若留在当前目录执行，模型会在错误的仓库里操作文件。目录已不存在则明确报错退出。 */
function chdirToSessionCwd(originalCwd: string): void {
  try {
    process.chdir(originalCwd);
  } catch {
    process.stderr.write(`原会话的工作目录已不存在：${originalCwd}\n（会话绑定该目录，无法安全恢复；请在原目录下重试或先重建该目录）\n`);
    process.exit(2);
  }
}

/** 环境变量值非法（第六轮评审 F1）：由 main 捕获后打印并 exit(2)，与 UnknownArgError 同模式 */
export class InvalidEnvValueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidEnvValueError";
  }
}

/** 数值环境变量解析（第六轮评审 F1）：MO_COMPACT_AT=50k 之类 typo 解析为 NaN 后，
 *  阈值比较恒 false、压缩被**静默禁用**且无任何告警——非法值必须当场报错退出。
 *  空串视为未配置（.env 模板残留），返回 fallback。 */
export function envPositiveInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new InvalidEnvValueError(`${name} 需要正整数，当前值「${raw}」无法解析`);
  }
  return value;
}

async function main(): Promise<void> {
  const nodeMajor = Number.parseInt(process.versions.node.split(".")[0] ?? "0", 10);
  if (nodeMajor < 22) {
    process.stderr.write(`mo 需要 Node ≥ 22（ADR-0001），当前 ${process.versions.node}\n`);
    process.exit(2);
  }
  let args: CliArgs;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    if (err instanceof UnknownArgError) {
      process.stderr.write(`${err.message}\n${USAGE}`);
      process.exit(2);
    }
    throw err;
  }
  // 仓库根的 .env 提供持久化配置（已被 gitignore；显式环境变量优先）
  // 用 fileURLToPath 而非 import.meta.dirname：后者 Node 20.11+ 才有，
  // 在 18 上是 undefined，会让 join 抛出难以定位的 TypeError
  loadDotEnv(join(fileURLToPath(new URL("../", import.meta.url)), ".env"));
  // 工具的实际工作目录：resume/fork 时会被切回原会话目录（chdirToSessionCwd）
  let cwd = process.cwd();

  // replay：本地确定性验证，不调 API 不执行工具，无需 API key（M2）
  if (args.replayFile) {
    try {
      const report = replayTrace(resolve(args.replayFile));
      process.stdout.write(formatReplayReport(report) + "\n");
      process.exit(report.ok ? 0 : 1);
    } catch (err) {
      process.stderr.write(`replay 失败：${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(1);
    }
  }

  const apiKey = args.apiKey ?? process.env.MO_API_KEY ?? process.env.ANTHROPIC_AUTH_TOKEN ?? process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    process.stderr.write("缺少 API key：在仓库根创建 .env 写入 MO_API_KEY=...（或设置环境变量，或用 --api-key 传入）\n");
    process.exit(2);
  }
  // preset 相关路径必须在任何 chdir 之前按**启动目录**解析（M2 fork --trace 的同款教训：
  // resume/fork 会切到原会话目录，之后相对路径语义就变了）
  const configFile = args.configFile !== undefined ? resolve(args.configFile) : undefined;
  const pluginFiles = args.pluginFiles.map((p) => resolve(p));
  /** 生效的内置 preset 名（--preset 显式传入；resume/fork 未显式时沿用原会话——见 applySessionPreset） */
  let presetName = args.presetName;
  let baseUrl = args.baseUrl ?? process.env.MO_BASE_URL ?? "https://open.bigmodel.cn/api/anthropic";
  // 数值配置尽早校验（第六轮评审 F1）：非法值在这里退出，而不是等到压缩静默失效时才发现
  let compactAtTokens: number;
  let compactKeepChars: number;
  try {
    compactAtTokens = envPositiveInt("MO_COMPACT_AT", DEFAULT_COMPACT_AT_TOKENS);
    compactKeepChars = envPositiveInt("MO_COMPACT_KEEP_CHARS", DEFAULT_KEEP_CHARS);
  } catch (err) {
    if (err instanceof InvalidEnvValueError) {
      process.stderr.write(`${err.message}\n`);
      process.exit(2);
    }
    throw err;
  }
  // 模型解析：resume/fork 时沿用原 trace 的 session/start.model（第五轮评审 F3）——
  // 环境变量或默认值变化会造成静默模型漂移，systemPrompt 声明旧模型而实际用新模型，
  // 事件流也无法解释；显式 --model 与原模型不同则明确拒绝
  let model = args.model ?? process.env.MO_MODEL ?? DEFAULT_MODEL;

  const sessionId = `${new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14)}-${randomBytes(3).toString("hex")}`;

  // 装配（依赖全部在此注入，内核零感知）。
  // resume/fork 共用 EventLog({load:true}) 启动路径（M2），systemPrompt 沿用流中
  // session/start 落盘的版本（日志=事实：重新生成会让日期等会话期信息与记录不一致）。
  // 恢复还必须回到原会话的工作目录（评审 F2）：系统提示词声明的是原 cwd，
  // 工具若在当前目录执行，模型会在错误的仓库里操作文件。
  // 注意 traceFile 必须在此之前完成绝对路径解析（resolve）——chdir 之后相对路径语义就变了。
  let traceFile: string;
  let log: EventLog;
  let systemPrompt: string | undefined;
  let resumeBanner = "";
  /** 原会话的 preset 快照（resume/fork 有值；新会话 undefined） */
  let sessionPreset: SessionPresetSnapshot | undefined;

  /** 恢复/分叉的模型沿用策略（第五轮评审 F3）：默认用原 trace 的 start.model；
   *  显式 --model 与原模型不同时明确拒绝——静默切换会让 systemPrompt 的模型声明
   *  与实际 provider 不符且事件流无审计记录 */
  const applySessionModel = (start: { model?: string }): void => {
    if (args.model !== undefined && start.model !== undefined && args.model !== start.model) {
      process.stderr.write(`恢复/分叉不支持切换模型：原会话是 ${start.model}，传入 --model ${args.model}。\n（日志=事实：systemPrompt 与事件流都绑定原模型；确需换模型请开新会话）\n`);
      process.exit(2);
    }
    if (start.model !== undefined) model = start.model;
  };

  /** 恢复/分叉的端点沿用策略（M2 round6 记录、M3 落地；与 applySessionModel 同模式）：
   *  显式 --base-url 与原 trace 的 session/start.baseUrl 不同时明确拒绝——静默换端点
   *  会让后续调用打到另一个服务而无审计痕迹；未显式传入时沿用原端点（防 env 漂移）。
   *  旧流无此字段 = 未记录，不拒绝也不沿用 */
  const applySessionBaseUrl = (start: { baseUrl?: string }): void => {
    if (args.baseUrl !== undefined && start.baseUrl !== undefined && args.baseUrl !== start.baseUrl) {
      process.stderr.write(`恢复/分叉不支持切换端点：原会话是 ${start.baseUrl}，传入 --base-url ${args.baseUrl}。\n（日志=事实；确需换端点请开新会话）\n`);
      process.exit(2);
    }
    if (args.baseUrl === undefined && start.baseUrl !== undefined) baseUrl = start.baseUrl;
  };

  /** 恢复/分叉的 preset 沿用策略（M4，与 model/baseUrl 同模式）：未显式传入时
   *  沿用原会话的内置 preset 名；原会话是自定义 preset 时无法按名重建
   *  （trace 存名单快照，不存路径与工厂），要求显式传回 --config。
   *  工具名单一致性由装配后的 verifySessionPreset 统一校验（含显式传入的情况）。 */
  const applySessionPreset = (start: { preset?: SessionPresetSnapshot }): void => {
    sessionPreset = start.preset;
    if (start.preset !== undefined && presetName === undefined && configFile === undefined) {
      if (!isBuiltinPreset(start.preset.name)) {
        process.stderr.write(
          `原会话使用自定义 preset「${start.preset.name}」，无法按名重建（trace 只记名单快照）。\n` +
          `（续写请显式传回 --config <同一份配置>；确需换形态请开新会话）\n`,
        );
        process.exit(2);
      }
      presetName = start.preset.name;
    }
  };

  if (args.resumeFile) {
    // 先只读校验原 cwd 并切换（第三轮评审 F3）：失败必须发生在任何 trace 写入之前，
    // 否则 trace 里会留下「成功恢复」的假象事件
    traceFile = resolve(args.resumeFile);
    const start = readSessionStart(traceFile);
    chdirToSessionCwd(start.cwd);
    cwd = start.cwd;
    applySessionModel(start);
    applySessionBaseUrl(start);
    applySessionPreset(start);
    log = new EventLog(traceFile, { load: true });
    const outcome = resumeSession(log, { reason: "resume" });
    systemPrompt = outcome.systemPrompt;
    resumeBanner = `已恢复会话 ${outcome.originalSessionId} · 加载 ${outcome.eventsLoaded} 事件` +
      (outcome.unknownResults.length > 0 ? ` · 合成 ${outcome.unknownResults.length} 条未知结果` : "");
  } else if (args.forkFile) {
    // 同上：先校验源 trace 的原 cwd，再创建目标文件（失败不留半成品）。
    // 显式 --trace 的相对路径必须在 chdir **之前**按启动目录解析——
    // 否则用户在 A 目录传 ./fork.jsonl，文件会落到原会话目录 B（第四轮评审 F3）；
    // 默认路径（未显式指定）仍按原会话目录生成——新会话与原会话同仓库；
    // 目录由 forkToFile/EventLog 构造器按需创建（cli 层已不做无条件 mkdir——第六轮评审 F3）
    const source = resolve(args.forkFile);
    const explicitTarget = args.traceFile !== undefined ? resolve(cwd, args.traceFile) : undefined;
    const start = readSessionStart(source);
    chdirToSessionCwd(start.cwd);
    cwd = start.cwd;
    applySessionModel(start);
    applySessionBaseUrl(start);
    applySessionPreset(start);
    traceFile = explicitTarget ?? join(cwd, "traces", `${sessionId}.jsonl`);
    const copied = forkToFile(source, traceFile, args.forkAt);
    log = new EventLog(traceFile, { load: true });
    const outcome = resumeSession(log, { reason: "fork", ...(args.forkAt !== undefined ? { forkAtSeq: args.forkAt } : {}) });
    systemPrompt = outcome.systemPrompt;
    resumeBanner = `已分叉新会话（源 ${source} · 拷贝 ${copied} 事件）`;
  } else {
    traceFile = args.traceFile
      ? resolve(args.traceFile)
      : join(cwd, "traces", `${sessionId}.jsonl`);
    log = new EventLog(traceFile);
  }
  const mode = args.prompt !== undefined ? "print" : "repl";

  // 前端驱动器拥有唯一的输入循环与终端生命周期（ADR-0009）。
  // runTurn 回调到真正 run() 时才会调用，因此可以引用后方才装配完成的内核依赖。
  const uiSelection = selectUi(args);
  if (uiSelection.reason === "non-tty") {
    process.stderr.write("当前环境不是交互终端，--ui tui 已自动回退 line。\n");
  }
  const frontend: LineFrontend | TuiFrontend =
    uiSelection.ui === "tui"
      ? new TuiFrontend({
          log,
          runTurn: (text, signal) => runOneTurn(text, signal),
        })
      : new LineFrontend({
          log,
          createRenderer: (rl) => new CliRenderer(rl),
          runTurn: (text, signal) => runOneTurn(text, signal),
        });
  // 装配层只认 Renderer 接口（M4 可替换件之一；换 TUI/Web 新增实现即可）
  const renderer: Renderer = frontend.renderer;
  const provider = new AnthropicCompatProvider({ apiKey, baseUrl, model });
  // 权限门禁（M5）：--yes 全放行（eval 自动化）；否则按权限模式走规则引擎 + 模式处置矩阵。
  // 规则引擎的工作区 = 会话 cwd，家目录用于敏感路径判定（~/.ssh 等）。
  const gate: PermissionGate = args.yes
    ? new AutoGate()
    : new ModeGate(args.permission ?? "ask", renderer.ask, { cwd, home: homedir() });
  // 系统级沙箱（M5，与权限模式正交）：--sandbox seatbelt 时包装 bash 的 spawn。
  // 不可用即明确报错退出，不静默降级（沙箱是安全边界，静默降级 = 假装安全）。
  let sandbox: SandboxWrapper | undefined;
  if (args.sandbox === "seatbelt") {
    checkSeatbeltAvailable();
    sandbox = new SeatbeltSandbox({ cwd, home: homedir() });
  }

  // 运行形态装配（M4）：preset 声明（纯数据）→ 插件装配期加载 → 工具实例化。
  // loop 只认注入的 Tool[] 与 LoopDeps 既有字段（maxIterations/maxTokens 由
  // LoopPolicy 展开）——preset 的存在对内核不可见，「不改核心代码切形态」在此落点。
  // resume/fork 在此校验原会话快照：name 或工具名单不一致即拒绝（恢复清单模式）。
  let resolved;
  try {
    resolved = await resolvePreset({ presetName, configFile, pluginFiles });
    verifySessionPreset(sessionPreset, resolved.config);
  } catch (err) {
    if (err instanceof PresetError) {
      process.stderr.write(`${err.message}\n`);
      process.exit(2);
    }
    throw err;
  }
  // 新会话的系统提示词按 preset 变体生成（v1=minimal / v2=standard）；
  // resume/fork 沿用流中 session/start 落盘的原文（日志=事实）
  if (systemPrompt === undefined) systemPrompt = buildSystemPrompt(cwd, model, resolved.config.prompt);
  // 工具集全权由 preset 决定（catalog + 插件 → 工厂实例化；子集先于主集，
  // agent 工厂经 ctx.subagentTools 消费——见 preset/assemble.ts）
  const { tools } = assembleTools(resolved, {
    cwd,
    sessionId,
    log,
    provider,
    gate,
    ...(sandbox !== undefined ? { sandbox } : {}),
    subagentTools: [],
    compactAtTokens,
    keepChars: compactKeepChars,
    loop: resolved.config.loop,
  });
  const contextManager = new ContextManager(log, {
    compactAtTokens,
    keepChars: compactKeepChars,
    summarize: makeProviderSummarizer(provider),
  });

  if (!args.resumeFile && !args.forkFile) {
    startSession(log, { sessionId, providerName: provider.name, model, cwd, mode, systemPrompt, baseUrl, preset: presetSnapshot(resolved.config) });
  }

  const runOneTurn = async (userText: string, signal: AbortSignal): Promise<TurnEndReason> => {
    log.append("user/message", { message: { role: "user", content: userText } });
    return await runTurn(
      {
        log,
        contextManager,
        provider,
        tools,
        gate,
        systemPrompt,
        // LoopPolicy（M4）展开进 LoopDeps 既有字段——loop 对 preset 零感知
        maxIterations: resolved.config.loop.maxIterations,
        maxTokens: resolved.config.loop.maxTokens,
      },
      signal,
    );
  };

  const exitCode = await frontend.run({
    mode,
    model,
    presetName: resolved.config.name,
    traceFile,
    ...(resumeBanner !== "" ? { resumeBanner } : {}),
    ...(args.prompt !== undefined ? { prompt: args.prompt } : {}),
  });
  // 旧 CLI 在 print/REPL 结束时都会显式退出。P1 迁移后若改成自然退出，
  // provider 的 HTTP keep-alive 等残留句柄会让已完成进程挂到 eval timeout；
  // 因此前端清理完成后仍由 CLI 入口立即退出（eval trace 已复现：turn/end
  // completed 后外层 600s 超时）。
  process.exit(exitCode ?? 0);
}

// 仅直执行时跑 main（测试 import 本模块时 argv[1] 不是 cli.ts，不触发装配与进程退出）
const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invokedDirectly) {
  main().catch((err) => {
    process.stderr.write(`致命错误：${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
    process.exit(1);
  });
}
