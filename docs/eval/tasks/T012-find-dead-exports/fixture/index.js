// 入口：列出所有条目并渲染成表
const { renderTable } = require("./lib/table.js");
const { loadAll } = require("./lib/store.js");
const { normalize } = require("./lib/paths.js");
const { humanBytes } = require("./lib/format.js");

const rows = loadAll().map((item) => [item.name, normalize(item.path), humanBytes(item.size)]);
console.log(renderTable(rows));
