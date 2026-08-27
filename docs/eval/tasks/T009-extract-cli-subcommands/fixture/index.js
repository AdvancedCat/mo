#!/usr/bin/env node
// todo CLI：add/list/done/rm 四个命令（目前全部内联在分发处）
const storage = require("./lib/storage.js");

function runCommand(cmd, args) {
  if (cmd === "add") {
    const todos = storage.load();
    const text = args.join(" ");
    todos.push({ text, done: false });
    storage.save(todos);
    return `added: #${todos.length} ${text}`;
  } else if (cmd === "list") {
    const todos = storage.load();
    if (todos.length === 0) return "(empty)";
    return todos.map((t, i) => `${i + 1}. [${t.done ? "x" : " "}] ${t.text}`).join("\n");
  } else if (cmd === "done") {
    const todos = storage.load();
    const i = Number(args[0]) - 1;
    if (!Number.isInteger(i) || i < 0 || i >= todos.length) return "no such todo";
    todos[i].done = true;
    storage.save(todos);
    return `done: #${i + 1}`;
  } else if (cmd === "rm") {
    const todos = storage.load();
    const i = Number(args[0]) - 1;
    if (!Number.isInteger(i) || i < 0 || i >= todos.length) return "no such todo";
    const [removed] = todos.splice(i, 1);
    storage.save(todos);
    return `removed: ${removed.text}`;
  }
  return `unknown command: ${cmd ?? ""}`;
}

module.exports = { runCommand };

if (require.main === module) {
  const [, , cmd, ...rest] = process.argv;
  console.log(runCommand(cmd, rest));
}
