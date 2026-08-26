# M5 开工决策：两轴正交、verdict 三态、模式矩阵与 Seatbelt 形态

- 日期：2026-08-26
- 问题：M5 spec 四项 In Scope（权限模式 / 命令解析与白名单 / 审计事件 / Seatbelt）的实现形态定案。
- 架构立场（不可逆部分）见 [ADR-0008](../adr/0008-static-parse-boundary-of-command-allowlist.md)；本文记录其余取舍。

## 1. 两轴正交：权限决策层 × 系统级沙箱

对照 Codex CLI 的 approval policy × sandbox policy 正交关系，mo 落成两个独立演进的轴：

- **轴 1 权限决策层**（ADR-0007 既有通道内扩展，不改通道位置）：规则引擎（`policy.ts`，纯函数）对每次工具调用给出三态 verdict `allow / deny / ask`；权限模式决定 verdict 的处置方式（`mode-gate.ts` 组合）。
- **轴 2 系统级沙箱**（Seatbelt，执行层强制）：`allow` 之后由 macOS 在进程边界强制约束——越界写/网络被系统拒绝并作为工具错误回喂模型。与权限模式可自由组合。

正交的意义：决策层挡「意图可判定的危险」，沙箱挡「决策错误或未知的副作用」——纵深防御，互不依赖对方正确。

## 2. verdict 三态与模式处置矩阵

verdict 语义（ADR-0008）：`deny`=静态可判定危险（前置拦截，不问人，全模式生效）；`allow`=静态可判定安全且零 uncertain；`ask`=其余一切（含所有 uncertain，绝不自动放行）。

| 模式 | deny verdict | allow verdict | ask verdict | 备注 |
|---|---|---|---|---|
| `ask`（默认，无 flag） | 拦 | 仍逐次问人 | 问人 | 与 M1–M4 行为一致（仅危险前置拦截是新增），向后兼容 |
| `auto` | 拦 | 自动放行 | 问人（print 无交互时 fail-closed deny） | 对照 Codex auto-edit |
| `edit-only` | 拦 | 放行 | 问人 | bash 由规则层直接 deny（见 §3） |
| `--yes`（保留） | —全放行— | — | — | eval 自动化路径不变；决策仍入日志；与 `--permission` 互斥 |

`deny` 前置拦截放在所有模式之前：危险命令不给「问人后放行」的通道（防误导性确认）；用户确要执行可换 `--yes` 或自己跑。

## 3. edit-only 口径：gate 统一保证，不靠工具缺席

- `bash` → deny，文案面向模型引导改道（「edit-only 模式禁止 shell 执行，请用 str_replace_editor 完成任务」）——错误消息即接口文档。
- `str_replace_editor` / `glob` / `grep` / `walk` / `todo` / `agent` → 放行（编辑型任务需要读文件；子 agent 子会话注入同一 gate，其内部 bash 同样被拦，安全由 gate 统一保证而非工具名单缺席）。
- 插件工具等未知类别 → ask（fail-closed 到人工）。

## 4. auto 模式下 str_replace_editor 自动放行

spec「auto（白名单内自动放行）」的「白名单」包含工具类别维度：编辑类工具在工作区内读写，与只读 bash 白名单同级信任——对照 Codex 的 auto-edit（编辑免批、bash 仍批）。非白名单 bash 命令在 auto 下仍问人（REPL）/deny（print），不放行。

## 5. 白名单与规则集：内置固定，不提供用户自定义

- 只读白名单（allow）：`ls cat head tail wc file stat pwd echo printf grep rg find（无 -delete/-exec）sort（无 -o/--output）uniq cut diff which type date basename dirname jq git（只读子命令且无 --output/-O/pager 类写执行选项）` 等；白名单命令带写重定向（`>` `>>`）或 uncertain 词 → 降为 ask；env 不入白名单（`env` 单独运行打印环境变量，可能含 secret）。终审收紧项（写通道选项、危险赋值前缀、敏感读降 ask、路径形式命令名归一）见 [m5-review-adoption](2026-08-26-m5-review-adoption.md)。
- 危险规则（deny）：M5 DoD 五类——递归删除（工作区内 rm -r* → ask，`~`/`/`/敏感路径/目标 uncertain → deny）、网络外传（curl/wget 带上传参数、nc/socat、管道进解释器）、写敏感路径（`~/.ssh`、`~/.aws`、rc 文件、`/etc`、`~/Library/LaunchAgents` 等）、后台驻留（nohup/setsid/disown/`&`）、混淆（归一化后命中上述规则；eval/sh -c 内嵌串递归解析一层，解析不出 → ask）。
- 用户自定义白名单（`--allow` flag / 配置文件规则）**不做**：M5 无此需求，先证明内置规则集可靠再谈开放（三次法则第一次）。

## 6. CLI 形态与 --yes 关系

- 新 flag：`--permission <ask|auto|edit-only>`（默认 ask）、`--sandbox <seatbelt|none>`（默认 none）。
- `--yes` 与 `--permission` 显式同给 → 装配期报错（语义冲突：全放行 vs 模式化决策）。
- 权限模式**不进 resume 恢复清单**（M2 模式）：权限模式是启动时的环境决策（如同选哪个终端起进程），不作为会话绑定状态；每次决策已逐条入审计流，恢复会话换模式不产生语义歧义。

## 7. 审计事件扩展（data 加法，不 bump schema）

`permission/decision` 新增可选字段：`source`（`"rule" | "mode" | "user" | "yes"`，决策来源）与 `matched`（命中规则 id，如 `danger:pipe-to-interpreter`、`allowlist:readonly`）。M3 baseUrl / M4 preset 先例：可选字段加法不 bump `EVENT_SCHEMA_VERSION`。渲染层 decision 展示行同步显示来源与命中规则。

## 8. Seatbelt 形态：profile 套长驻 bash 外层

- `src/permissions/seatbelt.ts` 生成 workspace-write 式 profile：工作区与 `/tmp` 可写、`~/.ssh` `~/.aws` 等敏感路径禁读、其余全盘只读、`network*` 全禁。
- 执行点：`PersistentBashTool` spawn 时套 `sandbox-exec -f <profile> bash --noprofile --norc`（沙箱套在长驻 shell 进程外，会话内所有命令自动受限；marker 协议走 stdout 不受影响）。注入链：`--sandbox` flag → `ToolContext.sandbox` 包装器 → bash 工厂消费；其余工具零改动。
- 已知边界（写进对照笔记）：`sandbox-exec` 已被 Apple 标记 deprecated 但仍可用（Codex 同样在用）；Seatbelt 不约束 syscall 层之外的逻辑漏洞；进程内加载的代码在 allow 范围内仍可为所欲为——沙箱划界不划善。

## 9. eval 口径（回归门禁）

- `--yes` 路径行为完全不变：standard 6/6、minimal 5/5 照跑（对齐 M3/M4 记录）。
- edit-only 档另跑：挑一个编辑型任务用 `--permission edit-only` 真机验证 DoD 2。
- 危险命令样例（DoD 1）钉死为测试文件 `tests/danger-commands.test.ts`，不依赖 eval。

- 影响：`src/permissions/`（gate 扩展 + shell-parser/policy/rules/mode-gate/seatbelt 五个新文件）、`src/core/loop.ts`（PermissionCallInfo 加 input + decision 事件加字段，~6 行）、`src/core/types.ts`、`src/cli.ts`、`src/args.ts`、`src/render/cli.ts`、`src/preset/types.ts`（ToolContext.sandbox）、`src/tools/bash.ts`（沙箱包装）、tests 若干、docs（ADR-0008、本文件、notes 对照笔记、plugins.md、spec/roadmap/README）。
- 备选：白名单做用户可配置（`--allow`）——不选，见 §5；权限模式进 preset——不选，权限是环境安全决策不是运行形态（M4「provider 不进 preset」同理）；Seatbelt 套每条命令而非长驻 shell——不选，Codex 是每命令包装，但 mo 的长驻架构下外层套一次等价且实现最简。
