/**
 * 渲染层对外形状（M4：可替换件之一）。内核广播事件，装配层只认本接口——
 * 换 TUI/Web 渲染时新增一个实现即可，内核与装配层零改动（ADR-0002 的缝，
 * M4 从 CliRenderer 类的具体依赖升级为接口依赖）。
 *
 * ask 是属性而非方法：CliRenderer 用箭头函数属性实现（绑定 this），
 * 装配层可直接传 renderer.ask 给 CliGate 不丢上下文。
 */
import type { EventEnvelope } from "../core/types.ts";
import type { AskFn } from "../permissions/gate.ts";

export interface Renderer {
  /** 订阅 KernelEvent 广播流（持久事件与瞬态 chunk 都从这里来） */
  handle(event: EventEnvelope): void;
  /** 权限确认提问（经 CliGate 的注入回调；fail-closed 语义见 permissions/gate.ts） */
  readonly ask: AskFn;
}
