# M5 笔记：沙箱与权限——mo 对照 Codex CLI 的分级实践

- 日期：2026-08-26
- 对应：`docs/adr/0008`、`docs/decisions/2026-08-26-m5-kickoff-decisions.md`、`src/permissions/`

## 1. 正交的两根轴：Codex 的核心设计

Codex CLI 把「安全」拆成两个独立维度的组合（approval policy × sandbox policy）：

| | read-only | workspace-write | danger-full-access |
|---|---|---|---|
| **untrusted**（每条命令问） | ✅ | ✅ | — |
| **on-request**（模型/用户主动要审批） | ✅ | ✅（默认档） | ✅ |
| **on-failure**（沙箱失败再升级审批） | — | ✅ | ✅ |
| **never**（全自动） | ✅ | ✅ | ✅ |

关键理解：**sandbox 决定「能做什么」（内核强制的物理边界），approval 决定「何时问人」（流程边界）**。两者独立演进、自由组合——workspace-write + never 是「全自动但物理上写不出工作区」；untrusted + danger-full 是「每步都问但人可以放行一切」。

mo M5 的落位（kickoff §1）：

- 轴 1 = PermissionGate 通道内的规则引擎（verdict 三态）× 权限模式（ask / auto / edit-only / --yes）
- 轴 2 = Seatbelt 执行层（--sandbox seatbelt）

差异与理由：

- mo 没有 on-failure 档（「沙箱失败后升级为问人」）：mo 的长驻 shell 里「失败」以工具错误回喂模型，模型自会改道或求助，无需独立审批档；真实痛点出现再议（三次法则）。
- mo 的 --yes ≈ Codex 的 never + danger-full-access，作为 eval 自动化档位保留。
- mo 的 edit-only 在 Codex 无直接对应（更接近 Claude Code 的 plan mode 思路——用「工具类别缺席/禁用」约束行为面）；它刻意做在**规则层**（bash → deny + 改道文案）而非装配层（不装 bash），错误消息即接口文档，模型知道边界在哪并能改道。

## 2. Seatbelt 实战：真机踩到的三个坑

Codex 的 workspace-write 正是 Seatbelt profile 实现（macOS），mo 复刻时踩到：

1. **subpath 不解析符号链接**：`/tmp` 是 `/private/tmp` 的链接，profile 里写 `/tmp/xxx` 的 allow/deny 全部失配（表现为「明明 allow 了还是 Operation not permitted」「明明 deny 了还是读得到」）。修法：profile 生成时全部 realpath（`src/permissions/seatbelt.ts` 的 `realPath`）。Codex 源码同样在生成前做 canonicalize——不是我们独有的坑。
2. **`(deny file-write*)` 连 `/dev/null` 都禁**：shell 重定向标配，全局写禁会让最普通的命令报错。必须显式 `(allow file-write-data (literal "/dev/null"))`（stderr/stdout 同理）。教训：默认 deny 的白名单模式里，「无害且必备」的设备文件是白名单的第一批成员。
3. **sandbox-exec 已 deprecated 但仍可用**：Apple 2016 年起标记 deprecated，Codex 也明知故犯（无官方替代：Endpoint Security 框架需要 entitlement + 特权 helper）。学习项目的取舍一致：用它，记录边界，不追新。

另一个架构差异：Codex 对**每条命令**独立套 `sandbox-exec`（它是逐命令执行模型）；mo 的 bash 是**长驻 shell**，把 sandbox-exec 套在 shell 进程外层一次，会话内所有命令（含子进程）自动受限——语义等价（Seatbelt 限制随进程树继承），实现更简（marker 协议走 stdout 不受影响）。

## 3. 命令解析的现实难度：三家路线对照

M5 学习目标问「shell 语法混淆下白名单的可靠性边界」。三家做法：

- **Codex**：启发式解析 + 模型辅助判断混合。静态规则先行，看不清的交给「升级审批」而不是硬猜。它的立场：解析是**降噪手段**（减少不必要的问人），不是安全边界本身——安全边界在沙箱。
- **Claude Code**：真 shell parser（树遍历）提取命令名与结构，permission rule 匹配（`Bash(npm run test:*)` 前缀式），匹配不上 → 问人。承认 parser 不完整，fallback 是 confirm。
- **mo（ADR-0008）**：自写简化 parser + uncertain fail-closed。**deny 要求静态可判定、allow 要求零 uncertain、其余一律 ask**——uncertain 是一等公民输出，不是异常路径。

共识：**没有谁做「完整 bash 语义」**（不可能——展开依赖运行时状态）；差异只在「解析不了时往哪倒」：Codex 倒向审批，Claude Code 倒向 confirm，mo 倒向 ask（同一个方向）。

mo 实测的混淆样例（DoD 1-5）：引号拼接（`"r"m`）、ANSI-C 十六进制（`$'\x72\x6d'`）、base64 管道进解释器、`bash -c` 内嵌串——归一化 + 递归解析后全部可静态判定为 deny；而 `$RM`、`$(curl …)` 这类**不可求值**的命令位一律 ask（人看得到原文）。边界清晰：**静态可求值 → 规则判定；不可求值 → 人工**。

容易低估的一点：解析器不仅要看「显式命令」，还要看**隐性执行点**——命令替换（`echo "$(rm -rf /)"`）、进程替换（`diff <(x)`）、find -exec、xargs、eval/sh -c 内嵌、管道进解释器。漏掉任何一个就是一个绕过通道。mo 的做法是把替换段递归解析合并进命令清单（shell-parser 的 substitutions 机制），执行点全覆盖后其余长尾交给 uncertain。

## 4. 权限层位置的印证

M0 时 ADR-0007 评审记录过三家（deepseek-harness / pi / Claude Code）都把权限做成独立层。M5 的体会更进一步：**权限层的价值不在「拦截」本身，而在拦截消息的语义**——每条 deny reason 都是写给模型的接口文档（「请改用 str_replace_editor」「请去掉 & 前台执行」「请显式列出工作区内路径」）。edit-only 真机跑 T001 时模型收到 deny 后立刻改用 grep+editor 完成任务并主动说明「本环境为 edit-only 模式」——错误消息真的在指挥行为，这比拦截次数更能说明权限层做对了。

审计同理：permission/decision 的 source（rule/mode/user/yes）+ matched（规则 id）让 trace 能回答「为什么放行/拦截」——事后可归因，规则可回归（danger-commands.test.ts 钉死 37 条样例）。

## 5. 留给未来（真实痛点驱动，不预做）

- read-only 沙箱档（--sandbox 只有 seatbelt 一档 workspace-write）
- 用户自定义白名单（--allow / 配置文件规则）——先证明内置规则集可靠
- Linux Landlock/seccomp（无环境，spec 明确 Not-in-scope）
- Codex 式 on-failure 审批档
