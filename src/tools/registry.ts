/**
 * ToolRegistry：工具的注册 / 枚举 / schema 描述（ADR-0006 对称抽象的注册侧）。
 *
 * 三次法则的「第二次：抽接口」——M1 在 cli.ts 写死数组，M3 抽出注册表，
 * M4 才在此基础上做配置组合与动态加载。落点是**装配层组件**：
 * registry 产出 `Tool[]` 注入 LoopDeps，loop 对注册表零感知
 * （M3 DoD：新工具加入不改核心 loop 任何一行，git diff 验证）。
 *
 * registry 的价值不在运行时（数组就够），在装配期——重名校验、单一枚举点、
 * 为 M4 的配置组合提供挂点。装配期错误（重名）必须当场抛出，不得静默覆盖。
 */
import type { Tool } from "./types.ts";
import type { ToolSchema } from "../provider/types.ts";

export class ToolRegistry {
  private readonly entries: Tool[] = [];

  /** 注册一个工具；重名即抛——静默覆盖会让两次注册只有一个生效且无审计痕迹 */
  register(tool: Tool): this {
    if (this.entries.some((t) => t.name === tool.name)) {
      throw new Error(`工具重复注册：${tool.name}`);
    }
    this.entries.push(tool);
    return this;
  }

  /** 枚举全部工具（注入 LoopDeps.tools 的数组；顺序 = 注册顺序） */
  tools(): Tool[] {
    return [...this.entries];
  }

  /** 对模型的描述形状（与 loop 内 map 出的 ToolSchema 同构；M4 配置组合的枚举出口） */
  describe(): ToolSchema[] {
    return this.entries.map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    }));
  }
}
