/**
 * 共享的目录树遍历（glob 与 grep 的同一消费入口——「同一份数据的所有消费
 * 路径共享同一个遍历/容错实现」，验证三律 3）。
 *
 * 内置三道防护：忽略目录集合（node_modules/.git/traces）、symlink 不跟进
 * （防目录环与越出仓库边界）、遍历文件总数上限（防畸形目录树拖死调用方）。
 * 单目录不可读时跳过该目录而非整体失败。
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { isProtectedProjectFile } from "../security/credentials.ts";

/** 遍历安全阀：触达即停止并在返回值如实报告 */
export const MAX_VISITED = 50_000;

/** 默认忽略的目录名（mo 自身的 traces、VCS、依赖树——前两者是噪音，后者是性能） */
export const IGNORED_DIRS = new Set(["node_modules", ".git", "traces"]);

export interface WalkResult {
  /** 实际访问的目录数（含根） */
  visited: number;
  /** 是否因安全阀提前停止 */
  capped: boolean;
}

/**
 * 深度优先遍历 root 下的普通文件；每个文件回调 visit(absPath, relPath)。
 * 回调返回 false 表示「收集够了」，遍历立即停止（结果上限的提前止损）。
 */
export function walkFiles(
  root: string,
  visit: (absPath: string, relPath: string) => boolean,
): WalkResult {
  let visited = 0;
  let capped = false;

  const walk = (dir: string, rel: string): boolean => {
    if (++visited > MAX_VISITED) {
      capped = true;
      return false;
    }
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return true; // 单目录不可读：跳过而不是整体失败
    }
    for (const entry of entries) {
      // symlink 一律不跟进：防目录环，也避免结果超出调用者的仓库边界
      if (entry.isSymbolicLink()) continue;
      const relPath = rel.length === 0 ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        if (!walk(join(dir, entry.name), relPath)) return false;
      } else if (entry.isFile()) {
        // ADR-0010：隐式目录遍历默认跳过受保护项目凭证文件（.env、私钥等），保留 .env.example 与普通源码
        if (isProtectedProjectFile(entry.name)) continue;
        if (!visit(join(dir, entry.name), relPath)) return false;
      }
    }
    return true;
  };

  walk(root, "");
  return { visited, capped };
}
