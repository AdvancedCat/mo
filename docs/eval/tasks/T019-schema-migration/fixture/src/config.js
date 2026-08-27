// 配置读取：目前只懂 v1 扁平 schema
import { readFileSync } from "node:fs";

export function loadConfig(file) {
  const raw = JSON.parse(readFileSync(file, "utf8"));
  return {
    theme: raw.theme,
    fontSize: raw.fontSize,
    showLineNumbers: raw.showLineNumbers,
  };
}
