#!/usr/bin/env node
// notes CLI：add / list
const config = require("./lib/config.js");
const store = require("./lib/store.js");
const { renderList, themeTag } = require("./lib/render.js");

const [, , cmd, ...rest] = process.argv;

if (cmd === "add") {
  const notes = store.load();
  notes.push({ text: rest.join(" "), done: false });
  store.save(notes);
  console.log(`${themeTag()} 已添加`);
} else if (cmd === "list") {
  const page = Number(rest[0] || 1);
  console.log(renderList(store.load(), page));
} else {
  console.log(`notes · 数据目录 ${config.dataDir} · 每页 ${config.pageSize} 条 · 主题 ${config.theme}`);
}
