# 开源准备：许可证、路径脱敏、历史重写口径

- 日期：2026-08-27
- 问题：仓库拟开源，自查后需要定三件事——许可证、产出物中的本机绝对路径、git 历史中的个人邮箱与路径。
- 结论：
  1. **许可证 MIT**（LICENSE 落库，package.json 补 license 字段）；vendored 的 TB 任务保持 Apache-2.0 来源声明（各任务 SOURCE.md），与 MIT 不冲突。
  2. **eval 产出物路径一律仓库相对**：run-eval.sh 落 run JSON 时 trace 字段取相对仓库根的路径（运行时仍用绝对路径，只有落盘归档相对化）；compare-runs.mjs 消费 JSON 原文，无需改动。存量 15 个 runs 文件一次性清洗。
  3. **git 历史重写**（git-filter-repo）：全部历史中的提交邮箱替换为 GitHub noreply 地址（防爬虫收集个人邮箱）；历史文本中的本机绝对路径前缀替换为相对路径。重写后所有 commit hash 变化，m0–m6 tag 由 filter-repo 重定向；仓库内引用旧 hash 的注释按重写后的新 hash 修正。重写前以 git bundle 全量备份。
  4. **引用声明**：claude-code-prompt-notes.md 头部补「仅研究学习目的、版权归 Anthropic」声明；TB host 适配决策文档删去环境定性字样。
- 影响：LICENSE、package.json、scripts/run-eval.sh、docs/eval/runs/（15 文件）、docs/notes/claude-code-prompt-notes.md、docs/decisions/2026-08-27-m6-tb-host-adaptation.md、README.md、.env.example（新增）、git 全历史与 tag
- 备选：不重写历史（历史中的路径与邮箱永久可检索——否）；filter-branch 替代 filter-repo（慢且易错——否）；开源仓库去掉 eval runs JSON（丢评估基线——否）
