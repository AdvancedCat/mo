// 表格渲染（列宽截断详见 lib/text.js）
const { truncate } = require("./text.js");

// 本地 padLeft：本模块自己用（注意与 lib/format.js 的同名导出没有关系）
function padLeft(s, n) {
  return String(s).padStart(n, " ");
}

function renderTable(rows) {
  const width = Math.max(0, ...rows.flat().map((c) => String(c).length));
  return rows
    .map((r) => r.map((c) => padLeft(truncate(String(c), width), width)).join(" | "))
    .join("\n");
}

function transpose(rows) {
  return rows[0]?.map((_, i) => rows.map((r) => r[i])) ?? [];
}

module.exports = { renderTable, transpose };
