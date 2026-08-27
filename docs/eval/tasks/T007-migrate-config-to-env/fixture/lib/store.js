// 简单 JSON 存储：load/save 到 config.dataDir/notes.json
const fs = require("node:fs");
const path = require("node:path");
const config = require("./config.js");

function load() {
  const file = path.join(config.dataDir, "notes.json");
  if (!fs.existsSync(file)) return [];
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function save(notes) {
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.writeFileSync(path.join(config.dataDir, "notes.json"), JSON.stringify(notes, null, 2));
}

module.exports = { load, save };
