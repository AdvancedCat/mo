# M5 — 沙箱与权限

- 状态：实现完成，待评审合并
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
   （`tests/danger-commands.test.ts` 钉死 37 条样例：五类全部 verdict=deny 并可归因到具体规则；`tests/mode-gate.test.ts` 经 runTurn 真实管线验证 decision 事件携带 source + matched + reason）
2. [x] `edit-only` 模式下 bash 工具不可用，任务仍可走文件编辑完成；
   （真机：T001 跨文件重构任务 `--permission edit-only` 跑通，verify 3/3；trace 显示 8 次编辑放行 + 1 次 bash 被 mode 规则拒绝并回喂改道文案，模型全程未用 shell）
3. [x] （若做 Seatbelt）沙箱内逃逸样例测试通过。
   （`tests/seatbelt.test.ts` 真机 11/11：写工作区外/写家目录/子 shell 与解释器包装逃逸/敏感读/网络出站全部被拒，工作区写读与 /dev/null 正常；另 `--yes --sandbox seatbelt` 端到端跑通 T001 verify 3/3）

## 学习目标

- Codex CLI 的沙箱分级设计：approval mode 与 sandbox 的正交关系 → [docs/notes/m5-sandbox-notes.md](../notes/m5-sandbox-notes.md)
- 命令解析的现实难度：shell 语法混淆（引号、子 shell、别名）下白名单的可靠性边界 → [ADR-0008](../adr/0008-static-parse-boundary-of-command-allowlist.md) + 同上笔记

## Retro

（完成后填写）
