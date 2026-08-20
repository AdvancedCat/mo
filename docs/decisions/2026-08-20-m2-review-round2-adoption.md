# M2 特性分支评审的采纳结论：七项全采纳（3 P1 + 4 P2）

- 日期：2026-08-20
- 问题：外部 agent 对 `feat/m2-observability`（tag `m2-observability`）的评审给出 3 个 P1、4 个 P2，哪些采纳、以什么范围落地？
- 结论：**七项全部采纳并已修复**。逐条复现验证均属实（F1 实测比评审描述更严重），修复成本低且不越 M2 边界，无一项属于凭想象设计或应推迟到 M3+。

## 采纳明细

| # | 级别 | 问题 | 复现验证 | 修复 |
|---|---|---|---|---|
| F1 | P1 | 尾部撕裂按解码后字符串算字节数，多字节 UTF-8 撕裂变 � 虚增 3 字节，truncateSync 多截上一条完整事件 | ✅ 实测恢复后两条 JSON 拼成一行、readEventFile 直接抛异常、整条 trace 不可读 | `readEventFileTolerant` 重写为 Buffer 字节级定位（lastIndexOf 0x0a），截断量按真实字节 |
| F2 | P1 | 跨目录 resume/fork：systemPrompt 声明原 cwd、工具用 process.cwd()，模型在错误仓库操作 | ✅ 代码路径直接确认 | `ResumeOutcome.originalCwd` + CLI `chdirToSessionCwd`（目录不存在明确报错退出）；真机验证：从 /tmp resume，pwd 回到原目录 |
| F3 | P1 | replay keptIntact 要求压缩前尾消息作为完整独立消息存在，与「摘要与保留 user 合并」语义冲突，测试稳定红（103/104） | ✅ vitest 复现 | 块级连续子序列比较（`blocksAppearIntact`）——容忍合并形态，同时避开 JSON 嵌套转义陷阱 |
| F4 | P2 | 压缩期间 Ctrl-C：messages() 在 provider try/catch 外，AbortError 炸穿 runTurn，无 turn/end、REPL 致命退出 | ✅ 代码路径直接确认 | 迭代开头独立 try/catch：abort → `turn/end: aborted`；其他错误 → `agent/error(context)` + error 终止 |
| F5 | P2 | 超大单条 user 消息把保留区边界推到最老 assistant，丢弃区只有几字符，压完反而更大且每迭代重复摘要 | ✅ 实测 1544 chars 越压越大 | selectCut 返回 droppedChars，`< minDroppedChars`（默认 2000，可配）放弃压缩；超大消息随新消息进来终将退出保留区。**勘误（第三轮评审）**：此修复的 droppedChars 统计方向反了（统计的是保留区），实际无效；真修复见 [第三轮采纳文档 F1](2026-08-20-m2-review-round3-adoption.md) |
| F6 | P2 | `--fork x --trace x --at N` 同源 writeFileSync 截断源 trace，永久删除 seq>N 历史（违反 append-only） | ✅ 代码路径直接确认 | forkToFile 拒绝同源（resolve 后比较）、拒绝已存在目标 |
| F7 | P2 | `persisted()` 返回内部数组引用，session/fork.atSeq 与 eventsLoaded 读到 append 之后的值 | ✅ 代码路径直接确认 | resumeSession 开头快照 `loadedCount` / `sourceTailSeq`，审计字段全部用快照 |

## 不采纳 / 另行处理

- 无。评审另提的流程项——「tag 已指向特性分支但未合入 main，与『合回 main 后打 tag』纪律不一致」：属实，属流程时序而非代码缺陷。该 tag 位置是应仓库所有者要求迁移的；由于分支与 main 是快进关系，合并后 tag 指向的 commit 即在 main 历史上，语义自洽，不回退。

## 教训（值得记录的两条）

1. **测试输出不能只看尾部**：F3 的红灯在上轮收尾时已存在，但当时用 `tail -3` 截断了 vitest 输出、只看到 Duration 行，把失败误判为全绿。本轮评审抓出。收尾命令应显式 grep `Tests ` 行或依赖退出码。
2. **字符串 ↔ 字节边界的三次踩坑**（本项目第二次）：多字节撕裂的字节计数（F1）、JSON 嵌套转义的比较（上轮）、合并形态的消息级比较（F3）——凡跨「文本表示层」的定位/比较，先问编码与形态是否同层。

- 影响：`src/core/event-log.ts`、`replay.ts`、`loop.ts`、`context-manager.ts`、`resume.ts`、`cli.ts`；新增 6 个测试（总 110），全部通过；三条 DoD 真机 trace replay 回归通过；F2 真机验证通过。
