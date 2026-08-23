// 错误类型：队列层对外抛出的语义错误
export class QueueError extends Error {
  constructor(message, meta = {}) {
    super(message);
    this.name = "QueueError";
    this.meta = meta;
  }
}

export class InvalidJobError extends QueueError {
  constructor(reason) {
    super(`invalid job: ${reason}`);
    this.name = "InvalidJobError";
  }
}

export class JobFailedError extends QueueError {
  constructor(job, cause) {
    super(`job ${job.id} failed after ${job.attempts} attempt(s): ${cause?.message ?? cause}`, {
      jobId: job.id,
      attempts: job.attempts,
    });
    this.name = "JobFailedError";
    this.cause = cause;
  }
}
