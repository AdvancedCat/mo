# M4 开工决策：preset 形态、插件边界、恢复语义

- 日期：2026-08-25
- 问题：M4 spec 四项 In Scope（可替换件清单 / preset 机制 / 两个官方 preset / 插件接口与示例）的实现形态定案。
- 总硬约束：**`src/core/loop.ts` 零 diff**（延续 M3 的最强形式）。「纯配置切出」的可验证口径：切换 preset 不触碰 `src/core/` 的逻辑与 `src/tools/` 的实现文件；唯一例外是 `session/start` 的 preset 字段**加法**（schema 演进，M3 baseUrl 先例）。

## 1. PresetConfig 是纯数据，两级组合

- 形态：`src/preset/types.ts` 定义 `PresetConfig`（JSON 可表达）：`tools`（全量名单）、`subagentTools`、`plugins`（模块路径）、`loop`（maxIterations / maxTokens）、`prompt`（变体名 v1/v2）。工具只引用**模型可见名**，不内联代码——「声明式」的字面义。
- 内置两个 preset（`src/preset/presets.ts`）：`minimal`（bash + str_replace_editor，prompt v1，对标 M1）与 `standard`（M3 全量六工具 + 子 agent 探索子集，prompt v2）。
- 用户自定义：`--config <file.json>`，可 `extends: "minimal" | "standard"` 继承基 preset 后覆盖字段。`--preset <name>` 只选内置；与 `--config` 互斥。
- `--plugin <path>`：装配期加载插件模块，**加载即激活**（工具追加进运行集）；config 的 `plugins` 字段同语义（路径相对 config 文件解析）。`tools` 显式声明时为全量名单（可引用插件注册名），未声明的工具名装配期报错。

## 2. 工具目录 catalog：name → factory

- `src/preset/catalog.ts`：内置工具名到工厂的映射，工厂签名 `(ctx: ToolContext) => Tool`。`ToolContext` 是装配期依赖快照（cwd / sessionId / log / provider / gate / subagentTools / 压缩参数），全部由装配层注入——loop 与工具实现零感知。
- 装配顺序固定：先按 `subagentTools` 实例化子集，再实例化主集（SubagentTool 构造依赖子集）。
- **递归防护**：`subagentTools` 含 `agent` 即装配期报错（配置化后 M3 写死子集的隐式保证必须显式化）。
- provider 参数（apiKey / baseUrl / model）**不进 preset**：它们是「环境」不是「运行形态」，且已有 env/CLI/resume 沿用三重语义；ModelProvider 的可替换性由接口 + 装配点保证。

## 3. 插件 = 单模块文件，装配期 import

- 形状：`export default { name: string, tools: ((ctx) => Tool)[] }`（`MoPlugin` 接口）。放在核心目录外（`examples/plugins/` 演示），不改 `src/` 任何文件即可加载（DoD 2）。
- 加载用装配期 `import()`。与 Not-in-scope「❌ 动态加载」的辨析：**禁的是运行时热插拔 / 自动发现 / 插件市场**（dsh 式插件树的复杂度）；装配期按显式路径静态加载是 DoD 2 的必然要求，不在禁区。
- 插件注册的工具进同一目录，重名由 ToolRegistry 既有校验兜底（装配期抛错，不静默覆盖）。

## 4. 可替换件的「证明分级」

- **Toolset**：运行证明——两 preset + 外部插件真实切出不同工具集。
- **ModelProvider / Renderer / LoopPolicy**：结构证明——接口 + 装配组合点，不在 M4 造第二实现（无痛点驱动，违反三次法则）。Renderer 补抽接口（`src/render/types.ts`，handle + ask），cli.ts 依赖接口而非 CliRenderer 具体类；LoopPolicy = preset 的 loop 字段展开进既有 `LoopDeps.maxIterations / maxTokens`（loop 零改动的关键）。
- **Sandbox**：挂载点 = 权限层既有注入缝（`gate: PermissionGate`，ADR-0007），preset/文档中显式标注 M5 定型，不造新类型。

## 5. preset 入 session/start（M2 恢复清单模式接入）

- `session/start` 新增 `preset: { name, tools, subagentTools, prompt }`（名单快照）。工具集是模型行为的绑定环境，按 M2 round5 确立的模式接入恢复清单：**要么沿用、要么显式拒绝**。
- resume/fork 规则（与 model/baseUrl 同模式）：
  - 显式 `--preset` / `--config` 解析出的 name 与快照不同 → 明确拒绝；
  - 未显式传入：快照是内置名 → 沿用；非内置名（自定义 config 产生）→ 拒绝并要求显式传回 `--config`（trace 存名字与名单，不存路径与工厂）；
  - 解析后的工具名单与快照不一致（如插件集变化）→ 拒绝，提示差异。
- 旧流无 preset 字段 = 未记录，不拒绝也不沿用（跑默认 standard；M3 baseUrl 同款宽容）。

## 6. prompt 变体：v1 / v2 并存

- minimal 用 v1（从 git 历史 `af72d93` 恢复——它正好是 v2 减去四个 M3 工具指引，无 M1 旧措辞问题）；standard 用 v2。`buildSystemPrompt` 按 preset 声明的变体名分派。
- 子 agent 提示词不变（跟随主形态的模型与 cwd）。

## 7. mini-eval 口径（DoD 3）

- minimal preset 单批次跑 **T001–T005**，对比 M1 正式基线（commit `8b1578f`，5/5，in=22749/out=4422/54 调用）。T006 是 M3 新增的探索型任务，M1 时代不存在——同口径对齐就不纳入（验证三律 2：比较的两边必须是同一任务集）。
- `scripts/run-eval.sh` 加 `MO_PRESET` 环境变量透传。standard preset 跑全量 6 任务作回归（对齐 M3 的 6/6）。

- 影响：`src/preset/`（types / catalog / presets / assemble 四个新文件）、`src/cli.ts`（装配改造）、`src/args.ts`、`src/prompt.ts`（v1 恢复）、`src/render/types.ts`（新）、`src/core/types.ts` + `src/core/session.ts`（preset 字段加法）、`src/tools/agent.ts` 预期零改动；`examples/plugins/`、`docs/plugins.md`、`scripts/run-eval.sh`。
- 备选：preset 里直接放工具工厂（代码组合）——不选：spec 明言「声明式」；插件走 npm 包语义——不选：插件市场在 Not-in-scope，路径加载已是 DoD 2 的最小充分机制。
