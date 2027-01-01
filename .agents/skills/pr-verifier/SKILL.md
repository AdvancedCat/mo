---
name: pr-verifier
description: >
  写/验分离的独立 PR 验证技能（Independent Verifier）。
  当编码完成准备提 PR、推送了新 commit 需要刷新验证凭证、或在 shipping 合入前需要独立背书时触发。
  必须运行确定性验证脚本并补充真实运行面检查，产出绑定当前 HEAD SHA 的 PASS / PASS+NOTES / FAIL 裁决报告。
---

# Independent PR Verifier（独立验证器）

核心铁律：**Green CI ≠ Done，Author ≠ Verifier。**
编写代码时的上下文带有确认偏误，独立验证必须在干净心态下（优先通过独立子 Agent 或全新上下文）用实证说话。

## 验证流程

### Step 1：确认工作区与范围
1. 检查 `git status -sb` 与 `git log --oneline main..HEAD`（或目标 base 分支）。
2. 若工作区仍有未提交改动，先提醒提交后再颁布正式凭证（未提交状态下 `verify-pr.mjs` 不会生成可合入标记）。
3. 核对 PR Charter：改动是否严守 Not-in-scope？是否夹带无关修改？

### Step 2：执行确定性全量验证脚本
运行单一实现验证器（将 `<base>` 替换为当前 PR 的真实 base 分支，如 `main` 或栈下层分支）：
```bash
node scripts/verify-pr.mjs --base <base> --markdown
```
- **严禁**使用 `--skip-tests` 作为最终合入凭证。
- **严禁**截断 `Tests` 汇总行；只认退出码与完整统计。
- 若本机处于 macOS 且改动触及 `src/permissions/`、`src/tools/bash.ts` 或沙箱策略，确保在非嵌套沙箱环境中通过 `tests/seatbelt.test.ts` 真机测试。

### Step 3：真实运行面抽检（超越单测）
针对本次 `git diff <base>..HEAD` 触及的模块，至少执行 1 项与改动同构的真实运行面验证：
- 改动 CLI / args / preset：实际运行 `node bin/mo.js` 对应参数组合，核对退出码与输出；
- 改动 `scripts/` 或工作流工具：实际跑一遍新增 CLI 命令（含合法与非法输入路径）；
- 改动 `src/core/replay.ts` / `resume.ts` / `render/`：在真实或夹具 trace 上跑端到端回放/渲染行为；
- 改动缺陷修复：确认新加的回归测试在修复前逻辑下确实能复现失败，修复后与同构测试一起通过。

### Step 4：出具结构化裁决并绑定 HEAD SHA

裁决标准：
- **`PASS`**：全部硬门禁退出码 0、工作区干净、真实运行面抽检通过、无遗留风险提示。
- **`PASS+NOTES`**：全部硬门禁通过，但存在需要人工/合入者知晓的注意事项（例如改动 > 450 行、触及 `src/core/`、或有非阻断环境说明）。
- **`FAIL`**：任一硬门禁失败、存在未复现/未覆盖的高风险回归、或未遵守架构边界。

将 `node scripts/verify-pr.mjs --base <base> --markdown` 生成的完整 Markdown 报告（顶部包含 `<!-- mo-verifier: PASS|PASS+NOTES|FAIL sha=<HEAD_SHA> -->`）补充 Step 3 的真实运行面抽检记录后，粘贴到 PR 正文“验证证据”段或以独立 PR 评论发表。

> **防过期机制**：只要分支推送了任何新 commit，HEAD SHA 变化，`scripts/pr-stack.mjs` 会自动把旧凭证判定为 `STALE` 并阻断合入，此时必须重新执行本流程。
