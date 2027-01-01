/**
 * 内置工具目录（M4）：模型可见名 → 工厂。装配层的「零件货架」——
 * preset 名单里的名字在这里（或已加载插件中）解析成工具实例。
 *
 * 工厂只做构造与依赖注入，不含选择逻辑；名单的合法性由 assemble.ts 校验。
 * 与 ToolRegistry 的分工：catalog 提供「有什么」，registry 校验「装了什么」
 * （重名抛错）——两者都是装配层组件，loop 零感知。
 */
import { PersistentBashTool } from "../tools/bash.ts";
import { StrReplaceEditorTool } from "../tools/str-replace-editor.ts";
import { GlobTool } from "../tools/glob.ts";
import { GrepTool } from "../tools/grep.ts";
import { TodoWriteTool } from "../tools/todo.ts";
import { SubagentTool } from "../tools/agent.ts";
import type { ToolFactory, ToolContext } from "./types.ts";

/** 内置工具的模型可见名（preset 名单的合法词表，文档同步 docs/plugins.md） */
export const BUILTIN_TOOL_NAMES = [
  "bash",
  "str_replace_editor",
  "glob",
  "grep",
  "todo_write",
  "agent",
] as const;

export const BUILTIN_TOOLS: Record<string, ToolFactory> = {
  // sandbox（M5 --sandbox seatbelt）：包装长驻 bash 的 spawn，命令级网络/越界写由 macOS 拒绝
  bash: (ctx: ToolContext) =>
    new PersistentBashTool({
      cwd: ctx.cwd,
      ...(ctx.sandbox !== undefined ? { sandbox: ctx.sandbox } : {}),
      ...(ctx.redactor !== undefined ? { redactor: ctx.redactor } : {}),
    }),
  str_replace_editor: (ctx: ToolContext) =>
    new StrReplaceEditorTool({
      cwd: ctx.cwd,
      ...(ctx.redactor !== undefined ? { redactor: ctx.redactor } : {}),
    }),
  glob: (ctx: ToolContext) =>
    new GlobTool({
      cwd: ctx.cwd,
      ...(ctx.redactor !== undefined ? { redactor: ctx.redactor } : {}),
    }),
  grep: (ctx: ToolContext) =>
    new GrepTool({
      cwd: ctx.cwd,
      ...(ctx.redactor !== undefined ? { redactor: ctx.redactor } : {}),
    }),
  todo_write: () => new TodoWriteTool(),
  // 子 agent 的会话绑定环境全部来自 ToolContext（与主会话同 provider/gate，
  // 压缩参数、loop.maxIterations 与凭证脱敏策略同源传导）；
  // 子工具集在装配顺序上先于主集实例化（见 assemble.ts）
  agent: (ctx: ToolContext) =>
    new SubagentTool({
      cwd: ctx.cwd,
      sessionId: ctx.sessionId,
      mainLog: ctx.log,
      provider: ctx.provider,
      gate: ctx.gate,
      tools: ctx.subagentTools,
      compactAtTokens: ctx.compactAtTokens,
      keepChars: ctx.keepChars,
      maxIterations: ctx.loop.maxIterations,
      ...(ctx.redactor !== undefined ? { redactor: ctx.redactor } : {}),
    }),
};
