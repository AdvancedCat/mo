#!/usr/bin/env bash
# T009 参考解：四命令迁入 commands/，registry 注册表装配，index 只剩查表分发
set -e
mkdir -p commands
cat > commands/add.js <<'EOF'
// add 命令：追加一条待办
const storage = require("../lib/storage.js");

function run(args) {
  const todos = storage.load();
  const text = args.join(" ");
  todos.push({ text, done: false });
  storage.save(todos);
  return `added: #${todos.length} ${text}`;
}

module.exports = { run };
EOF
cat > commands/list.js <<'EOF'
// list 命令：列出全部待办
const storage = require("../lib/storage.js");

function run() {
  const todos = storage.load();
  if (todos.length === 0) return "(empty)";
  return todos.map((t, i) => `${i + 1}. [${t.done ? "x" : " "}] ${t.text}`).join("\n");
}

module.exports = { run };
EOF
cat > commands/done.js <<'EOF'
// done 命令：按编号标记完成
const storage = require("../lib/storage.js");

function run(args) {
  const todos = storage.load();
  const i = Number(args[0]) - 1;
  if (!Number.isInteger(i) || i < 0 || i >= todos.length) return "no such todo";
  todos[i].done = true;
  storage.save(todos);
  return `done: #${i + 1}`;
}

module.exports = { run };
EOF
cat > commands/rm.js <<'EOF'
// rm 命令：按编号删除
const storage = require("../lib/storage.js");

function run(args) {
  const todos = storage.load();
  const i = Number(args[0]) - 1;
  if (!Number.isInteger(i) || i < 0 || i >= todos.length) return "no such todo";
  const [removed] = todos.splice(i, 1);
  storage.save(todos);
  return `removed: ${removed.text}`;
}

module.exports = { run };
EOF
cat > commands/registry.js <<'EOF'
// 命令注册表：命令名 → 模块
module.exports = {
  add: require("./add.js"),
  list: require("./list.js"),
  done: require("./done.js"),
  rm: require("./rm.js"),
};
EOF
cat > index.js <<'EOF'
#!/usr/bin/env node
// todo CLI：装配与分发（命令实现在 commands/，经 registry 查表）
const registry = require("./commands/registry.js");

function runCommand(cmd, args) {
  const command = registry[cmd];
  return command ? command.run(args) : `unknown command: ${cmd ?? ""}`;
}

module.exports = { runCommand };

if (require.main === module) {
  const [, , cmd, ...rest] = process.argv;
  console.log(runCommand(cmd, rest));
}
EOF
