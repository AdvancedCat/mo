# M7 — TUI 界面

- 状态：✅ 已完成（2026-09-10 合并 main，tag m7-tui）
- 预估周期：2–3 周
- 前置依赖：M2（trace / resume）、M4（Renderer 接口与可替换件装配）
- 架构决策：[ADR-0009](../../adr/0009-tui-frontend-and-event-derived-view-model.md)（Accepted，2026-09-06）

## 目标

把行式渲染升级为可选的 pi-tui 前端（依赖包现行名：`@earendil-works/pi-tui`），同时完成一次架构检验：**验证 ADR-0002 的渲染接缝在真实第二前端下成立，并兑现事件溯源的历史重建红利**。UI 只是外挂件——内核（loop / 上下文 / 工具 / 权限）零改动。

界面采用 Pi 验证过的**行内式 TUI**：历史留在终端原生 scrollback，输入区 / footer 钉底；不做常驻全屏接管。工具全文查看是唯一例外：Ctrl-O 临时进入 alternate screen，Esc/Ctrl-O 退出后恢复原主屏，避免把临时查看内容写入 scrollback。

## In Scope

- [x] 渲染接缝演进：`Renderer` 补可选生命周期（start / stop）；新增 `Frontend` 抽象（stdin 所有权 + 输入循环 + 终端生命周期）；`cli.ts` 退化为纯装配
- [x] ViewModel 构建器：`EventEnvelope[] → ViewModel` 纯函数（消息块、工具调用状态、token 用量、权限状态、压缩水位）；行式渲染换数据源、外观不变
- [x] pi-tui 行内式最小版：原生 scrollback 历史流 + 底部输入框 + 状态栏（模型 / token / 压缩水位 / trace 路径）+ 权限确认区；输入区 / footer sticky-bottom
- [x] resume / fork 历史重建：TUI 启动时从 trace 重放事件，打开即完整会话
- [x] 工具结果可展开查看（突破行式 12 行截断；Ctrl-O 临时 alternate-screen 查看器读取结果全文，Esc/Ctrl-O 退出并恢复行内主屏，不污染 scrollback）
- [x] `--ui tui|line` 参数；非 TTY 在装配层自动回退行式；`-p` 模式永远走行式（eval 保护）
- [x] REPL 平价迁移：/exit、Ctrl-C 三态（空闲退出 / 执行中中止 / 权限确认中拒绝且 fail-closed）、Ctrl-D、权限 y/n、resume / fork / replay 全参数

## Not in Scope

- ❌ 主题 / 皮肤系统、鼠标支持、多分屏布局
- ❌ 子 agent trace 的展开视图（维持 started / end 两行摘要）
- ❌ 回合进行中的排队输入。Pi 已验证 steering（Enter 注入工具间隙）与 follow-up（Alt+Enter 排队）的价值，但这需要内核循环支持可中断 / 可排队语义；与 M7「core diff 为空」硬验收冲突，留待后续里程碑按真实痛点设计
- ❌ Web UI / json-event 流 / RPC 入口（Pi 式多入口只取 line + TUI 两个）
- ❌ TUI 内会话管理器（trace 列表 / 切换 / 删除）与 Pi 式树状 session 导航（mo 当前是平面日志）
- ❌ 切默认 UI——M7 交付时 `--ui` 缺省仍为 line，是否切默认由 retro 依据真实使用体验决策

## DoD

1. `git diff main -- src/core/loop.ts` 输出为空（ADR-0005 硬验收；目标口径：`src/core/` 全目录 diff 为空）
2. `-p` 模式与 eval runner 路径零变化；mini-eval 基线不退（23/24）
3. REPL 平价清单全绿：/exit、Ctrl-C 三态、Ctrl-D、权限确认、resume / fork / replay 与行式行为一致
4. resume 后 TUI 呈现完整历史会话（用既有 trace 回放验证，含压缩边界与子 agent 摘要）
5. 全量测试 + typecheck 绿；ViewModel 构建器具备「trace 回放 → 快照」同构回归测试
6. 非 TTY（CI / 管道）下 `--ui tui` 在装配层自动回退行式且有一次性提示；若绕过装配层直接启动 pi-tui，终端层必须 fail-fast 抛错而非挂死（Pi #2078 教训）
7. 真机终端验收：中文 IME 输入时候选框跟随输入光标（CJK / 零宽光标标记路径可用）；CJK 宽字符截断 / 换行不乱码；长输出时输入框与状态栏保持钉底、无闪烁、不跳动
8. 工具全文查看器进入 / 退出 alternate screen 时不得把查看器内容写入主屏 scrollback；macOS Terminal 与 iTerm2 均需验证关闭后可见主屏干净
9. 差分渲染与 CSI 2026 同步输出在 macOS Terminal / iTerm2 真机抽查通过；不支持同步输出的终端至少保证功能可用与无明显残影

## 学习目标

- [x] ADR-0002 接缝在第二前端压力下缺了什么（生命周期 / 输入所有权）——接口抽象的实战课
- [x] pi-tui / Pi Coding Agent 的 TUI 架构对照（行内式布局、差分渲染、IME 光标、工具渲染、多入口装配的工程做法）
- [x] 派生视图的复用模式：derive（上下文）/ replay（校验）/ view-model（界面）三同构，同一语义只有一个实现

## 阶段划分

| 阶段 | 内容 | 验收 |
|---|---|---|
| P0 | spec 定稿 + ADR-0009 评审 + 开分支 `feat/m7-tui` | ✅ 已完成（2026-09-06） |
| P1 | 纯重构：Frontend 抽取 + ViewModel 构建器 + 行式换数据源（外观不变） | ✅ 已完成（2026-09-06，见 [M7 P1 评估记录](../../eval/runs/2026-09-06-m7-p1.md)） |
| P2 | pi-tui 行内式最小版（历史流 / 输入框 / 权限确认 / 状态栏）+ `--ui` 开关 | ✅ 已完成（2026-09-06，见 [M7 P2 验证记录](../../eval/runs/2026-09-06-m7-p2.md)；用户确认 IME / CJK 真机表现） |
| P3 | 历史重建（resume / fork 全量回放）+ 工具结果展开 | ✅ 已完成（2026-09-06，见 [M7 P3 验证记录](../../eval/runs/2026-09-06-m7-p3.md)） |
| P4 | 非 TTY 回退、收尾检查（core diff 为空）、retro + 决策落盘 + tag `m7-tui` | ✅ 已完成（2026-09-06 验证，见 [M7 P4 验证记录](../../eval/runs/2026-09-06-m7-p4.md)；2026-09-10 合并 main 并打 tag） |

## Retro

- ADR-0002 的「可替换渲染器」在真实第二前端下确实不够：输入所有权、raw terminal 生命周期、非 TTY 防线必须上升到 Frontend 层；cli.ts 退化为装配后，接缝才真正闭合。
- Pi 的行内式 main-screen 布局比常驻全屏更适合对话式 agent：原生 scrollback / 复制习惯得以保留，输入区与状态栏由差分渲染钉底。工具全文是瞬态 alternate-screen 例外，不能让 overlay 内容滚入历史。
- 终端协议是状态机而非普通输入流：主屏 / 备用屏切换必须共享底层 Terminal，避免重复 Kitty 握手；退出前要考虑晚到响应。双终端冒烟脚本也必须按非规范模式转发无换行响应，否则会把 harness 缺陷误判为 TUI 缺陷。
- ViewModel 与 derive / replay 的同构继续兑现「同一语义只有一个实现」：TUI resume 完整历史来自同一事件流投影，而不是另写一套恢复解析。
