// 出队顺序：priority 大者先；V8 的 Array.prototype.sort 是稳定排序，同优先级保持 FIFO
export function orderJobs(jobs) {
  return [...jobs].sort((a, b) => b.priority - a.priority);
}
