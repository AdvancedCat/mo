// 格式化工具（padLeft 供表格渲染使用——见 lib/table.js）
const { truncate } = require("./text.js");

function humanBytes(n) {
  const units = ["B", "KB", "MB", "GB"];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i += 1;
  }
  return `${Math.round(n)}${units[i]}`;
}

function padLeft(s, n) {
  return String(s).padStart(n, " ");
}

function stripAnsi(s) {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\x1b\[[0-9;]*m/g, "");
}

module.exports = { humanBytes, padLeft, stripAnsi };
