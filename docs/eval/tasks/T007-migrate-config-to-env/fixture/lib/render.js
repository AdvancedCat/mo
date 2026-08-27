// 渲染：theme=plain 无标记、fancy 加星标；pageSize 控制每页条数
const config = require("./config.js");

function renderList(notes, page = 1) {
  const start = (page - 1) * config.pageSize;
  const slice = notes.slice(start, start + config.pageSize);
  return slice.map((n, i) => `${start + i + 1}. [${n.done ? "x" : " "}] ${n.text}`).join("\n");
}

function themeTag() {
  return config.theme === "fancy" ? "✦" : "-";
}

module.exports = { renderList, themeTag };
