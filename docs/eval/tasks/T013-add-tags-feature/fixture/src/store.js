// 持久化：JSON 文件（TASKER_FILE 环境变量注入，缺省 ./tasks.json）
const fs = require("node:fs");

function file() {
  return process.env.TASKER_FILE || "./tasks.json";
}

function load() {
  try {
    return JSON.parse(fs.readFileSync(file(), "utf8"));
  } catch {
    return [];
  }
}

function save(tasks) {
  fs.writeFileSync(file(), JSON.stringify(tasks, null, 2));
}

module.exports = { load, save };
