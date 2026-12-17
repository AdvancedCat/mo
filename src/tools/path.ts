/**
 * 文件工具的路径契约（「同一语义只有一个实现」——验证三律 3）。
 *
 * 模型给的路径 → 绝对路径只有一个入口（resolveToolPath）；绝对路径原样规范化，
 * 相对路径基于会话 cwd 解析。回喂模型的路径 → 展示串也只有一个入口
 * （displayToolPath）：cwd 内给 cwd 相对路径（无 `./` 前缀，可直接喂给其他
 * 工具），cwd 外给绝对路径（不产生 `../..` 这类依赖当前 cwd 的脆弱串）。
 *
 * 纯路径计算，不碰文件系统——可读性、存在性判断是各工具自己的事。
 */
import { isAbsolute, relative, resolve, sep } from "node:path";

/** 解析模型给的路径：绝对路径按原样规范化，相对路径基于 cwd */
export function resolveToolPath(cwd: string, raw: string): string {
  return isAbsolute(raw) ? resolve(raw) : resolve(cwd, raw);
}

/** 回喂模型的路径：cwd 内用 cwd 相对路径；cwd 外（含上级目录）用绝对路径 */
export function displayToolPath(cwd: string, abs: string): string {
  const rel = relative(resolve(cwd), abs);
  if (rel.length === 0) return ".";
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return abs;
  return rel;
}
