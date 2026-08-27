#!/usr/bin/env bash
# T007 参考解：config 改两层解析（默认 + NOTES_* 覆盖），三个消费方全部接入 loadConfig
set -e
cat > lib/config.js <<'EOF'
// 配置：默认值 + 环境变量（NOTES_*）覆盖；pageSize 非法回退默认
const DEFAULTS = { dataDir: "./data", pageSize: 20, theme: "plain" };

function loadConfig(env = process.env) {
  const pageSize = Number.parseInt(env.NOTES_PAGE_SIZE ?? "", 10);
  return {
    dataDir: env.NOTES_DATA_DIR || DEFAULTS.dataDir,
    pageSize: Number.isInteger(pageSize) && pageSize > 0 ? pageSize : DEFAULTS.pageSize,
    theme: env.NOTES_THEME || DEFAULTS.theme,
  };
}

module.exports = { loadConfig, DEFAULTS };
EOF
cat > lib/store.js <<'EOF'
// 简单 JSON 存储：load/save 到 loadConfig().dataDir/notes.json
const fs = require("node:fs");
const path = require("node:path");
const { loadConfig } = require("./config.js");

function load() {
  const { dataDir } = loadConfig();
  const file = path.join(dataDir, "notes.json");
  if (!fs.existsSync(file)) return [];
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function save(notes) {
  const { dataDir } = loadConfig();
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, "notes.json"), JSON.stringify(notes, null, 2));
}

module.exports = { load, save };
EOF
cat > lib/render.js <<'EOF'
// 渲染：theme=plain 无标记、fancy 加星标；pageSize 控制每页条数
const { loadConfig } = require("./config.js");

function renderList(notes, page = 1) {
  const { pageSize } = loadConfig();
  const start = (page - 1) * pageSize;
  const slice = notes.slice(start, start + pageSize);
  return slice.map((n, i) => `${start + i + 1}. [${n.done ? "x" : " "}] ${n.text}`).join("\n");
}

function themeTag() {
  const { theme } = loadConfig();
  return theme === "fancy" ? "✦" : "-";
}

module.exports = { renderList, themeTag };
EOF
cat > index.js <<'EOF'
#!/usr/bin/env node
// notes CLI：add / list
const { loadConfig } = require("./lib/config.js");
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
  const c = loadConfig();
  console.log(`notes · 数据目录 ${c.dataDir} · 每页 ${c.pageSize} 条 · 主题 ${c.theme}`);
}
EOF
