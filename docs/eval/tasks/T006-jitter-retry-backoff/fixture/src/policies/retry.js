import { computeDelay } from "./backoff.js";

// 重试策略：决定「还重试吗」与「等多久」。
// 等待时长的计算委托给 backoff.computeDelay——本类只管次数语义。
export class RetryPolicy {
  constructor({ maxAttempts = 3 } = {}) {
    this.maxAttempts = maxAttempts;
  }

  shouldRetry(job) {
    return job.attempts < this.maxAttempts;
  }

  delayFor(job, options = {}) {
    return computeDelay(job.attempts, options);
  }
}
