# 源码阅读与资料清单

> M0 部分已于 2026-08-19 完成，产出见 `docs/notes/` 下对应文件。

按里程碑组织，**每项都带阅读问题**——带着问题读，笔记才有产出。阅读目的始终是**理解设计取舍**，而非复刻任何一家的代码。笔记写在本目录下，一源一文件。

## M0 — 设计冻结（✅ 已完成）

### 1. 业界开源 harness 源码（选 1–2 个精读）

候选（均为公开开源项目）：

- DeepSeek Harness：https://github.com/deepseek-ai/deepseek-harness （MIT）
- 其他极简风格的 OSS agent CLI，可自行补充并列对比

带着这些问题读：

- minimal 形态的 loop 到底长什么样：数据流每一跳的形状？总行数多少？
- 持久 bash + 结构化编辑器两个工具的 schema 与错误消息怎么写的？
- session log 的事件类型有哪些？版本化怎么做的？resume / fork / replay 建立在流上的哪一层？
- 多运行形态（minimal / standard 等）如何由同一内核组合出来？

产出：`harness-minimal-loop.md`（数据流图 + 关键取舍记录）、`harness-session-log.md`

### 2. Claude Code 泄漏的系统提示词与工具定义

检索 GitHub 上整理 system prompts of AI tools 的仓库（如 x1xhlol/system-prompts-and-models-of-ai-tools）。

带着这些问题读：

- 工具描述的写法：每个工具的 schema 描述里藏了多少行为约束？
- 环境信息（git 状态、目录结构）如何注入？何时注入？
- todo 工具的行为约束（何时必须用、何时禁止）？
- 压缩（auto-compact）触发时机与保留策略的提示词表达？

产出：`claude-code-prompt-notes.md`

### 3. Anthropic《Building Effective Agents》

https://www.anthropic.com/engineering/building-effective-agents

核心命题：workflow vs agent 的区分、复杂度尽量放 prompt、简单组合优于复杂框架。验证 mo 的 ADR-0004 / 0005 是否与其一致。

产出：合入 `m0-notes.md`

## M2 — 可观测与可恢复

- 精读对象：业界开源 harness 的 compaction / session 实现细节
- Claude Code auto-compact 的泄漏分析与社区逆向笔记
- 问题：压缩时机怎么判？丢什么留什么？摘要由谁生成（主模型 / 便宜模型）？

## M3 — 能力扩展

- Claude Code 子 agent（Task 工具）的提示词与摘要回传机制
- SWE-agent 论文：Agent-Computer Interface——工具接口设计如何影响成功率（ACI 概念的出处）
- 问题：为什么工具"少而描述精"优于"多而全"？

## M5 — 沙箱与权限

- Codex CLI 源码（Rust）：macOS Seatbelt profile、Linux Landlock+seccomp、approval mode 分级
- 问题：沙箱与审批为何正交？白名单的解析层级？

## M6 — 评估闭环

- Terminal-Bench：https://www.tbench.ai （任务结构与验收方式）
- SWE-bench Verified：任务来源、防污染讨论
- 问题：自建任务怎么设计才既可验收又不被模型"背答案"？
