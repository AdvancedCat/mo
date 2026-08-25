/**
 * preset 装配（M4）：resolve（数据合并 + 插件加载）→ assemble（实例化）。
 *
 * 两步分离的原因：resolve 是 async（import 插件模块）且纯数据（可单测、
 * 可在 chdir 后安全执行）；assemble 是同步实例化，依赖 cli 已备好的
 * ToolContext（cwd 已切到会话目录）。**相对路径必须在 chdir 之前由 cli
 * 按启动目录 resolve 成绝对路径再传入**（M2 fork --trace 的同款教训）。
 *
 * 「不改核心代码切运行形态」的落点：本文件产出 Tool[] 与 LoopPolicy，
 * 注入 LoopDeps 既有字段——loop.ts 零感知 preset 的存在。
 */
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { Tool } from "../tools/types.ts";
import { ToolRegistry } from "../tools/registry.ts";
import { BUILTIN_PRESETS, DEFAULT_PRESET } from "./presets.ts";
import { BUILTIN_TOOLS } from "./catalog.ts";
import type { MoPlugin, PresetConfig, ToolContext, ToolFactory, UserPresetFile } from "./types.ts";
import type { SessionPresetSnapshot } from "../core/types.ts";

export interface PresetSelection {
  /** --preset（内置名） */
  presetName?: string | undefined;
  /** --config（绝对路径；相对路径由 cli 在 chdir 前按启动目录 resolve） */
  configFile?: string | undefined;
  /** --plugin（绝对路径；同上） */
  pluginFiles: string[];
}

export interface ResolvedPreset {
  config: PresetConfig;
  /** 插件注册的工具名 → 工厂（与 BUILTIN_TOOLS 合并即完整目录） */
  pluginTools: Map<string, ToolFactory>;
}

/** preset 配置类错误：cli 捕获后打印并 exit(2)（与 UnknownArgError 同模式） */
export class PresetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PresetError";
  }
}

/** resolve：合并配置 + 装配期加载插件，产出最终形态数据与插件工厂表 */
export async function resolvePreset(sel: PresetSelection): Promise<ResolvedPreset> {
  if (sel.presetName !== undefined && sel.configFile !== undefined) {
    throw new PresetError("--preset 与 --config 互斥：内置形态用 --preset，自定义组合用 --config");
  }

  let config: PresetConfig;
  let configDir: string | undefined;
  if (sel.configFile !== undefined) {
    const user = await loadUserPresetFile(sel.configFile);
    const base = BUILTIN_PRESETS[user.extends ?? DEFAULT_PRESET];
    if (base === undefined) throw new PresetError(`--config 的 extends「${user.extends}」不是内置 preset（minimal | standard）`);
    // 显式拷贝数组与对象：直接引用 base 的字段会让后续「加载即激活」的 push
    // 污染内置 preset 常量（测试已抓到一次；装配层不得改写任何共享常量）
    config = {
      name: user.name,
      tools: [...(user.tools ?? base.tools)],
      subagentTools: [...(user.subagentTools ?? base.subagentTools)],
      plugins: [...(base.plugins ?? []), ...(user.plugins ?? [])],
      loop: { ...(user.loop ?? base.loop) },
      prompt: user.prompt ?? base.prompt,
    };
    configDir = dirname(sel.configFile);
  } else {
    const name = sel.presetName ?? DEFAULT_PRESET;
    const builtin = BUILTIN_PRESETS[name];
    if (builtin === undefined) {
      throw new PresetError(`未知 preset「${name}」（内置：minimal | standard；自定义组合用 --config <file.json>）`);
    }
    config = structuredClone(builtin);
  }

  // 插件路径：config 内声明的相对 config 文件解析；--plugin 直传的已是绝对路径
  const pluginPaths = [
    ...(config.plugins ?? []).map((p) => (configDir !== undefined ? resolve(configDir, p) : resolve(p))),
    ...sel.pluginFiles,
  ];

  const pluginTools = new Map<string, ToolFactory>();
  for (const path of pluginPaths) {
    const plugin = await loadPlugin(path);
    for (const factory of plugin.tools) {
      // 先实例化一个探针拿工具名（工厂本身不携带名字）——探针 ctx 全量依赖，
      // 此时还没有；工厂约定为「构造时不用 ctx 之外的状态、名字静态可知」，
      // 探针用一个空壳 ctx 触发构造，产物只读 name。违反约定的工厂会在这里炸出
      // （比运行 loop 时炸好）。目录重名（内置或另一插件）在此拒绝。
      const probe = factory(EMPTY_PROBE_CONTEXT);
      assertToolShape(probe, `插件 ${plugin.name}（${path}）`);
      if (BUILTIN_TOOLS[probe.name] !== undefined || pluginTools.has(probe.name)) {
        throw new PresetError(`插件 ${plugin.name} 的工具「${probe.name}」与已有工具重名（内置或另一插件）`);
      }
      pluginTools.set(probe.name, factory);
      // 加载即激活：插件工具追加进主集名单（subagentTools 不动——插件默认只进主上下文）
      if (!config.tools.includes(probe.name)) config.tools.push(probe.name);
    }
  }
  return { config, pluginTools };
}

/** 探针 ctx：仅用于触发工厂构造读取静态元数据；依赖真实 ctx 的工厂（如 agent）
 *  不在插件路径上，若误用会在这里抛出——装配期错误不当静默 */
const EMPTY_PROBE_CONTEXT = {
  cwd: "",
  sessionId: "",
  log: null as never,
  provider: null as never,
  gate: null as never,
  subagentTools: [],
  compactAtTokens: 0,
  keepChars: 0,
  loop: { maxIterations: 40, maxTokens: 8192 },
};

async function loadUserPresetFile(path: string): Promise<UserPresetFile> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (err) {
    throw new PresetError(`无法读取 preset 配置 ${path}：${err instanceof Error ? err.message : String(err)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new PresetError(`preset 配置不是合法 JSON：${path}（${err instanceof Error ? err.message : String(err)}）`);
  }
  const u = parsed as Partial<UserPresetFile>;
  if (typeof u.name !== "string" || u.name.length === 0) throw new PresetError(`preset 配置缺少 name 字段：${path}`);
  for (const key of ["tools", "subagentTools", "plugins"] as const) {
    const v = u[key];
    if (v !== undefined && (!Array.isArray(v) || v.some((x) => typeof x !== "string"))) {
      throw new PresetError(`preset 配置的 ${key} 必须是字符串数组：${path}`);
    }
  }
  if (u.loop !== undefined) {
    const { maxIterations, maxTokens } = u.loop;
    for (const [k, v] of [["maxIterations", maxIterations], ["maxTokens", maxTokens]] as const) {
      if (!Number.isInteger(v) || (v as number) <= 0) throw new PresetError(`preset 配置的 loop.${k} 需要正整数：${path}`);
    }
  }
  if (u.prompt !== undefined && u.prompt !== "v1" && u.prompt !== "v2") {
    throw new PresetError(`preset 配置的 prompt 只支持 v1 | v2：${path}（当前 ${u.prompt}）`);
  }
  return u as UserPresetFile;
}

/** 装配期 import 插件模块并做结构校验（鸭子类型：插件零依赖 mo 的类型） */
async function loadPlugin(path: string): Promise<MoPlugin> {
  let mod: unknown;
  try {
    mod = await import(pathToFileUrlStr(path));
  } catch (err) {
    throw new PresetError(`插件加载失败 ${path}：${err instanceof Error ? err.message : String(err)}`);
  }
  const plugin = (mod as { default?: unknown }).default;
  if (plugin === undefined || typeof plugin !== "object") {
    throw new PresetError(`插件 ${path} 缺少 default export（期望 export default { name, tools }）`);
  }
  const p = plugin as Partial<MoPlugin>;
  if (typeof p.name !== "string" || p.name.length === 0) {
    throw new PresetError(`插件 ${path} 的 default.name 必须是非空字符串`);
  }
  if (!Array.isArray(p.tools) || p.tools.length === 0 || p.tools.some((f) => typeof f !== "function")) {
    throw new PresetError(`插件 ${p.name}（${path}）的 default.tools 必须是非空的工厂函数数组`);
  }
  return p as MoPlugin;
}

function pathToFileUrlStr(path: string): string {
  // Windows 盘符路径需要 file URL；POSIX 下 import() 也接受绝对路径，统一走 URL 最稳
  return new URL(`file://${encodeURI(path)}`).href;
}

/** 工厂产物的基本形状校验：烂插件在装配期炸，不留到 loop 内 */
function assertToolShape(tool: unknown, origin: string): void {
  const t = tool as Partial<Tool>;
  if (
    typeof t?.name !== "string" || t.name.length === 0 ||
    typeof t?.description !== "string" ||
    t?.parameters === null || typeof t?.parameters !== "object" ||
    typeof t?.invoke !== "function"
  ) {
    throw new PresetError(`${origin} 的工具产物不符合 Tool 接口（name / description / parameters / invoke）`);
  }
}

export interface AssembledTools {
  tools: Tool[];
  subagentTools: Tool[];
}

/** assemble：按名单实例化子集与主集（顺序固定：子集先——agent 工厂消费它） */
export function assembleTools(resolved: ResolvedPreset, ctx: ToolContext): AssembledTools {
  const catalog: Record<string, ToolFactory> = { ...BUILTIN_TOOLS, ...Object.fromEntries(resolved.pluginTools) };
  const { config } = resolved;

  // 名单静态校验（在实例化之前把配置错误全部暴露）
  if (config.subagentTools.includes("agent")) {
    throw new PresetError("subagentTools 不得包含 agent——子 agent 派生子 agent 会无限递归（M3 写死子集的保证，配置化后显式化）");
  }
  for (const [label, list] of [["tools", config.tools], ["subagentTools", config.subagentTools]] as const) {
    if (new Set(list).size !== list.length) {
      throw new PresetError(`preset「${config.name}」的 ${label} 存在重复项`);
    }
    for (const name of list) {
      if (catalog[name] === undefined) {
        throw new PresetError(`preset「${config.name}」引用了未知工具「${name}」（内置：${Object.keys(BUILTIN_TOOLS).join(" | ")}；其余需经插件注册）`);
      }
    }
  }

  // 子集先实例化（agent 工厂经 ctx.subagentTools 消费）
  const subagentTools = instantiate(config.subagentTools, catalog, ctx);
  const mainCtx: ToolContext = { ...ctx, subagentTools };
  // 经 ToolRegistry 组装（M3 语义延续）：重名在装配期抛错，不静默覆盖
  const registry = new ToolRegistry();
  for (const tool of instantiate(config.tools, catalog, mainCtx)) registry.register(tool);
  return { tools: registry.tools(), subagentTools };
}

function instantiate(names: string[], catalog: Record<string, ToolFactory>, ctx: ToolContext): Tool[] {
  return names.map((name) => {
    const tool = catalog[name]!(ctx);
    assertToolShape(tool, `工具 ${name}`);
    return tool;
  });
}

/** resume/fork 的 preset 沿用校验（M2 恢复清单模式：要么沿用、要么显式拒绝）。
 *  返回 null = 旧流未记录 preset（宽容，不校验）；抛 PresetError = 明确拒绝。 */
export function verifySessionPreset(
  snapshot: SessionPresetSnapshot | undefined,
  current: { name: string; tools: string[]; subagentTools: string[] },
): void {
  if (snapshot === undefined) return;
  if (current.name !== snapshot.name) {
    throw new PresetError(
      `恢复/分叉不支持切换 preset：原会话是 ${snapshot.name}，当前是 ${current.name}。\n` +
      "（日志=事实：工具集是模型行为的绑定环境；确需换形态请开新会话）",
    );
  }
  // 双向对比：多出（当前有原会话无）与缺失（原有当前无）都是不可解释的漂移
  const extra = (a: string[], b: string[]): string[] => a.filter((x) => !b.includes(x));
  const parts: string[] = [];
  const describe = (label: string, cur: string[], snap: string[]) => {
    const e = extra(cur, snap);
    const m = extra(snap, cur);
    if (e.length + m.length === 0) return;
    parts.push(
      `${label}不一致：` +
      (e.length > 0 ? `当前多出 ${e.join("、")}` : "") +
      (e.length > 0 && m.length > 0 ? "；" : "") +
      (m.length > 0 ? `当前缺少 ${m.join("、")}` : ""),
    );
  };
  describe("工具集", current.tools, snapshot.tools);
  describe("子 agent 工具集", current.subagentTools, snapshot.subagentTools);
  if (parts.length > 0) {
    throw new PresetError(
      `原会话（preset ${snapshot.name}）的工具集与当前装配结果不一致——续写流必须可解释。\n${parts.join("\n")}\n（插件集可能变化；请用与原会话一致的 --preset/--config/--plugin 组合）`,
    );
  }
}

/** 快照名是否为内置 preset（非内置名 resume 时无法按名重建，要求显式传回 --config） */
export function isBuiltinPreset(name: string): boolean {
  return BUILTIN_PRESETS[name] !== undefined;
}

/** PresetConfig → session/start 快照（prompt 变体不入快照：systemPrompt 全文已落盘，
 *  变体只影响新建会话的生成，resume 从 trace 沿用原文） */
export function presetSnapshot(config: PresetConfig): SessionPresetSnapshot {
  return { name: config.name, tools: config.tools, subagentTools: config.subagentTools };
}
