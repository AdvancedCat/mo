# mo 插件与 preset（M4）

mo 的运行形态 = 同一内核 + 一份 preset 声明。本文是插件接口与配置组合的参考。

## 快速开始

```bash
# 内置形态
mo --preset minimal    # bash + str_replace_editor（对标 M1 的最小形态）
mo --preset standard   # 默认；M3 全量六工具

# 第三方插件：加载即激活（工具追加进运行集）
mo --plugin examples/plugins/http_get.ts

# 自定义组合：JSON 声明，可继承内置形态
mo --config my.json
```

## preset 配置（--config）

JSON 文件，除 `name` 外全部可选，未给出的字段继承 `extends` 的基形态：

```json
{
  "name": "docs-heavy",
  "extends": "standard",
  "tools": ["bash", "str_replace_editor", "glob", "grep", "http_get"],
  "subagentTools": ["glob", "grep", "str_replace_editor", "bash"],
  "plugins": ["./plugins/http_get.ts"],
  "loop": { "maxIterations": 40, "maxTokens": 8192 },
  "prompt": "v2"
}
```

| 字段 | 语义 |
|---|---|
| `name` | 形态名。session/start 会落快照，resume/fork 时校验沿用 |
| `extends` | 基形态：`minimal` 或 `standard`（缺省 standard） |
| `tools` | 主工具集**全量**名单（模型可见名）；引用未知名装配期报错 |
| `subagentTools` | 子 agent 工具集名单；**不得含 `agent`**（递归防护，装配期报错） |
| `plugins` | 插件模块路径，**相对本配置文件**解析 |
| `loop` | LoopPolicy：`maxIterations` / `maxTokens`（正整数）。**整体替换**基形态的 loop 对象（不是逐字段合并，只改一项也要两项都写）。`maxIterations` 传导给子 agent 回合（与压缩参数同边界）；`maxTokens` 子回合用默认 8192，传导留待真实痛点 |
| `prompt` | 系统提示词变体：`v1`（minimal 风格）或 `v2`（standard 风格）。提示词必须与工具集一致——指引不存在的工具会诱导无效调用 |

**加载即激活**：插件提供的工具**总是**追加进主集名单——`tools` 显式声明覆盖的是基名单（extends 继承的那份），**不能**用来排除已加载插件的工具（要控制激活面就不要加载该插件）。`subagentTools` 不动——插件默认只进主上下文；如需子 agent 也可用，把插件的工具名写进 `subagentTools`（仍受「不得含 agent」约束）。

内置工具名单（preset 的合法词表）：`bash`、`str_replace_editor`、`glob`、`grep`、`todo_write`、`agent`。

## 插件接口

一个插件 = 一个模块文件，契约只有 `export default { name, tools }`：

```ts
// examples/plugins/http_get.ts（完整示例）
import { truncateMiddle } from "../../src/tools/truncate.ts"; // 复用核心件可选，非必须

export default {
  name: "http_get",            // 插件名（报错与文档用；与工具名无关）
  tools: [
    (ctx) => ({                 // 工具工厂：装配期调用一次
      name: "http_get",        // 工具名（模型可见；与内置或其他插件重名 → 装配期报错）
      description: "...",       // 行为规范：职责、边界、失败恢复、数值限制（模型可见）
      parameters: { /* JSON Schema */ },
      async invoke(input, toolCtx) {  // toolCtx.signal 随回合中止传导
        return { content: "...", isError: false };
      },
    }),
  ],
};
```

- **零依赖**：插件不需要 import mo 的任何类型——装配层做运行时结构校验（形状不对当场报错，不留到 loop 内炸）。仓库内插件可以用 `satisfies MoPlugin` 拿类型检查。
- **工厂会被调用两次**（resolve 时的校验探针 + 装配时的真实实例化）：**构造期不得访问 `ctx` 的运行时对象**（探针 ctx 是空壳，访问即炸——这是有意的装配期防线）、**不得有副作用**（如打开文件/起进程，会被执行两次）。需要准备资源就在 `invoke` 内惰性做。
- **工厂的 `ctx`（ToolContext）**：装配期依赖快照（cwd / sessionId / log / provider / gate / sandbox（M5 可选，目前仅 bash 工厂消费）/ subagentTools / 压缩参数）。显式加载的插件在信任边界内——用户自己选的代码。
- **invoke 的返回**：`{ content, isError? }`。对「模型用错了」返回 `isError` 输出回喂自纠错；抛异常由 loop 兜底成错误结果。输出超长自行截断并告知模型如何收窄（loop 另有 32k 兜底）。
- **权限（M5 定型）**：插件工具与内置工具过同一道 PermissionGate（ADR-0007）——插件不能绕过权限层。规则引擎对未知工具类别（插件工具）fail-closed 到 ask（人工确认）；不因装配期信任而豁免运行时审批。

## 边界（Not in Scope，spec 冻结）

- ❌ 运行时热插拔 / 自动发现 / 插件市场——插件只在**装配期**按显式路径 import
- ❌ 通用依赖图插件内核——学组合思想，不造通用框架
- Sandbox 接口已随 M5 定型：`ToolContext.sandbox`（`SandboxWrapper`，`--sandbox seatbelt` 时注入）；M4 时预告的「挂载点是权限层的注入缝」最终落位为 bash spawn 缝而非 gate（gate 管决策、sandbox 管执行强制——两轴正交，见 M5 kickoff §1）

## 与 trace 的关系

`session/start` 落 preset 快照（name + tools + subagentTools）。resume/fork 时：

- 显式 `--preset`/`--config` 与原会话 name 不同 → 拒绝（同 model/baseUrl 模式）
- 未显式传入：内置名沿用；自定义名要求显式传回 `--config`（trace 存名单不存路径）
- 工具名单与快照不一致（如插件集变化）→ 拒绝并列出差异——续写流必须可解释

旧 trace（M4 之前）无 preset 字段 = 未记录，不拒绝，按默认 standard 装配。
