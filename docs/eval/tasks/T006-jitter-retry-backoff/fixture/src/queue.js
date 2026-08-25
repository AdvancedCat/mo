import { EventBus } from "./events.js";
import { Scheduler } from "./scheduler.js";
import { RetryPolicy } from "./policies/retry.js";
import { MemoryStore } from "./store/memory.js";
import { Job } from "./job.js";

// 队列入口：push 入队，按优先级串行执行；push 的 promise 在 job 终态敲定。
export class Queue {
  #pending = [];
  #settlers = new Map();
  #active = null;
  #scheduler;

  constructor({ maxAttempts, baseMs, capMs, usePriority = true, store } = {}) {
    this.events = new EventBus();
    this.retryPolicy = new RetryPolicy({ ...(maxAttempts !== undefined && { maxAttempts }) });
    this.backoffOptions = {
      ...(baseMs !== undefined && { baseMs }),
      ...(capMs !== undefined && { capMs }),
    };
    this.usePriority = usePriority;
    this.store = store ?? new MemoryStore();
    this.#scheduler = new Scheduler({
      events: this.events,
      retryPolicy: this.retryPolicy,
      backoffOptions: this.backoffOptions,
    });
  }

  on(event, handler) {
    return this.events.on(event, handler);
  }

  async push(fn, opts = {}) {
    const job = new Job(fn, opts);
    await this.store.save(job);
    this.#pending.push(job);
    const settled = new Promise((resolve, reject) => {
      this.#settlers.set(job.id, { resolve, reject });
    });
    this.#pump();
    return settled;
  }

  // 串行泵：同一时刻至多一个 job 在执行；usePriority 时每轮按优先级取头（稳定排序保 FIFO）
  #pump() {
    if (this.#active) return;
    this.#active = (async () => {
      while (this.#pending.length > 0) {
        if (this.usePriority) this.#pending.sort((a, b) => b.priority - a.priority);
        const job = this.#pending.shift();
        try {
          await this.#scheduler.run(job);
          this.#settlers.get(job.id)?.resolve(job);
        } catch (err) {
          this.#settlers.get(job.id)?.reject(err);
        } finally {
          this.#settlers.delete(job.id);
        }
      }
      this.#active = null;
    })();
  }

  async drain() {
    while (this.#active) {
      await this.#active.catch(() => {});
    }
  }
}
