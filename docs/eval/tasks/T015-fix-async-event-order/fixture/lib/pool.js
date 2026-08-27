// 并发任务池：并发跑全部任务；每个任务完成/失败即发事件
class Pool {
  constructor() {
    this.handlers = {};
  }

  on(event, fn) {
    (this.handlers[event] ??= []).push(fn);
    return this;
  }

  emit(event, payload) {
    for (const fn of this.handlers[event] ?? []) fn(payload);
  }

  // sleep 可注入（测试用受控时钟）。当前实现：启动后立即结算 summary——没等任何任务
  async runAll(tasks, { sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
    const summary = { ok: [], failed: [] };
    tasks.forEach(async (task) => {
      try {
        await sleep(task.sleepMs);
        summary.ok.push(task.id);
        this.emit("done", { id: task.id });
      } catch (err) {
        summary.failed.push(task.id);
        this.emit("fail", { id: task.id, error: String(err) });
      }
    });
    return summary;
  }
}

module.exports = { Pool };
