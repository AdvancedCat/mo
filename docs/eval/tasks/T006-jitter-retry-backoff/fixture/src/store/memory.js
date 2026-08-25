// 内存任务表：按 id 存引用（活视图，供审计/查询；不参与调度决策）
export class MemoryStore {
  #map = new Map();

  async save(job) {
    this.#map.set(job.id, job);
  }

  async get(id) {
    return this.#map.get(id) ?? null;
  }

  async all() {
    return [...this.#map.values()];
  }
}
