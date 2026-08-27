// todo 存储：JSON 文件（路径由 TODO_FILE 环境变量注入，缺省 ./todos.json）
const fs = require("node:fs");

function file() {
  return process.env.TODO_FILE || "./todos.json";
}

function load() {
  try {
    return JSON.parse(fs.readFileSync(file(), "utf8"));
  } catch {
    return [];
  }
}

function save(todos) {
  fs.writeFileSync(file(), JSON.stringify(todos, null, 2));
}

module.exports = { load, save };
