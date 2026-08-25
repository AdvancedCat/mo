// 最小可运行示例：node examples/basic.js
import { Queue } from "../src/index.js";

const q = new Queue({ maxAttempts: 3, baseMs: 10 });
q.on("job:retry", (e) => console.log(`retry #${e.attempt} in ${e.delayMs}ms`));
q.on("job:failed", (job) => console.log(`gave up: ${job.name}`));

await q.push(async () => "ok");
await q.push(async () => {
  throw new Error("flaky");
}).catch((err) => console.log(`caught: ${err.message}`));
await q.drain();
console.log("done");
