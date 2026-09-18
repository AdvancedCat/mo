#!/usr/bin/env node
/**
 * mo 的全局启动器：package.json 的 bin 指向这里，仓库内执行 `pnpm add -g .`
 * 之后即可在任意目录直接敲 `mo`（pnpm 以符号链接把包挂进全局，仓库内改动
 * 直接生效；旧写法 `pnpm link --global` 自 pnpm v11 起已移除，不可再用）。
 * 项目尚无构建步骤（tsx 直跑 TS），因此这里以子进程方式
 * 调起仓库内的 tsx 跑 src/cli.ts；将来引入构建产物时，把 bin 直接指向
 * dist/cli.js 即可，本文件可删。
 *
 * 命令的前提：仓库停留在原路径（link 是符号链接）、node_modules 已安装、
 * PATH 上有 Node ≥ 22（nvm 管理时仅交互式 shell 天然满足）。
 * 仅支持 macOS/Linux：node_modules/.bin/tsx 是 sh 脚本，Windows 的
 * spawnSync 无法直接执行（tsx.cmd 又因 CVE-2024-27980 需 shell: true）；
 * Windows 支持等引入构建产物（bin 直指 dist/cli.js）后再做。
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
// 子进程被信号终止（如 Ctrl-C、SIGTERM）时 status 为 null：转发同一信号，
// 调用方按 shell 惯例（128+N / WIFSIGNALED）即可区分「被中断」与「出错退出」
if (result.signal) {
  process.kill(process.pid, result.signal);
}
process.exit(result.status ?? 1);
