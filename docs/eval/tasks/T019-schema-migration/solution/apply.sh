#!/usr/bin/env bash
# T019 参考解：双格式读取（统一扁平视图）+ 原地迁移（备份 v1）
set -e
cat > src/config.js <<'EOF'
// 配置读取与迁移：v1 扁平 / v2 嵌套 双格式，对外统一扁平视图
import { readFileSync, writeFileSync, copyFileSync } from "node:fs";

function parse(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

function toView(raw) {
  if (raw.version === 2) {
    return {
      version: 2,
      theme: raw.appearance.theme,
      fontSize: raw.appearance.fontSize,
      showLineNumbers: raw.editor.lineNumbers,
    };
  }
  return {
    version: 1,
    theme: raw.theme,
    fontSize: raw.fontSize,
    showLineNumbers: raw.showLineNumbers,
  };
}

export function loadConfig(file) {
  return toView(parse(file));
}

export function migrateFile(file) {
  const raw = parse(file);
  if (raw.version === 2) throw new Error("already v2");
  copyFileSync(file, `${file}.v1.bak`);
  const v2 = {
    version: 2,
    appearance: { theme: raw.theme, fontSize: raw.fontSize },
    editor: { lineNumbers: raw.showLineNumbers },
  };
  writeFileSync(file, `${JSON.stringify(v2, null, 2)}\n`);
  return v2;
}
EOF
