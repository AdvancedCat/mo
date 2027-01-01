---
name: code-explore
description: >
  编码前的系统探索、代码考古与架构设计技能（整合 pstack 的 /how、/why、/architect 能力）。
  当需要理清模块调用链（How）、追查某段代码或约束的历史动机与隐式不变量（Why）、
  或在动键盘前做方案权衡与爆炸半径评估（Architect）时使用。
---

# Code Explore（How / Why / Architect）

在写第一行代码之前先把系统摸透，避免“盲改拆掉承重墙”。根据问题选择对应模式：

## Mode 1：How（拆解运转机制）

适用于：“这个功能/模块是怎么跑起来的？”

1. 定位入口文件与关键符号（优先使用代码检索工具，按调用链追踪）。
2. 运行 `node scripts/check-arch-boundaries.mjs --json` 或检查模块导入方向，确认其所属分层（`core / render / frontend / provider / permissions / tools / security / preset / cli`）。
3. 按固定结构输出：
   - **Overview**：一句话说明职责；
   - **Where Things Live**：核心文件路径与职责表；
   - **How It Works**：端到端数据流/控制流；
   - **Gotchas / Invariants**：容易踩坑的边界条件。

## Mode 2：Why（代码考古与意图追踪）

适用于：“为什么这里要这样写？这段逻辑能不能删/改？”

1. 检索关联 ADR（`docs/adr/`）和轻量决策日志（`docs/decisions/`）。
2. 用 `git log -S "<symbol>" --oneline` 或 `git log -L <start>,<end>:<file>` 追踪引入该逻辑的原始 commit 与 PR 背景。
3. 明确指出：
   - 该设计最初防的是哪一类故障/回归；
   - 对应的回归测试文件在哪里；
   - 若要变更它，是否会推翻已有 Accepted ADR（若是，须先写新 ADR，不能静默推翻）。

## Mode 3：Architect（编码前设计推演）

适用于：新增跨模块能力、改动 `src/core/` 或准备拆 Stacked PRs 之前。

1. **先画边界**：明确改动落在哪几层，核对 `scripts/check-arch-boundaries.mjs` 中的 `LAYER_DEPENDENCY_POLICY`，确保不引入非法跨层依赖。
2. **评估爆炸半径（Blast Radius）**：列出受影响的文件、恢复清单（resume/replay 绑定项）与既有回归测试。
3. **方案对比（2–3 个候选）**：对每个候选列出优点、缺点、是否违背 ADR-0005（核心循环小、能力外挂）与“三次法则”。
4. **拆分提案**：如果净改动预计 > 450 行或跨多个独立关注点，提前给出 Stacked PRs 切片方案（每层 base/head 与独立验证方式）。
5. **决策落盘判断**：架构级不可逆变更写 `docs/adr/`；一般方案取舍写 `docs/decisions/`。
