// 短 id：时间基 + 进程内计数 + 随机后缀，足以在单进程内区分 job
let counter = 0;
export function nextId() {
  counter += 1;
  return `job_${Date.now().toString(36)}_${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}
