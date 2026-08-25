/**
 * 官方 preset（M4 spec In Scope 3）：
 * - minimal：对标 M1——bash + str_replace_editor，v1 提示词，无子 agent。
 * - standard：M3 全量——六工具 + 子 agent 探索子集，v2 提示词。
 *
 * 这是「不改核心代码切出运行形态」的两个存在性证明：
 * 同一内核 + 不同名单 = 不同形态，差异全部是数据。
 */
import type { PresetConfig } from "./types.ts";

/** loop 策略两形态同值：M4 没有真实痛点要求差异化（maxIterations 40 与
 *  M1 基线口径一致，mini-eval 对比不受策略变量干扰——验证三律 2 的应用） */
const SHARED_LOOP = { maxIterations: 40, maxTokens: 8192 };

export const BUILTIN_PRESETS: Record<string, PresetConfig> = {
  minimal: {
    name: "minimal",
    tools: ["bash", "str_replace_editor"],
    subagentTools: [],
    loop: SHARED_LOOP,
    prompt: "v1",
  },
  standard: {
    name: "standard",
    tools: ["bash", "str_replace_editor", "glob", "grep", "todo_write", "agent"],
    // M3 的子集原文（cli.ts 装配顺序）：探索型工具 + 编辑 + 子 agent 自己的持久 shell；
    // 不含 agent（禁止递归派生）与 todo_write（计划状态属于主上下文）
    subagentTools: ["glob", "grep", "str_replace_editor", "bash"],
    loop: SHARED_LOOP,
    prompt: "v2",
  },
};

export const DEFAULT_PRESET = "standard";
