# 工程原则短名卡（Principles）

用于在 Playbook 执行与代码复核中快速引用（与根目录 `AGENTS.md` 同源，不重复展开长文）：

1. **Goal-First Alignment（目标先行）**：动键盘前先用自己的话复述目标、验收标准与 Not-in-scope。
2. **Reproduce First（复现先行）**：修 Bug 必先写“当前代码必然失败”的复现用例，且输入量级与真实场景对齐（验证三律 #1）。
3. **Same-Frame Comparison（同口径同时刻）**：期望与实际必须从同一时刻、同一派生视图与同一编码层比较（验证三律 #2）。
4. **Single Implementation（同一语义单一实现）**：同一份数据的解析、容错、校验与门禁逻辑只写一份，本地与 CI/Agent 共用（验证三律 #3）。
5. **Fix Root Causes（根因修复）**：不靠放宽断言、绕过测试或加临时补丁让 CI 变绿。
6. **Enforce via Tools, Not Prose（规则工具化）**：同类问题出现两次即固化到 `check-arch-boundaries.mjs`、`check-repo-hygiene.mjs` 或单测，报错自带正确替代写法。
7. **Narrow Verifiable Units（窄 PR 单元）**：单 PR 聚焦单一主题（建议 ≤ 15 文件 / ≤ 450 净行）；大任务拆成可逐层独立验证的 Stacked PRs。
8. **Green CI ≠ Done（写/验分离）**：编译和单测绿灯不等于可合入；须由独立 Verifier 在真实运行面验证并产出绑定 HEAD SHA 的 `PASS` 凭证。
9. **Bottom-Up Landing（自下而上合入）**：PR 栈从栈底（base === `main`）向上串行合入，遇到首个非 `PASS` 即停，绝不越级合入。
10. **Two-Round Review Cap（两轮收口）**：独立审阅并行初审、主责一次汇总修复，仅在改动触及核心/安全时做 verify-only 第二轮复核，绝不进入第三轮。
