# M6 开工决策：任务集结构、TB 薄适配、runner 结构化与两端验收

- 日期：2026-08-27
- 问题：M6 spec 五项 In Scope（任务集 ~20 / Terminal-Bench 子集 / 一键回归 / trace 索引 / 对比报告模板）的实现形态定案。
- 无新 ADR：评估闭环全部是外围脚本 + 文档，不触碰 src 内核与既有 ADR 结论；若有第二次类似需求再谈抽象（三次法则第一次）。

## 1. 任务集结构：单目录、只增不换、元数据分层

- 目录仍是 `docs/eval/tasks/`，现有 T001–T006 **冻结不动**（换任务 = 换考卷，历史数据作废）。
- 新增自建 **T007–T020**（14 个）：带难度梯度（easy/medium/hard），沿用 `task.md + fixture/ + verify.sh` 格式，另加两样新要求（见 §5、§6）。
- Terminal-Bench 子集 **TB001–TB00x**（4–6 个，按环境可行性挑选）：与自建任务同目录，id 前缀区分。
- 每任务新增可选元数据 `task.json`：`{ "tier": "fast"|"slow", "runner": "host"|"docker", "added": "M6", "difficulty": "easy|medium|hard" }`。缺省 = fast/host（现有 6 个任务补一份，属于元数据标注不算换考卷）。
- **30 分钟口径**：DoD 1 的「30 分钟内前后对比」指 **fast 子集 + `-j` 并行**跑两遍 + compare 脚本出报告；全集（~24 个）留给里程碑收尾门禁。fast 子集目标 ≤12 个 × ≤3 分钟，`-j 4` 下两遍约 15–20 分钟。

## 2. Terminal-Bench 接入 = 薄适配（vendor 子集），不用 tbench harness

- 挑经典格式任务（`task.yaml` + `Dockerfile` + `run-tests.sh` + `solution/`），vendor 进任务目录：`task.md` 从 task.yaml 的 instruction 提取（一字不改），`Dockerfile`/`tests`/`run-tests.sh` 原样保留，`task.json` 标 `runner: docker`，目录里 `SOURCE.md` 记上游 repo + commit + license。
- 不装 terminal-bench Python 包、不写它的 agent adapter——mo 自己的 runner 直接编排 docker build/run，学习点在「容器化跑 agent 的 harness 形态」而非对接别人平台。
- **容器内跑 mo 的依赖问题**：宿主 node_modules 是 darwin/arm64 二进制，不能挂载进 linux 容器。方案：构建 `mo-eval-base` 基础镜像（node:22 + `npm ci` 按仓库 package-lock 装依赖），任务镜像 FROM 它；mo 源码与 traces 目录以挂载方式注入（源码只读、traces 可写，trace 仍归档到宿主 `traces/`）。
- 挑选原则（环境可行性 smoke 过才算数）：Dockerfile 自包含（不拉巨型依赖链）、run-tests.sh 不依赖外网、参考时长 ≤10 分钟。build 失败即换任务，不硬修上游。

## 3. runner 升级：结构化落盘 + 并行 + 指标单一实现

- `scripts/run-eval.sh` 升级（仍是 bash 薄壳 + python3 提取器）：
  - 每次 run 落 `docs/eval/runs/<stamp>-<label>.json`：环境块（git commit、model、preset、flags、任务集口径）+ per-task 结果（verdict、耗时、tokens in/out、调用数、干预数、压缩次数、上下文峰值、trace 路径、失败现场目录）+ 汇总。JSON 是机器事实源，`runs/*.md` 仍是人写结论（沿用现有惯例）。
  - `-j N` 并行（默认 1 保守：provider 无 429 重试，先 `-j 2`/`-j 4` 实测再加）；任务间天然隔离（host 任务各占 /tmp 工作目录，docker 任务各占容器）。
  - `-t fast|full`：fast = tier:fast 的任务（30 分钟对比口径）；full = 全集。
- **指标提取单一实现**（验证三律 3）：trace → 指标的解析只写一份（python3 单文件），runner 与 compare 共用；口径：
  - tokens in/out、**上下文峰值** = 各 assistant/message 的 `usage.inputTokens+outputTokens` 最大值
  - 调用数 = `tool/result` 事件数；**干预次数** = `permission/decision` 中 `source=="user"` 计数（`--yes` 下恒 0 属预期，报告标注口径）
  - 压缩次数 = `compaction/end` 事件数
- 失败任务 trace 可回放：M2 `--replay` 已免 API key，run JSON 里带 trace 绝对路径即满足 DoD 2。

## 4. 对比报告：脚本生成数字，人写结论

- 新增 `scripts/compare-runs.mjs <a.json> <b.json>`：输出 Markdown 报告（通过率与 delta、per-task 结果翻转表、token/耗时/干预/上下文峰值 delta、环境差异提醒——model/preset/commit 不同时显著提示**不同口径不可比**）。
- 模板即脚本输出 + 报告尾部的「结论：保留/回滚/待观察」人填区。模板文件落 `docs/eval/runs/README.md` 说明用法，不做独立平台（Not-in-scope）。

## 5. 两端验收：每个任务必须自证「verify 不恒真、也不过严」

- 自建新任务必须带 `solution/`（参考解：patch 或脚本，fixture 上机械执行可得正确状态）。
- 新增 `scripts/lint-tasks.sh`（不调 API、不跑 mo，秒级）：
  1. 原样 fixture 跑 verify.sh → 必须 **FAIL**（防恒真——恒真任务会静默抬高通过率）
  2. 套用 solution 后跑 verify.sh → 必须 **PASS**（防验收过严或 fixture 损坏）
  3. docker 任务额外做 build smoke（`--dry` 跳过则标注）。
- 现有 T001–T006 同样补 solution 并过 lint（补参考解不改考卷）。

## 6. 抗污染口径

- 自建 fixture 继续全自造（不用知名仓库知名 bug）。
- TB 是公开基准，答案可能已在模型记忆里：TB 分数**只与 mo 自己的历史比**（相对基线），不与榜单/SOTA 比；此局限写进 `docs/eval/README.md`。

## 7. DoD 3 的真实决策素材（收尾时定）

- 首选：新任务集（T007–T020 + TB）**首轮基线暴露的失败任务**——定位原因、修复（prompt/工具/配置），修复前后各跑一轮 fast 对比，报告驱动取舍。
- 退路（若首轮全绿）：system prompt 变体 A/B 或 `MO_COMPACT_AT` 压缩阈值 A/B。
- 无论哪条，产出 = 两份 run JSON + compare 报告 + 决策结论落 `docs/eval/runs/`。

## 8. 实施顺序与风险

- 顺序：① 基建（task.json/lint/runner JSON 落盘/compare，在现有 6 任务上验证）→ ② 自建任务分批加（每批过 lint + 抽 1–2 个真跑）→ ③ TB 子集 smoke 与接入 → ④ 全集基线 + run 记录 → ⑤ 真实决策 A/B → ⑥ 文档收尾（eval README、spec DoD、roadmap、retro）。
- 风险：docker 任务镜像构建慢（对策：mo-eval-base 一次构建复用）；API 并发限流（对策：-j 从 2 起步实测）；14 个新任务撰写工作量大（对策：分批 4–5 个，每批 lint 两端钉死再写下一批，避免最后一次性返工）。

- 影响：`scripts/`（run-eval.sh 升级、compare-runs.mjs、lint-tasks.sh 新增）、`docs/eval/`（tasks/ 新增 ~20 目录 + 现有任务补 task.json 与 solution、runs/ 新增 JSON 与 README）、`docs/eval/README.md`、spec/roadmap 状态。src/ 预期零改动（评估是外围）。
- 备选：接入 tbench 官方 harness（写 mo agent adapter）——不选，对接成本高且学到的是别人的平台而非容器化 harness 形态；自建小平台（DB/看板）——不选，Not-in-scope 且脚本+JSON 足够；把 TB 任务转写成本地 fixture（去掉 Docker）——不选，丢失「陌生 Ubuntu 环境从零操作」这一任务类型，且逐任务转写成本高于 docker build。
