# GitHub Actions 自动化流水线（P0 + P1）

- 日期：2026-12-29
- 问题：仓库发布 PR 后缺少自动化门禁，确定性检查、跨平台行为、开源卫生与 eval 考卷两端验收均依赖人工执行。
- 结论：落地 P0（PR 必过门禁）+ P1（按路径触发的专项检查、非阻断 macOS 验证与架构观测），共四条 workflow + 一个本地/CI 共用的卫生检查脚本：
  1. **[ci.yml](../../.github/workflows/ci.yml)**（`push: main`、`pull_request`、`workflow_dispatch`，阻断门禁）：
     - `test-ubuntu`（Node 22）：`pnpm install --frozen-lockfile`、`typecheck`、`pnpm test`、`node bin/mo.js --help`；
     - `test-windows-paths`（Node 22）：仅跑跨平台文件工具与路径策略单测子集（`policy`/`tool-path`/`glob`/`grep`/`str-replace-editor`），避开 POSIX-only 的 `bash.test.ts`；
     - `hygiene`：调用 [check-repo-hygiene.mjs](../../scripts/check-repo-hygiene.mjs) 校验禁止入库文件（`traces/`、`.env`）、eval run JSON 路径脱敏、PR 非 merge commit 英文 Conventional Commit 规范；运行 `gitleaks` 密钥扫描；输出 ADR-0005 `src/core/` 变更与 `loop.ts` 300 行警示线摘要（仅提示、不阻断）。
  2. **[macos-seatbelt.yml](../../.github/workflows/macos-seatbelt.yml)**（`push: main`、`pull_request`、`workflow_dispatch`，**非强制 / 非阻断**）：
     - 每次 PR 仍自动在 `macos-latest` 跑全量 `pnpm test`（覆盖真实 `sandbox-exec` Seatbelt 逃逸测试与 APFS 大小写不敏感 FS）+ CLI 启动器冒烟；
     - 因 PR #3 实测 GitHub 免费 macOS arm64 池高峰期排队 15 分钟后被平台取消（`runner_id: 0`），将其从 `ci.yml` 独立拆出并配置 `continue-on-error: true`，不设为 Branch Protection Required check——成功提供真机 macOS 信号，排队取消或失败不拖慢/阻塞主 CI 与 PR 合并。
  3. **[pr-title.yml](../../.github/workflows/pr-title.yml)**（`pull_request: [opened, edited, synchronize, reopened]`）：独立校验 PR 标题（英文 `type(scope): subject`），修改 PR 标题/正文时不重跑全套单测。
  4. **[eval-tasks-lint.yml](../../.github/workflows/eval-tasks-lint.yml)**（按路径过滤：`docs/eval/tasks/**`、`scripts/lint-tasks.sh` 与自身）：预装 TB host Python 依赖（`pytest numpy sympy requests flask`）后运行 [lint-tasks.sh](../../scripts/lint-tasks.sh) 执行离线两端验收。
  5. 在 workflow 的 `pnpm/action-setup@v4` 显式固定 `version: 12`，不在 `package.json` 写 `packageManager` 字段——避免 pnpm v12 默认 `manage-package-manager-versions` 在离线/沙箱环境中联网解析包管理器元数据导致本地 `pnpm run` 阻塞。
- 影响：`.github/workflows/{ci,macos-seatbelt,pr-title,eval-tasks-lint}.yml`、`scripts/check-repo-hygiene.{mjs,d.mts}`、`tests/repo-hygiene.test.ts`、`package.json`
- 备选：
  - 每次 PR 自动跑真实 LLM eval（慢、烧钱、非确定性，暂不接入，后续按需走 `workflow_dispatch`）；
  - 每次 push 自动触发 AI Code Review Bot（与 `AGENTS.md` 独立审核四条纪律冲突，易导致挑刺-修复循环，否）；
  - Windows 跑全量 `pnpm test`（`bash.test.ts` 与 `bin/mo.js` 强依赖 POSIX，等未来引入构建产物与 Windows shell 适配后再扩）；
  - 引入 ESLint / Prettier 门禁（当前零 lint 配置，先不引入存量格式化噪音）。
