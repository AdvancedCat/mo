import { sleep } from "./util/time.js";
import { JobFailedError } from "./errors.js";

// 串行执行循环：跑一个 job 直到终态；失败按 RetryPolicy 重试，等待时长来自策略。
export class Scheduler {
  constructor({ events, retryPolicy, backoffOptions = {} }) {
    this.events = events;
    this.retryPolicy = retryPolicy;
    this.backoffOptions = backoffOptions;
  }

  async run(job) {
    for (;;) {
      job.attempts += 1;
      job.status = "running";
      try {
        job.result = await job.fn();
        job.status = "done";
        this.events.emit("job:done", job);
        return job;
      } catch (err) {
        job.error = err;
        if (!this.retryPolicy.shouldRetry(job)) {
          job.status = "failed";
          this.events.emit("job:failed", job);
          throw new JobFailedError(job, err);
        }
        const delayMs = this.retryPolicy.delayFor(job, this.backoffOptions);
        job.status = "retrying";
        this.events.emit("job:retry", { job, attempt: job.attempts, delayMs });
        await sleep(delayMs);
      }
    }
  }
}
