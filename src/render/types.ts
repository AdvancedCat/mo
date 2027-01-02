/**
 * 渲染层对外形状（M4 可替换件；M7 演进为 ViewModel 消费者 + 可选生命周期）。
 *
 * 内核仍然只广播结构化事件；由前端驱动器把事件派生成纯数据 ViewModel 后交给这里。
 * ask 是属性而非方法：CliRenderer 用箭头函数属性实现（绑定 this），
 * 装配层可直接传 renderer.ask 给 ModeGate 不丢上下文。
 */
import type { AskFn } from "../permissions/gate.ts";
import type { ViewModel, ViewModelDelta } from "./view-model.ts";

export interface Renderer {
  /** 用恢复/启动前的历史建立基线；行式实现只推进游标，TUI 可渲染完整历史 */
  prime(viewModel: ViewModel): void;
  /** 消费新的 ViewModel 快照；实现自行按 seq / key 做增量展示 */
  render(viewModel: ViewModel): void;
  /** 可选增量消费通道：直接消费单次事件增量，避免热路径扫描完整历史；未实现时由 ViewModelStore 自动回退 render() */
  renderDelta?(delta: ViewModelDelta): void;
  /** 权限确认提问（经 ModeGate 的注入回调；fail-closed 语义见 permissions/gate.ts） */
  readonly ask: AskFn;
  /** 可选生命周期：raw mode、终端状态恢复等由具体渲染器声明 */
  start?(): void | Promise<void>;
  stop?(): void | Promise<void>;
}
