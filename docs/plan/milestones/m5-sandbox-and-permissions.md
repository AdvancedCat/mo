# M5 — 沙箱与权限

- 状态：已完成（终审通过，随本轮合入 main；tag m5-sandbox-and-permissions）
- 预估周期：1–2 周
- 前置依赖：M4 完成

## 目标

在 M1 建立的唯一权限通道（ADR-0007）上构建完整的权限与沙箱体系，对照 Codex CLI 的分级实践。

## In Scope

- [x] 权限模式：`ask`（逐次确认）/ `auto`（白名单内自动放行）/ `edit-only`（只允许文件编辑）
- [x] 命令解析与白名单：识别具体命令与参数，而非仅前缀匹配
- [x] 审计事件：所有权限决策（放行 / 拦截 / 理由）入事件流
- [x] （可选，深度实践）macOS Seatbelt 系统级沙箱：文件系统与网络出站的 profile 限制

## Not in Scope

- ❌ Linux Landlock/seccomp（无环境；读到笔记层面即可）
- ❌ 容器化沙箱（Docker per-session）

## DoD

1. [x] 构造 5 类危险命令样例（递归删除、网络外传、写敏感路径、后台驻留、混淆命令），全部被拦截且审计事件完整；
   （`tests/danger-commands.test.ts` 钉死 43 条 deny 样例：五类全部 verdict=deny 并可归因到具体规则，终审补充组覆盖赋值注入/路径形式/剥壳缺口；另 13 条 ask 断言钉死 fail-closed 与白名单收紧口径；`tests/mode-gate.test.ts` 经 runTurn 真实管线验证 decision 事件携带 source + matched + reason）
2. [x] `edit-only` 模式下 bash 工具不可用，任务仍可走文件编辑完成；
   （真机：T001 跨文件重构任务 `--permission edit-only` 跑通，verify 3/3；trace 显示 8 次编辑放行 + 1 次 bash 被 mode 规则拒绝并回喂改道文案，模型全程未用 shell）
3. [x] （若做 Seatbelt）沙箱内逃逸样例测试通过。
   （`tests/seatbelt.test.ts` 真机 11/11：写工作区外/写家目录/子 shell 与解释器包装逃逸/敏感读/网络出站全部被拒，工作区写读与 /dev/null 正常；另 `--yes --sandbox seatbelt` 端到端跑通 T001 verify 3/3）

## 学习目标

- Codex CLI 的沙箱分级设计：approval mode 与 sandbox 的正交关系 → [docs/notes/m5-sandbox-notes.md](../notes/m5-sandbox-notes.md)
- 命令解析的现实难度：shell 语法混淆（引号、子 shell、别名）下白名单的可靠性边界 → [ADR-0008](../adr/0008-static-parse-boundary-of-command-allowlist.md) + 同上笔记

## Retro

**交付**（1 天完成，预估 1–2 周）：`src/permissions/` 五个新文件（shell-parser 624 行 / rules / policy / mode-gate / seatbelt）+ gate/loop/cli/args/bash 最小改动（loop.ts 净增 4 行——通道位置未动，符合 ADR-0007 的 M5 预告）。测试 354 个（+123，含终审修复补充组），全套绿；DoD 三项均有真机证据。终审轮发现与处置见 [decisions/2026-08-26-m5-review-adoption](../../decisions/2026-08-26-m5-review-adoption.md)。

**学到了什么**：

1. **正交分解是安全设计的骨架**（对照 Codex 的最大收获）：「能做什么」（沙箱物理边界）与「何时问人」（审批流程）拆开后各自演进、自由组合，任一层出错另一层兜底。如果把两者揉在一起（比如把白名单判断塞进沙箱 profile），每一档组合都要重新推理一遍。
2. **白名单的可靠性边界 = uncertain 的一等公民化**（ADR-0008）：与其追求解析一切 bash 语义（不可能），不如把「解析不了」变成显式输出并 fail-closed。三家（Codex/Claude Code/mo）殊途同归——解析是降噪手段，不是安全边界本身。
3. **隐性执行点是解析器的真正难点**：引号拼接、ANSI-C 转义这些「混淆」反而是简单的（归一化即破）；容易漏的是命令替换、进程替换、find -exec、xargs、eval/sh -c、管道进解释器这些**语法上完全合法的执行点**。每漏一个就是一个绕过通道。
4. **deny 文案是行为接口**：edit-only 真机跑 T001 时，模型收到改道文案后立刻切换 grep+editor 并在总结里主动说明环境限制——错误消息的质量直接决定模型的自纠错路径，比拦截次数更能说明权限层做对了。
5. **Seatbelt 实战的坑在路径语义**：subpath 不解析符号链接（/tmp ≠ /private/tmp）、/dev/null 被全局写禁误伤、sandbox-exec deprecated 但无替代。真机验证不可省——静态写 profile 与实际行为之间隔着一个内核。

**与业界实现的差异**：见 [docs/notes/m5-sandbox-notes.md](../notes/m5-sandbox-notes.md)（正交矩阵、三家解析路线、长驻 shell vs 每命令包装）。

**给 M6 的输入**：危险命令样例集（43 条 deny 钉死测试）可作为后续「改动→通过率」评估的固定资产；权限决策的审计事件（source/matched）让 trace 多了一个可分析维度。
