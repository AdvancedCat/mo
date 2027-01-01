# 高吞吐、高确定性 AI 协同研发与 PR 交付工作流

- 日期：2027-01-01
- 问题：项目已有 CI 门禁与审核纪律，但缺少将“目标对齐 → 探索设计 → 架构硬守卫 → 窄 PR 拆分 → 写/验分离自证 → PR 托管与自下而上合入”串成端到端闭环的可执行工具与按需加载规程；若全部写进 `AGENTS.md` 又会造成常驻上下文膨胀。
- 结论：借鉴 `pstack`（Lauren Tan / `@poteto`）的核心范式（规则工具化、按需 Playbook 路由、Green CI ≠ Done、Bottom-Up Merging），在不引入新 npm 依赖、不改动 `src/` 业务代码的前提下，落地四支柱完整工程套件：
  1. **场景化 Playbook 路由与研发 Skills（`.agents/skills/`）**：
     - `pr-workflow`：单入口路由（目标反向复述 → 按需加载 `feature` / `bugfix` / `refactor` / `stack` / `babysit` / `shipping` 六份 Playbook + 短名原则卡 `references/principles.md`）；
     - `code-explore`：编码前 How / Why（代码考古）/ Architect（边界与爆炸半径评估）规程；
     - `pr-verifier`：写/验分离的独立验证规程，要求产出带实证与 HEAD SHA 绑定的 `PASS` / `PASS+NOTES` / `FAIL` 裁决。
  2. **确定性架构边界静态守卫（`scripts/check-arch-boundaries.mjs` + `pnpm run arch`）**：
     - 复用项目已有的 `typescript` 编译器 AST 解析（零新增依赖、零注释/字符串误报），校验 `src/` 各层依赖白名单（对齐 ADR-0002 / 0005 / 0006 / 0007）以及 `src/core/**` 禁止直接写 `console.*` / `process.std*.write`（仅显式豁免 `src/core/event-log.ts` 的订阅者异常 `console.error` 兜底）；
     - 每条违规报错均附带原因（`why`）与正确替代写法（`fix`），支持 Agent 一次自愈；接入 `.github/workflows/ci.yml` 的 `test-ubuntu` 作为阻断门禁。
  3. **独立 Verifier 确定性验证器（`scripts/verify-pr.mjs` + `pnpm run verify`）**：
     - 统一串联 `typecheck`、`arch`、`hygiene`、`commits`、`vitest run`（只认退出码与完整 Tests 行）、真实 CLI 启动面冒烟（`--help`、未知参数与缺值 fail-fast）及窄 PR 范围观测（> 15 文件 / > 450 净行 / 触及 `src/core/` / `loop.ts > 300` 行触发 `PASS+NOTES`）；
     - 仅在工作区干净且全套必检项通过时输出绑定当前 HEAD SHA 的 `<!-- mo-verifier: PASS|PASS+NOTES sha=<HEAD> -->` 凭证；`--skip-tests` 返回 `INCOMPLETE` 且禁止颁发凭证。
  4. **Stacked PR 栈观测、托管与自下而上合入引擎（`scripts/pr-stack.mjs` + `pnpm run stack`）**：
     - `babysit` 与 `shipping` 共享单一门禁实现 `evaluatePRReadiness`（验证三律 #3），严格校验 HEAD SHA 一致性（新 commit 推送后旧 `PASS` 自动失效为 `STALE`），沿用既有决策默认将非强制 `macos-seatbelt` job 记为非阻断提示（可用 `--strict-macos` 收紧）；
     - `ship` 严格执行 Bottom-Up Merging（遇到首个未就绪 PR 即截断，默认 dry-run，显式 `--execute` 才合并），合入栈底前自动将相邻子 PR retarget 到 `main` 并在主干前移后暂停要求上层 rebase + 重验。
- 影响：`.agents/skills/{pr-workflow,code-explore,pr-verifier}/`、`scripts/{check-arch-boundaries,verify-pr,pr-stack}.{mjs,d.mts}`、`tests/{arch-boundaries,verify-pr,pr-stack}.test.ts`、`docs/workflow.md`、`README.md`、`package.json`、`.github/workflows/ci.yml`、`.github/pull_request_template.md`、`AGENTS.md`、`docs/decisions/README.md`
- 备选：
  - 引入 ESLint + `eslint-plugin-boundaries` 做架构检查：沿用 `2026-12-29-github-ci-pipeline.md` 结论，暂不引入存量 ESLint 配置与额外依赖，复用现有 `typescript` AST 即可零成本精准覆盖；
  - 将完整 Playbook 写进 `AGENTS.md`：违背去散文膨胀原则，改用 `.agents/skills/` 按需加载；
  - 引入外层多 Agent 自动守护进程（类 `noodle` 后台轮询自动合并）：当前仓库以人工掌控里程碑节奏为主，先通过显式触发的 `pnpm run stack ship --execute` 落地确定性合入，避免无人值守误合，后续真有高并发需求再按三次法则演进。
