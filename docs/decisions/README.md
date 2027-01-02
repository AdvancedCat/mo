# 决策日志（轻量）

ADR 的低门槛版：不够格进 ADR 的一般性结论（特性设计、技术取舍、调查结果）落这里。将来若某条结论升级为架构决策，提炼成 ADR，并在原文件标注"已升级为 ADR-XXXX"。

## 格式

一个文件一次结论：`YYYY-MM-DD-<slug>.md`

```markdown
# <标题>

- 日期：YYYY-MM-DD
- 问题：<一句话>
- 结论：<几句话，明确到可执行>
- 影响：<涉及的 ADR / 里程碑 spec / 文件>
- 备选：<考虑过但没选的方案及原因；可省略>
```

## 索引

新条目在此追加一行：

| 日期 | 结论 | 影响 |
|---|---|---|
| 2027-01-02 | [B1 ViewModelStore 流式更新优化设计：单一投影状态机 + 可选 `renderDelta?` 同步增量路径、暂缓跨事件异步队列、3-PR 切片与独立拆分两项 TUI 缺陷（#37/#38）](2027-01-02-b1-viewmodel-streaming-design.md) | M9 spec、`roadmap.md`、`future-directions.md`、Issue #7 / #37 / #38（后续 `src/render/*`，`src/core/` 零改动） |
| 2027-01-01 | [高吞吐、高确定性 AI 协同研发与 PR 交付工作流：Playbook 路由 Skills、AST 架构边界守卫、SHA 绑定独立 Verifier、Stacked PR 托管与自下而上合入](2027-01-01-pr-delivery-workflow.md) | `.agents/skills/` 三技能、`scripts/{check-arch-boundaries,verify-pr,pr-stack}.{mjs,d.mts}`、三单测、`package.json`、`ci.yml`、PR 模板、`AGENTS.md` |
| 2026-12-29 | [GitHub Actions 自动化流水线（P0 + P1）：Ubuntu/Windows 路径子集强门禁、macOS Seatbelt 独立非阻断、英文提交与开源卫生检查、ADR-0005 核心层非阻断观测、eval 任务离线两端验收](2026-12-29-github-ci-pipeline.md) | `.github/workflows/` 四文件、`scripts/check-repo-hygiene.{mjs,d.mts}`、`tests/repo-hygiene.test.ts`、`package.json` |
| 2026-12-17 | [文件工具路径契约：单一解析入口 `resolveToolPath`/`displayToolPath` + cwd 视角输出路径；修 glob/grep 绝对路径失效、不可用输出与敏感路径权限对齐](2026-12-17-tool-path-contract.md) | src/tools/path.ts（新增）、glob/grep/str-replace-editor、rules/policy、五个测试文件 |
| 2026-08-27 | [开源准备：MIT 许可证、eval 产出路径相对化、git 历史重写（邮箱 noreply + 路径脱敏）、引用声明](2026-08-27-open-source-prep.md) | LICENSE、package.json、run-eval.sh、runs/ 15 文件、README、全历史与 tag |
| 2026-08-27 | [M6 评审轮采纳（终审）：验收器防篡改重拷 + T020 考卷哈希钉死 + compare SKIP 语义实现 + 文档三笔误；docker 路线与 watchdog 孤儿化记录在案](2026-08-27-m6-review-adoption.md) | run-eval.sh、compare-runs.mjs、eval-metrics.py、T020 verify、eval README/m6-baseline |
| 2026-08-27 | [M6 ③ TB 接入形态变更：容器路线挂起（registry 断流实测）→ host 翻译 ×4（五条机械替换规则）；容器代码保留](2026-08-27-m6-tb-host-adaptation.md) | TB001–TB004、run-eval-docker.sh、pip --user 预装清单 |
| 2026-08-27 | [M6 开工决策：任务集结构（单目录只增不换 + task.json 分层）、TB 薄适配 vendor、runner JSON 落盘 + 指标单一实现、两端验收 lint](2026-08-27-m6-kickoff-decisions.md) | scripts/ 三脚本、docs/eval/（tasks ~+20、runs JSON）、src 零改动 |
| 2026-08-26 | [M5 评审轮采纳：白名单写通道收紧、赋值前缀 deny、敏感读降 ask、basename 归一（终审 4 修 4 记录）](2026-08-26-m5-review-adoption.md) | rules/policy/seatbelt + 10 测试；ADR-0008 转 Accepted；M5 spec 数字修正 |
| 2026-08-26 | [M5 开工决策：两轴正交、verdict 三态、模式矩阵与 Seatbelt 形态](2026-08-26-m5-kickoff-decisions.md) | ADR-0008、M5 spec、src/permissions/ 等（见文末影响清单） |
| 2026-08-20 | [M1 第二轮评审采纳：全管线取消语义、maxTokens 穿透、EOF 挂起提问修复；M2/M4 spec 修订](2026-08-20-m1-round2-review-adoption.md) | loop / anthropic / render / cli + 8 测试；M2、M4 spec |
