# pique

一个进程内的小型任务队列库：push 异步任务，串行执行，失败按指数退避重试。

## 快速上手

```js
import { Queue } from "./src/index.js";

const q = new Queue({ maxAttempts: 3, baseMs: 10 });
q.on("job:retry", (e) => console.log("retry", e.attempt, e.delayMs));

await q.push(async () => { /* 工作 */ });
await q.drain();
```

## 构造选项（Queue）

| 选项 | 默认 | 说明 |
|---|---|---|
| `maxAttempts` | 3 | 含首次执行的总尝试次数上限 |
| `baseMs` | 10 | 退避基准：第 n 次重试等待 baseMs * 2^(n-1) |
| `capMs` | 5000 | 单次等待上限 |
| `usePriority` | true | 同批待执行任务按 priority 大者先出队（稳定排序保 FIFO） |
| `store` | MemoryStore | 任务表（审计/查询用；不参与调度） |

## 事件（q.on）

- `job:done` (job)
- `job:retry` ({ job, attempt, delayMs })
- `job:failed` (job)

失败耗尽时 push 返回的 promise 以 `JobFailedError` reject。

## 目录导览

- `src/queue.js` 队列入口与并发模型
- `src/scheduler.js` 执行循环（重试发生地）
- `src/policies/` 重试/退避/优先级策略
- `src/store/` 任务存储（memory / local json）
