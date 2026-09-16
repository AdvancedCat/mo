#!/usr/bin/env node
/**
 * mo 的全局启动器：package.json 的 bin 指向这里，`pnpm link --global` 之后
 * 在任意目录直接敲 `mo`。项目尚无构建步骤（tsx 直跑 TS），因此这里以子进程
 * 方式调起仓库内的 tsx 跑 src/cli.ts；将来引入构建产物时，把 bin 直接指向
 * dist/cli.js 即可，本文件可删。
 *
 * 命令的前提：仓库停留在原路径（link 是符号链接）、node_modules 已安装、
 * PATH 上有 Node ≥ 22（nvm 管理时仅交互式 shell 天然满足）。
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

// 仓库根相对本文件解析，不看 cwd——mo 要在任意目录下可用
const root = fileURLToPath(new URL("../", import.meta.url));
const result = spawnSync(join(root, "node_modules", ".bin", "tsx"), [join(root, "src", "cli.ts"), ...process.argv.slice(2)], {
  stdio: "inherit", // stdin/stdout 必须透传，TUI 与 -p/REPL 才能正常工作
});
if (result.error) {
  process.stderr.write(`mo 启动失败：${result.error.message}（请在仓库内 pnpm install 后重试）\n`);
  process.exit(1);
}
// 子进程被信号终止（如 Ctrl-C）时 status 为 null，以非零码交还调用方
process.exit(result.status ?? 1);
