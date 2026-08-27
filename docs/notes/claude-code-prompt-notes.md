# Claude Code 泄漏提示词与工具定义笔记

- 来源：`x1xhlol/system-prompts-and-models-of-ai-tools`（commit `1e4203a`，2026-08-11）
- 主材料：`Anthropic/Claude Code 2.0.txt`（自标 Claude Code v2.0.0，2025-09-29，模型 claude-sonnet-4-5，1150 行，含 system prompt + 全部工具定义，下引 **[2.0:行号]**）
- 对照材料：`Anthropic/Claude Code/Prompt.txt` + `Tools.json`（2025-08-19，claude-sonnet-4，下引 **[1.x]**）
- 精读日期：2026-08-19。英文均为原文摘录（长段有截断）
- **引用声明**：本笔记仅作研究与学习目的的摘录与转述；所引英文原文版权归 Anthropic 所有。材料来自第三方公开转载（来源见上），非官方发布，准确性以官方为准。

## 总览：提示词的结构

2.0 版结构：① 安全边界（置顶，出现两次）→ ② 沟通风格与客观性 → ③ 工具使用总则（并行批处理、通道分离）→ ④ 各机制说明（system-reminder、hooks、docs 路由）→ ⑤ 环境信息块（`<env>`）→ ⑥ 工具定义。**行为规范的重头在工具 description 里，不在系统提示词里**（见 §1）。

## 1. 工具描述写法：schema 里藏行为约束

**Bash** [2.0:195-235]——description 开头就划定职责边界并禁用 shell 文件操作：

> "IMPORTANT: This tool is for terminal operations like git, npm, docker, etc. DO NOT use it for file operations (reading, writing, editing, searching, finding files) - use the specialized tools for this instead."
> "Avoid using Bash with the `find`, `grep`, `cat`, `head`, `tail`, `sed`, `awk`, or `echo` commands... File search: Use Glob (NOT find or ls); Content search: Use Grep (NOT grep or rg); Read files: Use Read (NOT cat/head/tail)..."

并行/串行规则也写在 description 里：

> "If the commands are independent and can run in parallel, make multiple Bash tool calls in a single message; If the commands depend on each other and must run sequentially, use a single Bash call with '&&' to chain them together... DO NOT use newlines to separate commands"

数值约束直接给出：超时 120000ms、输出超 30000 字符截断；连 `description` 参数都带 few-shot（"Input: ls / Output: List files in current directory"）。完整的 **git commit 协议与 PR 创建协议**也内嵌在 Bash description 里（见 §5）。

**Edit** [2.0:391-401]——三条硬约束全在 description：

> "- You must use your `Read` tool at least once in the conversation before editing. This tool will error if you attempt to edit without reading the file.
> - ...ensure you preserve the exact indentation (tabs/spaces) as it appears AFTER the line number prefix. The line number prefix format is: spaces + line number + tab...
> - The edit will FAIL if `old_string` is not unique in the file. Either provide a larger string with more surrounding context to make it unique or use `replace_all`..."

注意它**解释了行号前缀格式**（Read 输出的 cat -n 格式坑）——把工具间的输出格式约定也写进 description。

**Write** [2.0:1122-1131]：

> "- If this is an existing file, you MUST use the Read tool first... - NEVER proactively create documentation files (*.md) or README files. Only create documentation files if explicitly requested by the User."

**Read** [2.0:640-657]——降低模型犹豫的设计：

> "Assume this tool is able to read all files on the machine. If the User provides a path to a file assume that path is valid. It is okay to read a file that not exist; an error will be returned."
> "It is always better to speculatively read multiple files as a batch that are potentially useful."

**Task（子 agent）** [2.0:714-739]——description 里列 agent 类型与各自工具白名单、何时不用、无状态约束：

> "3. Each agent invocation is stateless. You will not be able to send additional messages to the agent... your prompt should contain a highly detailed task description... and you should specify exactly what information the agent should return back to you in its final and only message to you."
> "When the agent is done, it will return a single message back to you. The result returned by the agent is **not visible to the user**."

工具清单演变（值得注意的瘦身）：2.0 共 15 个工具，**删掉了 1.x 的 MultiEdit 和 LS**，KillBash 改名 KillShell，新增 SlashCommand——编辑能力向单一 Edit 收敛。

## 2. 环境信息注入

固定模板在 system prompt 末尾、工具定义之前 [2.0:165-175]：

> "Here is useful information about the environment you are running in:
> \<env\>
> Working directory: ...
> Is directory a git repo: No
> Platform: linux
> OS Version: ...
> Today's date: 2025-09-29
> \</env\>
> You are powered by the model named Sonnet 4.5. The exact model ID is claude-sonnet-4-5-20250929.
> Assistant knowledge cutoff is January 2025."

git 状态块只在 repo 内时追加，且**显式标注快照语义** [1.x Prompt:182-191]：

> "gitStatus: This is the git status at the start of the conversation. Note that this status is a snapshot in time, and will not update during the conversation."

另一路注入是用户消息/工具结果里的 `<system-reminder>` 标签（自动附加的提醒），system prompt 专门解释该机制并要求"不相关就忽略"：

> "Tool results and user messages may include \<system-reminder\> tags... They are automatically added by the system, and bear no direct relation to the specific tool results or user messages in which they appear."

## 3. TodoWrite 行为约束

system prompt 层（两版一致）要求频繁使用、即时完成、单一 in_progress：

> "Use these tools VERY frequently to ensure that you are tracking your tasks... If you do not use this tool when planning, you may forget to do important tasks - that is unacceptable."
> "It is critical that you mark todos as completed as soon as you are done with a task. Do not batch up multiple tasks before marking them as completed."

工具 description 层给出完整的 When to Use / When NOT to Use 清单 [2.0:809-828]：用——3 步以上任务、多任务清单、收到新指令即时捕获、开工前标 in_progress；禁——单一简单任务、少于 3 个琐碎步骤、纯对话。状态机约束："Exactly ONE task must be in_progress at any time (not less, not more)"；完成判据："ONLY mark a task as completed when you have FULLY accomplished it... Never mark a task as completed if: Tests are failing / Implementation is partial..."。schema 还要求双份文案：`content`（祈使句，如 'Run tests'）+ `activeForm`（进行时，如 'Running tests'）。兜底原则："When in doubt, use this tool."

## 4. 压缩 / continuation：抓取不到

两份抓取均为**全新会话**，auto-compact / continuation 提示词只在上下文将满时注入，故全文检索 compact/summarize/context window/continuation 零命中。保留策略的提示词表达**在本仓库无法给出原文**——M2 调研需换材料（社区逆向分析或带长会话的抓取）。这是本次调研最大的留白。

## 5. 权限与安全相关

安全边界置顶且重复两次 [2.0:27,178]：

> "IMPORTANT: Assist with defensive security tasks only. Refuse to create, modify, or improve code that may be used maliciously. Do not assist with credential discovery or harvesting..."（credential 一句为 2.0 新增）

Git 安全协议整体写在 Bash description 内 [2.0:248-255]：

> "Git Safety Protocol:
> - NEVER update the git config
> - NEVER run destructive/irreversible git commands (like push --force, hard reset, etc) unless the user explicitly requests them
> - NEVER skip hooks (--no-verify, --no-gpg-sign, etc) unless the user explicitly requests it
> - NEVER run force push to main/master, warn the user if they request it
> - Avoid git commit --amend... Before amending: ALWAYS check authorship (git log -1 --format='%an %ae')
> - NEVER commit changes unless the user explicitly asks you to."

另有：不主动 push、交互式 flag（`-i`）禁用（无交互输入）、commit 信息用 HEREDOC 传递并附 `Co-Authored-By: Claude`、疑似密钥文件不提交。

**"never sudo" 类文本未找到**——权限确认（allowlist、审批弹窗）是 harness 侧实现，不进 system prompt 文本。这印证：行为边界放提示词，**权限拦截放 harness 层**（与 ADR-0007 一致）。hooks 的权限语义是"视作用户反馈，被 block 时自行调整或请用户检查配置"。

## 6. 其他值得学的工程决策

1. **few-shot 硬控 verbosity** [2.0:44-81]：规则 "A concise response is generally less than 4 lines" 之后跟 6 组正反例，包括极端例（高尔夫球问题直接答 "150000"）与"先查再答"例；同时禁止说教式拒绝（"comes across as preachy and annoying"）。
2. **技术客观性**（2.0 新增）[2.0:95-96]："Prioritize technical accuracy and truthfulness over validating the user's beliefs... disagrees when necessary, even if it may not be what the user wants to hear."
3. **主动性边界** [2.0:89-93]：可以主动，但仅限用户要求做事时；用户问"怎么做"先回答，不要直接动手改。
4. **自助文档路由** [2.0:34]：用户问 "can Claude Code do X" 时强制 WebFetch 官方 docs；1.x 硬编码全部子页列表，2.0 收敛为一个 docs map URL——**提示词显著瘦身**。
5. **交流通道分离** [2.0:84,162]："Only use tools to complete tasks... NEVER use bash echo or other command-line tools to communicate thoughts, explanations, or instructions to the user." 输出文本即用户界面。
6. **版本退化观察**：1.x 的任务流程含 5 步（搜索→实现→测试验证→强制 lint/typecheck），2.0 删到 2 行——lint/typecheck 强制消失。提示词在变短，约束向工具描述与 harness 层迁移。

## 7. 对 mo 的启示

1. **工具 description 是行为规范的第一载体**（M1 的 bash / str_replace_editor 描述要按"给初级工程师的 docstring"标准写）：职责边界、与兄弟工具的分界、并行规则、失败恢复策略、数值限制全写进去。
2. **错误消息与 description 一体设计**：Edit 把「会 FAIL 的条件 + 补救方法」写在 description，运行时错误消息再给同语义的具体信息——模型读得懂才能自纠错。
3. **环境注入分两类**：启动时快照（env + gitStatus，标注 snapshot 语义）与会话中 `<system-reminder>`（自动附加、声明可能不相关）。M1 先做前者；system-reminder 机制留给后续。
4. **M1 系统提示词 v1 保持小**：安全边界 + 风格约束 + 环境块即可；任务管理类约束（todo）M1 不做。
5. **压缩提示词是 M2 的调研缺口**，reading-list 已有对应条目，届时补材料。

## 抓不到清单（诚实声明）

- auto-compact / continuation 提示词原文（新会话抓取的局限）
- "never sudo" / 权限确认文案（在 harness 层，非提示词文本）
