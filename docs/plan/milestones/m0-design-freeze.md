# M0 — 设计冻结

- 状态：已完成（2026-08-19，tag `m0-design-freeze`）
- 预估周期：~1 周
- 前置依赖：无

## 目标

在写任何 agent 代码之前：冻结架构不变量，建立对 minimal agent loop 的完整心智模型。**"先想清楚再动手"的制度化。**

## In Scope

- [x] 精读 1–2 个业界开源 harness 源码（清单见 [reading-list](../../notes/reading-list.md)），重点：minimal loop、session log、事件设计，产出笔记至 `docs/notes/`（deepseek-harness + pi-mono，见 [harness-minimal-loop.md](../../notes/harness-minimal-loop.md)、[harness-session-log.md](../../notes/harness-session-log.md)）
- [x] 阅读 Claude Code 泄漏的系统提示词与工具定义整理仓库，逐句记录值得学的工程决策（见 [claude-code-prompt-notes.md](../../notes/claude-code-prompt-notes.md)）
- [x] 阅读 Anthropic《Building Effective Agents》（含姊妹篇《Writing tools for agents》，合入 [m0-notes.md](../../notes/m0-notes.md)）
- [x] 评审 ADR-0003 ~ 0007：逐条对照业界开源实现验证取舍，全部转为 Accepted（各 ADR 均附「评审记录（M0）」小节）
- [x] 画出 minimal loop 的完整数据流图（含 tool calling 的消息结构与流式事件）（见 [m0-notes.md](../../notes/m0-notes.md) 第二节）
- [ ] （可选）搭建 TS 工具链骨架：package.json / tsconfig / vitest / lint——**未做**，留给 M1 开工第一件事，保持 M0 纯文档冻结

## Not in Scope

- ❌ 任何 agent 功能代码（loop、工具、provider 一律不写）
- ❌ 插件系统设计细节（M4 的事，现在只保 ADR-0006 的接口缝）

## DoD

1. `docs/adr/` 中 0003–0007 全部 Accepted，每条都经过与业界开源实现的对照验证；
2. 能**不查资料**在白板上画出 minimal loop 数据流，说清每一跳的数据形状；
3. `docs/notes/` 下有业界 harness 源码阅读笔记与 Claude Code 提示词笔记。

## 学习目标

- tool calling 协议的消息结构（assistant message / tool_call / tool result 的准确形状）
- 持久 shell 与 str_replace_editor 这两个工具的设计取舍（为什么是这两个）
- 业界实现如何用最小机制表达"一个完整 agent"

## Retro

**学到了什么**

- 两个业界先例（deepseek-harness / pi-mono）都以 append-only 事件日志为唯一事实来源、模型可见历史由投影派生——ADR-0003 不是理论洁癖，是行业标准做法。分歧只在结构（线性 seq vs 树形）与粒度（chunk 级 vs message 级），mo M1 取「线性 + message 级」。
- **工具描述是行为规范的第一载体**：Claude Code 把并行规则、必须先 Read 再 Edit、git 安全协议全写进工具 description 而非系统提示词。错误消息与 description 一体设计（写明会 FAIL 的条件与补救方法）。
- str_replace 的「零匹配 / 多匹配」两类错误文案在 dsh、pi、Claude Code 三家语义一致——错误消息就是给模型的接口文档，是跨实现的共识。
- 《Building Effective Agents》的「复杂度放 prompt 而非框架」实为分散论点的合成（最成功实现用简单可组合模式、直连 API、从最简开始）；量化数字（>20 工具退化、25k token 截断）在姊妹篇《Writing tools for agents》。

**预期与实际不符**

- 原以为 deepseek-harness 是极简参考；实际是重插件化实现（~50 packages、Cordis 框架），循环本体 496 行但接缝层庞大。真正的极简参照是 pi（796 行单文件）。**M1 以 pi 为形态参照、以 dsh minimal preset（bash + str_replace_editor + 固定 prompt）为配置参照**。
- Claude Code 的 auto-compact 提示词抓取不到（泄漏均为新会话，压缩提示词只在上下文将满时注入）——M2 调研需另找社区逆向材料，这是已知缺口。
- Claude Code 2.0 相比 1.x 删了 MultiEdit/LS、提示词瘦身——方向是工具更少、约束向工具描述与 harness 层迁移，验证 M1「两工具」起步。

**对后续里程碑的修正**

- M1：trace 从 message 级事件起步（信封带 seq 与派生关系）；fork 采用 pi 式「拷贝前缀到新文件」；权限拒绝以 `is_error` 的 tool_result 回喂模型（不静默挡掉）；max-iterations 兜底必须有。
- M1 开工第一件事：搭建 TS 工具链骨架（M0 可选项，未做）。
- DoD 第 2 条（不查资料白板画出 minimal loop 数据流）需项目所有者自测，参照图为 [m0-notes.md](../../notes/m0-notes.md) 第二节。
