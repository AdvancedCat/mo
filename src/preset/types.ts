/**
 * preset 与插件的类型定义（M4：可替换件的声明面）。
 *
 * 分层原则：PresetConfig 是**纯数据**（JSON 可表达），工具只引用模型可见名；
 * 代码（工具工厂）住在两处——内置目录（catalog.ts）与插件模块（第三方）。
 * 「声明式组合」的字面义：一份配置描述运行形态，不含任何可执行逻辑。
 *
 * Not-in-scope 边界（spec）：无运行时热插拔 / 自动发现 / 插件市场——
 * 插件按显式路径在**装配期** import（见 assemble.ts）。
 */
import type { Tool } from "../tools/types.ts";
import type { EventLog } from "../core/event-log.ts";
import type { ModelProvider } from "../provider/types.ts";
import type { PermissionGate } from "../permissions/gate.ts";
import type { SandboxWrapper } from "../permissions/seatbelt.ts";
import type { PromptVariant } from "../prompt.ts";
import type { CredentialRedactor } from "../security/credentials.ts";

/**
 * 装配期依赖快照：工具工厂需要的全部运行时对象，由 cli 装配层注入。
 * loop 与工具实现零感知（它们只认 Tool 接口与 LoopDeps）。
 * 注意：插件工厂拿到的是同一份 ctx——装配期显式加载的插件在信任边界内
 * （用户自己选的代码），沙箱化是 M5 的事。
 */
export interface ToolContext {
  cwd: string;
  sessionId: string;
  log: EventLog;
  provider: ModelProvider;
  gate: PermissionGate;
  /** 系统级沙箱（M5 可选）：目前仅 bash 工厂消费（spawn 缝注入）；缺省无沙箱 */
  sandbox?: SandboxWrapper;
  /** 子 agent 工具集（仅 agent 工厂的构造消费；装配顺序保证先于主集实例化） */
  subagentTools: Tool[];
  compactAtTokens: number;
  keepChars: number;
  /** 本形态的 loop 策略（评审轮补：agent 工厂将其 maxIterations 传导给子 agent 回合——
   *  与压缩参数同边界；maxTokens 子回合仍用默认，传导需动 agent.ts，留待真实痛点） */
  loop: LoopPolicy;
  /** 可选已知凭证脱敏器（ADR-0010）：主/子工具集与子 Agent 共享同一策略 */
  redactor?: CredentialRedactor;
}

export type ToolFactory = (ctx: ToolContext) => Tool;

/**
 * 第三方插件形状：单模块文件 default export 本接口。
 * 零依赖鸭子类型——插件不需要 import mo 的任何类型（装配层做结构校验），
 * 文档与示例见 docs/plugins.md 与 examples/plugins/。
 */
export interface MoPlugin {
  /** 插件名（报错与文档用；与工具名无关） */
  name: string;
  /** 本插件提供的工具工厂；产物经 Tool 形状校验后注册进运行目录 */
  tools: ToolFactory[];
}

/**
 * LoopPolicy：loop 的可替换策略点（M4 形态）。
 * loop.ts 的 LoopDeps 已有同名字段（M1 预留的缝），preset 在装配层展开——
 * 这是「不改核心 loop 一行代码」的关键：策略是数据，不是 loop 内的分支。
 */
export interface LoopPolicy {
  /** 一次 runTurn 内模型调用的兜底上限 */
  maxIterations: number;
  /** 每次模型调用的输出 token 上限 */
  maxTokens: number;
}

/** preset 声明（纯数据） */
export interface PresetConfig {
  /** 形态名（session/start 快照与 resume 校验的锚点） */
  name: string;
  /** 主工具集全量名单（模型可见名；含插件注册名） */
  tools: string[];
  /** 子 agent 工具集名单（不得含 agent——装配期递归防护） */
  subagentTools: string[];
  /** 插件模块路径（相对 config 文件解析；--plugin 直传时相对 cwd） */
  plugins?: string[];
  loop: LoopPolicy;
  prompt: PromptVariant;
}

/** --config 用户配置文件的形状：全部字段可选，extends 之外缺省继承基 preset */
export interface UserPresetFile {
  name: string;
  extends?: "minimal" | "standard";
  tools?: string[];
  subagentTools?: string[];
  plugins?: string[];
  loop?: LoopPolicy;
  prompt?: PromptVariant;
}
