// 过滤：纯函数
function byStatus(tasks, done) {
  return tasks.filter((t) => t.done === done);
}

function byText(tasks, needle) {
  const lower = needle.toLowerCase();
  return tasks.filter((t) => t.text.toLowerCase().includes(lower));
}

module.exports = { byStatus, byText };
