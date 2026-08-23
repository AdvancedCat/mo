// 日志格式化小工具
export function formatJobLine(job) {
  return `[${job.id}] ${job.name} (${job.status})`;
}

export function truncate(text, limit = 60) {
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}
