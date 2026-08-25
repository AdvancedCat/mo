// 本地 JSON 文件存储（离线审计视图）：整表读写、不做并发控制。
// 反序列化得到的是普通对象快照（丢方法），只作查看，不回灌执行。
import { existsSync, readFileSync, writeFileSync } from "node:fs";

export class LocalStore {
  constructor(file) {
    this.file = file;
  }

  #load() {
    if (!existsSync(this.file)) return {};
    try {
      return JSON.parse(readFileSync(this.file, "utf8"));
    } catch {
      return {};
    }
  }

  #flush(table) {
    writeFileSync(this.file, JSON.stringify(table, null, 2));
  }

  async save(job) {
    const table = this.#load();
    table[job.id] = {
      id: job.id,
      name: job.name,
      status: job.status,
      attempts: job.attempts,
      priority: job.priority,
    };
    this.#flush(table);
  }

  async get(id) {
    return this.#load()[id] ?? null;
  }

  async all() {
    return Object.values(this.#load());
  }
}
