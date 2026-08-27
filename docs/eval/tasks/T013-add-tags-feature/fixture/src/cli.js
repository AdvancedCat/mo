// CLI：run(argv) 返回输出字符串（不直接 console.log，便于测试）
const store = require("./store.js");
const { addTask, completeTask } = require("./model.js");
const { byStatus, byText } = require("./filter.js");

function renderList(tasks) {
  if (tasks.length === 0) return "(empty)";
  return tasks.map((t) => `${t.id}. [${t.done ? "x" : " "}] ${t.text}`).join("\n");
}

function run(argv) {
  const [cmd, ...rest] = argv;
  if (cmd === "add") {
    const tasks = store.load();
    const updated = addTask(tasks, rest.join(" "));
    store.save(updated);
    const task = updated[updated.length - 1];
    return `added: #${task.id} ${task.text}`;
  }
  if (cmd === "done") {
    const tasks = store.load();
    const updated = completeTask(tasks, Number(rest[0]));
    store.save(updated);
    return `done: #${rest[0]}`;
  }
  if (cmd === "list") {
    return renderList(store.load());
  }
  if (cmd === "search") {
    return renderList(byText(store.load(), rest.join(" ")));
  }
  if (cmd === "open") {
    return renderList(byStatus(store.load(), false));
  }
  return `unknown command: ${cmd ?? ""}`;
}

module.exports = { run, renderList };
