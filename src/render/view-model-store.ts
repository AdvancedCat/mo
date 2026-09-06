/**
 * ViewModel 存储/广播适配器。
 *
 * EventLog 只持久化事件；瞬态 assistant/chunk 广播后即消失。为了让
 * buildViewModel 保持「EventEnvelope[] → ViewModel」的纯函数形状，这里把恢复时的
 * persisted 前缀与运行期广播（含瞬态 chunk）合成派生输入，再每次重建快照交给渲染器。
 */
import type { EventEnvelope } from "../core/types.ts";
import type { Renderer } from "./types.ts";
import { buildViewModel, type ViewModel } from "./view-model.ts";

export class ViewModelStore {
  private events: EventEnvelope[];

  constructor(
    private readonly renderer: Renderer,
    initialEvents: readonly EventEnvelope[] = [],
  ) {
    this.events = [...initialEvents];
    // 初始历史只建立基线，不让行式前端在 resume 时突然重放旧输出（P1 外观不变）
    this.renderer.prime(buildViewModel(this.events));
  }

  append(event: EventEnvelope): void {
    this.events.push(event);
    const viewModel = buildViewModel(this.events);
    this.renderer.render(viewModel);
  }

  snapshot(): ViewModel {
    return buildViewModel(this.events);
  }
}
