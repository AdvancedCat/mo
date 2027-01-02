/**
 * ViewModel 存储/广播适配器（B1 同步增量投影）。
 *
 * 复用与 buildViewModel 相同的 ViewModelProjector 状态机，逐事件增量推进：
 * - 已结束消息、取消或报错收尾时立即释放瞬态 assistant/chunk 信封；
 * - 优先走 Renderer.renderDelta 同步增量消费，未实现时自动回退完整 snapshot()。
 */
import type { EventEnvelope } from "../core/types.ts";
import type { Renderer } from "./types.ts";
import { ViewModelProjector, type ViewModel } from "./view-model.ts";

export class ViewModelStore {
  private readonly projector: ViewModelProjector;

  constructor(
    private readonly renderer: Renderer,
    initialEvents: readonly EventEnvelope[] = [],
  ) {
    this.projector = new ViewModelProjector({ retainCompletedChunks: false });
    for (const event of initialEvents) this.projector.apply(event);
    // 初始历史只建立基线，不让行式前端在 resume 时突然重放旧输出（P1 外观不变）
    this.renderer.prime(this.projector.snapshot());
  }

  append(event: EventEnvelope): void {
    const delta = this.projector.apply(event);
    if (this.renderer.renderDelta !== undefined) {
      this.renderer.renderDelta(delta);
    } else {
      this.renderer.render(this.projector.snapshot());
    }
  }

  snapshot(): ViewModel {
    return this.projector.snapshot();
  }

  /** 当前 Store 内部仍持有的在途瞬态 chunk 数量（消息提交、取消或报错收尾后应归 0） */
  get retainedChunkCount(): number {
    return this.projector.retainedChunkCount;
  }
}
