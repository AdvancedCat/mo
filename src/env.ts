/**
 * 极简 .env 加载器（零依赖，ADR-0004 精神：不为此引 dotenv）。
 *
 * 约定：KEY=VALUE 每行一条；# 开头注释；值可带成对单/双引号（解析时剥掉）；
 * 不覆盖已有环境变量（显式 env 优先于 .env）。
 * 格式刻意保持与 shell `source` 兼容（无引号、无内嵌变量展开），供脚本复用。
 */
import { existsSync, readFileSync } from "node:fs";

export function parseDotEnv(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

/** 读取 .env 并把其中「尚未设置」的变量注入 process.env；文件不存在则静默跳过 */
export function loadDotEnv(path: string): void {
  if (!existsSync(path)) return;
  for (const [key, value] of Object.entries(parseDotEnv(readFileSync(path, "utf8")))) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
}
