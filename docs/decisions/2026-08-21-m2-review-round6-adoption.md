# M2 特性分支第六轮评审（合入前）的采纳结论：四项小修 + 两项记录

- 日期：2026-08-21
- 问题：五轮评审收尾后的合入前通读评审，给出 4 项边缘缺口（无逻辑错误、无阻塞项）与 2 项观察。
- 结论：**F1/F2/F3/F6 全部采纳并修复**；F4/F5 如实记录处置，不改代码。

## 采纳明细

| # | 级别 | 问题 | 复现验证 | 修复 |
|---|---|---|---|---|
| F1 | Medium | `MO_COMPACT_AT`/`MO_COMPACT_KEEP_CHARS` 数值无校验：`50k` 之类 typo 解析为 NaN，阈值比较恒 false、压缩被**静默禁用**且无任何告警（与第五轮 F4「参数缺值校验」同族——配置入口缺校验） | ✅ 代码路径推演 + 真机：`MO_COMPACT_AT=50k` 修复前静默通过、修复后 exit 2 | `envPositiveInt`（cli.ts 导出）：空串视为未配置返 fallback；非正整数抛 `InvalidEnvValueError`，main 捕获后 exit(2)。数值配置解析提前到装配前段，非法值尽早暴露 |
| F2 | Minor | `--resume x --trace y` 组合未校验，cli 的 resume 分支直接覆盖 traceFile——用户显式参数无声丢弃；且与 fork 行为不对称（fork 的 `--trace` 是合法的显式分叉目标） | ✅ 复现测试红→绿 | args.ts 加互斥拒绝；新增守护测试钉住 `--fork --trace` 合法 |
| F3 | Minor | `mkdirSync(join(cwd, "traces"))` 无条件执行且在 chdir 之前：resume/fork 模式在**启动目录**留空 traces/ 纯副作用 | ✅ 真机：干净目录 `--fork` + `/exit`，修复前启动目录残留 traces/、修复后为空；fork 默认路径仍写成功 | 直接删除——所有路径各有目录保障（EventLog 构造器与 forkToFile 均按 `dirname(filePath)` 兜底 mkdir），cli 层那次是冗余的。新增 EventLog 嵌套父目录测试钉住兜底 |
| F6 | Trivial | replay.ts `commonSuffixLength` 定义后未使用（死代码） | ✅ grep 确认 | 删除 |

## 记录不修的两项

- **F4（压缩默认阈值两处定义）**：cli.ts 的 `envPositiveInt(name, 50_000)` 字面量与 context-manager.ts 的 `DEFAULT_*` 常量并存——前者是 env 层缺省，后者供测试直构，改默认值需同步两处。不合并的理由：本轮控制改动面，且两值一旦分叉会被低阈值压力测试与真机行为暴露；M3 若调整压缩策略时顺带收敛。
- **F5（恢复绑定环境清单缺 baseUrl）**：cwd/systemPrompt/model 已做到「要么沿用、要么显式拒绝」（前几轮 F2/F3），但 baseUrl 静默用当前环境值，且 `session/start` 未记录 baseUrl——环境漂移换端点时事件流无法审计。留 M3：`session/start` 补 baseUrl 字段属加法演进（不 bump v），补齐后 resume 可校验。

## 本轮观察

前五轮 21 个 finding 集中在**核心语义**（派生、恢复、压缩、回放），本轮 4 个全部在**边界的输入与副作用**（env 值、参数组合、文件系统副作用、死代码）——收敛趋势符合「边际收益递减、可合入」的判断。教训归一到验证三律：第 1 律的「复现先行」对这类配置/参数缺口同样适用——先写红测试再修，四项全部按此执行。

- 影响：`src/cli.ts`（envPositiveInt+接线、删无条件 mkdir）、`src/args.ts`（互斥校验）、`src/core/replay.ts`（删死代码）；测试 +6（总 131）；34 条真机 trace replay 全过、fork 新产物 replay 通过、三项真机冒烟（env 报错/参数报错/干净目录）通过。
