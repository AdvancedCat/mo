# ADR-0010：已知凭证输入面限制、事件前置脱敏与旧日志恢复预检

- 状态：Accepted（PR #23 合并生效，2027-01-01）
- 日期：2026-12-30

## 背景

在带有本地凭证（如 `.env`、进程环境变量）的项目中使用 mo 时，现有实现存在四条叠加的凭证暴露路径（见 Issue #5 与 `docs/plan/milestones/m8-session-reliability.md`）：

1. **隐式搜索无文件级过滤**：`src/tools/walk.ts` 仅忽略 `node_modules` / `.git` / `traces` 三个目录名；`grep` 直接读取工作区内 2MB 以内的非二进制文件（含 `.env`）。
2. **子进程全量继承环境**：`src/cli.ts` 启动时将安装根 `.env` 注入 `process.env`，`src/tools/bash.ts` 以 `{ ...process.env, TERM: "dumb" }` 透传整个进程环境（`src/prompt.ts`、`src/permissions/seatbelt.ts` 的子进程同样未净化）。
3. **权限层工作区豁免**：`src/permissions/rules.ts` 中 `isSensitivePath` 与 `containsSensitivePath` 对工作区内路径直接放行，导致 `auto` / `edit-only` 模式下 `grep`、`str_replace_editor view` 与 `bash` 读取项目 `.env` 全部自动 `allow`；`--yes` 走 `AutoGate` 绕开规则引擎。
4. **单源写入无前置脱敏**：`EventLog` 一旦写入或广播，原始文本同时流入主/子 JSONL、行式与 TUI 渲染（含瞬态 `assistant/chunk` 流式广播）、下一轮模型请求及 `ContextManager` 摘要输入；此外 `subagent/end` 通过对象展开把未截断的完整正文写入主日志，且工具/循环内存在多层截断（16k/32k/200/300/400/500），先截断后脱敏会留下半截凭证；`resume` / `fork` 在无任何预检的情况下即可直接拷贝并重新发送含凭证的历史日志。

引入前置脱敏会改变 **ADR-0003（事件日志原样记录工具输出）** 的语义边界，引入受保护项目文件分类与旧日志预检涉及 **ADR-0007（权限门禁）** 与恢复协议，按项目纪律在实现前以本 ADR 冻结契约。

## 决策

### 1. 「已知凭证」登记表与威胁模型边界（不做通用密钥检测）

在会话装配期由统一模块 `src/security/credentials.ts` 构建只读的 `CredentialRedactor`（登记表常驻内存、绝不入流），明确收录四类来源：

1. **运行时启动凭证**：显式传入的 `--api-key`、最终生效的 `apiKey`，以及三大受支持环境变量 `MO_API_KEY` / `ANTHROPIC_AUTH_TOKEN` / `ANTHROPIC_API_KEY` 的非空值（最小长度 4）。
2. **进程敏感环境变量**：`process.env` 中变量名命中凭据名模式（`*API_KEY*` / `*TOKEN*` / `*SECRET*` / `*PASSWORD*` / `*CREDENTIAL*` 等，排除 `MAX_TOKENS` / `TOKEN_LIMIT` / `PUBLIC_KEY` 等非敏感配置名）且值长度 ≥ 8 的非空值。
3. **受保护项目 `.env*` 文件**：复用 `parseDotEnv` 以**只读**方式解析工作区根目录（及 mo 安装根）下的受保护 `.env*` 文件，仅收集键名命中上述凭据名模式且值长度 ≥ 8 的非空值（**严禁调用 `loadDotEnv` 回写 `process.env`**，防止被操作项目篡改 mo 自身配置；短值如 `PORT=3000`、`DEBUG=true` 不入表，杜绝源码误伤）。
4. **带内嵌凭据的 `baseUrl`**：URL 中包含 `userinfo` 密码段且长度 ≥ 4 时登记该密码段。

**威胁模型**：本机制定位于**防意外暴露（accidental exposure），不防主动对抗（adversarial exfiltration）**。替换采用字面量、按长度降序精确匹配为固定占位符 `[REDACTED]`（不使用正则构造，防元字符注入）；Base64 / Hex / URL 编码、字符反转、逐字节分片输出等变形与 `--yes` 权限绕过显式列为本期不保证范围。

### 2. 输入面限制（分层隔离，不破坏既有权限语义）

- **受保护项目文件单实现**：`isProtectedProjectFile(pathOrName)` 大小写不敏感匹配 basename：`.env` 及 `.env.*`（显式放行 `.env.example` / `.env.sample` / `.env.template` / `.env.dist` 模板文件，与仓库卫生规则同口径）、`.npmrc` / `.netrc` / `.pypirc` / `.curlrc` / `.wgetrc` / `.gemrc`、私钥文件名（`id_rsa` / `id_ed25519` / `id_ecdsa` / `id_dsa`）及 `.pem` / `.key` / `.p12` / `.pfx` 后缀。
- **隐式遍历跳过**：`src/tools/walk.ts` 默认跳过命中 `isProtectedProjectFile` 的文件，`glob` 与 `grep` 目录遍历天然共享同一实现；普通源码文件（即使含同名变量）不受影响。
- **显式读降 `ask`（不污染 `isSensitivePath` / `containsSensitivePath`）**：
  - `src/permissions/policy.ts` 对 `str_replace_editor view`、`grep` / `glob` 显式目标以及 `bash` 只读白名单命令参数命中 `isProtectedProjectFile` 时返回 `ask("ask:protected-file-read")`。
  - **刻意不改动 `isSensitivePath` 与 `containsSensitivePath` 的工作区豁免规则**：`isSensitivePath` 同时驱动写/删/重定向的硬 `deny`（纳入工作区 `.env` 会导致授权修改也被硬拒），`containsSensitivePath` 扩入工作区会导致 `auto` 模式下每次默认搜索都弹窗询问。
- **子进程环境净化**：`sanitizeChildEnv(env, redactor)` 采用「凭据变量名黑名单 + 按已登记已知凭证值精准剔除」双过滤，保留 `PATH` / `HOME` / `NVM_*` / 代理 / `SSH_AUTH_SOCK` 等正常开发工具链变量。统一应用于持久 `bash`（主/子 Agent）、`prompt.ts` 的 `gitStatusSnapshot` 与 `seatbelt.ts` 探活子进程。

### 3. 统一输出前置脱敏（ADR-0003 的显式例外，遵循 ADR-0005 小核心）

所有脱敏逻辑收敛在 `src/security/credentials.ts`，核心循环仅注入可选 `redactor` 引用（保持 `src/core/loop.ts` 远低于 300 行警示线），设三道同一语义的防线：

1. **所有截断与切片之前脱敏**：在工具 16k 截断（`truncateMiddle`）、loop 32k 截断、`inputPreview` 200 字符、`BlockAssembler` 坏参数 200 字符、`AnthropicCompatProvider` 错误体 300/500 字符、`resume` 未知结果 400 字符、`ContextManager` 摘要序列化 300/400 字符**之前**先执行脱敏，彻底消除跨切点残留半截凭证。
2. **事件落盘与实时广播入口统一脱敏（副本隔离）**：
   - `EventLog.append` 与 `EventLog.broadcast` 在构造信封前对 `data` 做深度克隆脱敏（`redactValue`），**绝不原地修改调用方传入对象**——确保规则引擎 `gate.request` 与工具执行 `tool.invoke` 拿到真实原文，落盘/广播/预览与下一轮上下文拿到安全副本。
   - 对流式 `assistant/chunk` 的 `text-delta` 接入滑动尾部缓冲脱敏器（仅滞留最多 `maxSecretLen - 1` 字符，在 `block-end` / `finish` / 异常 / 取消 `finally` 时安全刷出），封住跨 chunk 实时上屏漏洞。
3. **全链路无死角覆盖**：
   - 主/子 Agent 经 `ToolContext.redactor` 共享同一实例；修正 `src/tools/agent.ts` 的 `subagent/end` 为显式字段投影（不再夹带未截断 `text`）。
   - `systemPrompt` 在创建后、写入 `session/start` 与首次模型请求**之前**统一脱敏，保证首次运行与 `resume` 语义一致。
   - CLI 启动与诊断旁路统一脱敏：`--api-key=<val>` 未知参数报错不回显原值、敏感 env 非法值报错不回显原值、顶层 stderr 与 `EventLog` 订阅者异常走脱敏；`TuiFrontend` 在 `editor.addToHistory` 入历史前脱敏用户输入。

### 4. 旧日志只读预检与恢复语义（不批量改写历史，保 `replay` 确定性）

- **保护标记**：`SessionStartData` 新增可选字段 `credentialProtection?: { version: number }`（加法演进，不 bump `EVENT_SCHEMA_VERSION = 1`），不存任何凭证值。
- **只读前置预检**：`inspectTraceForCredentials(filePath, redactor, { upToSeq })` 复用 `readEventFileTolerant` 做纯只读扫描（`fork` 仅扫描 `seq <= atSeq` 的实际拷贝前缀），只返回命中的事件类型与数量（绝不返回原值）以及是否缺少 `credentialProtection` 标记。
- **执行时机**：在 `cli.ts` 的 `EventLog({ load: true })` 物理截尾、`forkToFile` 写新文件、`resumeSession` 追加事件与前端构造（含 TUI 历史重建）**之前**执行。
- **处置规则**：
  - **命中已知凭证**：非交互模式（`-p` 或非 TTY）fail-closed 直接拒绝退出（exit 2），不写文件、不调模型；交互 TTY 下输出命中的事件类型与数量告警并要求用户显式确认（默认拒绝），拒绝则直接退出。
  - **未命中已知值但缺少保护标记（旧版 trace）**：视为保护状态未知（无法排除已轮换的历史密钥），输出明确提醒（交互与非交互均打印告警，告知用户可用新会话替代），不批量改写历史文件。
- **离线 `replay` 保持纯确定性**：`--replay` 不接入 `redactor`、不调用模型，始终按原始事件流做确定性派生验证。
- **恢复端点信任边界（已知边界）**：沿用既有 `session/start.baseUrl` 绑定策略（同时对带内嵌凭据的 URL 脱敏落盘；若 `session/start` 中 `baseUrl` / `model` 等绑定字段含 `[REDACTED]`，因有损脱敏无法唯一验证原身份，恢复/分叉一律显式拒绝并提示新开会话）；跨不可信来源 trace 恢复时沿用旧端点并携带当前 `apiKey` 的信任分级，留待 C1 用户级配置体系统一收口。

## 备选方案

- **仅在导出或报告阶段做字符串替换**：否决——无法保护写入 JSONL、实时终端渲染、下一轮模型请求与摘要模型输入这些前置消费路径。
- **仅在 `deriveMessages` 读侧做脱敏**：否决——磁盘 JSONL 与 TUI 历史仍留存明文，且同一事件流在不同环境变量下派生出不同消息序列，破坏 ADR-0003 单一事实来源与 `replay` 确定性。
- **直接将工作区 `.env` 加入 `isSensitivePath` / `containsSensitivePath`**：否决——会把用户授权编辑项目 `.env` 变成无条件 `deny`，并让 `auto` 模式下每次默认目录搜索都降为 `ask`。
- **Bash 子进程采用激进最小环境白名单**：否决——容易误伤 `nvm` / 代理变量 / `SSH_AUTH_SOCK` / 语言工具链及评估机器环境；黑名单 + 按已知凭证值双过滤在保护确定性与工具链兼容性之间更均衡。
- **引入通用高熵/正则密钥扫描引擎**：否决——超出 M8 Not-in-scope，且在代码仓库中误报率高，容易静默破坏正常源码与哈希值。

## 后果

- ✅ 输入限制、前置脱敏与旧日志预检收敛到单一实现，主/子 Agent、行式/TUI、正常/截断/报错/压缩/恢复全链路闭环。
- ✅ 保持 ADR-0003（日志与发送给模型的内容严格同源）、ADR-0005（`loop.ts` 保持简洁）、ADR-0007（权限层独立）与 ADR-0008（静态解析边界）结构完整。
- ⚠️ **ADR-0003 显式例外**：事件日志不再原样保留含已知凭证的原始输出，脱敏发生在入流之前（安全优先级高于原始审计保真）。
- ⚠️ **整文件覆写受保护文件边界**：模型看到脱敏后的 `[REDACTED]` 时，`str_replace` 会因无法匹配而安全拒绝，但整文件覆写（如 `create` / shell 重定向）在用户批准或 `--yes` 下仍可能把占位符写回未追踪文件——依赖显式确认与用户把关。
- ⚠️ **流式尾部缓冲微小延迟**：启用凭证登记表时，流式文本最后 `maxSecretLen - 1` 字符会在后续文本到来或块结束时输出，视觉影响极小且换取跨 chunk 零泄露。
- ⚠️ **残余边界**：`--yes` 绕过权限门禁、对抗性编码变形、以及符号链接别名（沿用 2026-12-17 工具路径契约既定边界）不在本 ADR 保证范围内。
