import { nextId } from "./util/id.js";
import { InvalidJobError } from "./errors.js";

// 一次可执行的工作单元；status: pending -> running -> (retrying -> running)* -> done | failed
export class Job {
  constructor(fn, { name, priority = 0 } = {}) {
    if (typeof fn !== "function") {
      throw new InvalidJobError(`expected a function, got ${typeof fn}`);
    }
    this.id = nextId();
    this.name = name ?? (fn.name || "anonymous");
    this.fn = fn;
    this.priority = priority;
    this.status = "pending";
    this.attempts = 0;
    this.result = undefined;
    this.error = undefined;
  }
}
