// 单位注册表：从 units-defs/ 目录装载全部定义（纯数据 JSON）
const fs = require("node:fs");
const path = require("node:path");

function loadDefs() {
  const dir = path.join(__dirname, "units-defs");
  const defs = {};
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith(".json")) continue;
    const family = path.basename(f, ".json");
    defs[family] = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
  }
  return defs;
}

module.exports = { loadDefs };
