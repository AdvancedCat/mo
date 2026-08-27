// 任务模型：纯函数操作任务数组（{ id, text, done }）；id 由现有列表推导（跨进程安全）
function addTask(tasks, text) {
  const id = tasks.length === 0 ? 1 : Math.max(...tasks.map((t) => t.id)) + 1;
  const task = { id, text, done: false };
  return [...tasks, task];
}

function completeTask(tasks, id) {
  return tasks.map((t) => (t.id === id ? { ...t, done: true } : t));
}

module.exports = { addTask, completeTask };
