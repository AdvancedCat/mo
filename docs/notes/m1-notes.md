# M1 综合笔记：minimal agent 亲手实现的第一手细节

- 日期：2026-08-19/20，代码 tag `m1-minimal`
- 材料：`src/`（~1690 行 + 165 行 loop）、`traces/eval-2026*.jsonl` 与 `traces/dod-20260819.jsonl`（gitignored）、[runs 基线记录](../eval/runs/2026-08-19-m1-baseline.md)
- 姊妹篇：M1 spec 的 [Retro](../plan/milestones/m1-minimal-agent.md)（结论层，本文是证据层）；M0 调研笔记 [harness-minimal-loop.md](harness-minimal-loop.md)、[harness-session-log.md](harness-session-log.md)
- 写法：所有行为均出自本仓库代码或真实 trace，seq 号可回放核对；不做泛化断言

## 一、M0 蓝图 → 实现的映射与偏离

M0 交付的数据流图（消息形状、流式时间线、终止条件清单）与实现 **1:1 成立**，没有一处推倒重来。两处实现期决策是对蓝图的收敛而非偏离：

1. **KernelEvent 流 = 事件日志的广播**。蓝图里是两个概念（渲染层吃 KernelEvent，日志是持久层）；实现合并为一条流——`EventLog.append()` 落盘+广播、`broadcast()` 只广播（`src/core/event-log.ts`）。ADR-0002（内核只通过结构化事件与外界通信）与 ADR-0003（唯一事实来源）本来就指向同一份数据，分开实现反而制造"两条事实"。dsh 的 `session.append()` 返回信封同时通知订阅者，同构。
2. **chunk 消耗 seq 但不落盘**。ADR-0003 落地修正 1（M1 从 message 级起步）的直接实现。副作用是日志文件内 seq 有空洞；换来的是 `assistant/message.sourceEventSeqs` 从第一天就记录因果链（本条消息由哪些 chunk 组装而来），M2 若决定落 chunk 无需改信封。

## 二、GLM Anthropic 端点实测：与标准协议的差异清单

真实 curl 与全链路跑分（glm-5.3）确认的差异，**全部是读文档读不出来、只有连上才知道的**：

| # | 差异 | 实测证据 | 处理 |
|---|---|---|---|
| 1 | `message_start` 的 `usage.input_tokens` 恒为 0，真实数在 `message_delta` | curl 原文：start 处 0，delta 处 163 | usage 两处都读，delta 覆盖（`src/provider/anthropic.ts`） |
| 2 | 模型名 `glm-5.3[1m]`（Claude Code 的 1M 上下文标记）在本端点**不存在**，`glm-5.3`/`glm-4.7` 有效 | 4xx `modelCode 不存在` | 默认 `glm-5.3`，`--model`/`MO_MODEL` 可换 |
| 3 | 鉴权 `x-api-key` 与 `Authorization: Bearer` **都被接受** | 两种头分别 curl 成功 | 双头都发，兼容两种 key 来源 |
| 4 | SSE 流与 Anthropic 标准 1:1（`ping`、`content_block_*`、`input_json_delta`、`message_delta.stop_reason`、`message_stop`） | 完整流抓包 | 手写解析器零特判通过 |
| 5 | glm-5.3 输出 `thinking` 内容块（带 signature） | 非流式响应原文 | 组装器静默丢弃；回传历史只含 text/tool_use，端点不报错（eval 全过实证） |

协议层的其他第一手收获：

- **`input_json_delta` 的粒度是「逐 token」而非「整块」**：实测 `{"` / `command` / `":"` / `echo` 各自成 chunk。拼接式组装（只做字符串累加、流结束才 parse）是唯一正确姿势；任何中途 parse 都会碎在半截 JSON 上。
- **模型会一条消息发多个 tool_use**（T001 trace seq 282/327/553 均为双发）。M1 串行逐个执行、按模型给定顺序回填，无副作用——印证 dsh 笔记里"日志顺序=模型请求顺序"的保序原则在串行下免费成立。
- **坏参数与截断的 tool call 不执行**（pi 规则）：`inputError` 与 `stop_reason=max_tokens` 都走 is_error 回喂（`src/core/loop.ts`，测试 `tests/loop.test.ts` 两例覆盖）。真实跑分中未触发——但这是防线不是摆设。

## 三、持久 shell：无 PTY + marker 协议

dsh 用 PTY + marker，我们用 pipe + marker（`src/tools/bash.ts`）。回顾这个取舍的实测结果：

**设计上被验证的三个决定：**

1. **marker 自带前导 `\n`**（`printf '\n__MO_END_<id>__%s\n' "$?"`）。没有它，`printf no-newline` 这类输出会和 marker 粘在同一行，定界失败。测试有专门用例。
2. **uuid 短 id 防碰撞 + 缓冲滚动**：输出缓冲只保留尾部 128 字符等 marker（marker 本体 ~25 字符），其余移入可见输出——长输出（实测 `seq 1 20000`，108KB）内存恒定。
3. **无 PTY 的意外收益**：交互式命令天然无法作恶（没有 TTY 可占），前缀拦截（vim/less/ssh… + 裸 REPL 解释器）退化为「提前报错省一次超时」的体验优化，而非安全机制。安全上比 PTY 方案少一层担心。

**踩到的坑（按疼的程度排序）：**

1. **一个 stdin 挂两个 readline 接口，按键回显两遍**（用户报告：按一个 y 出现 `yy`）。REPL 接口 `pause()` 后权限确认又新建接口，新接口构造把共享 stdin 重新 resume，两个接口都处于 terminal 回显模式，各回显一次。修复：全进程共享一个接口（cli.ts 创建、注入渲染层，REPL 与提问串行复用）。Node 文档明言"每个输入流一个 readline 接口"，但 pause 的语义（暂停的是共享流而非本接口的监听）让它很容易踩。
2. **`import.meta.dirname` 是 Node 20.11+ 才有**：在 Node 18 上是 `undefined`，`join(undefined, …)` 抛出的 TypeError 与真实原因（版本不符）毫无关联，排查极难（本次还叠加了 `script` 新 shell 的 PATH 差异制造了"时灵时不灵"的假象）。两个修复：改用全版本可用的 `fileURLToPath(new URL(...))`；启动加 Node ≥ 22 守卫给出人话报错——engines 字段只是声明，不 enforcement。
3. **macOS 自带 bash 3.2 的多字节变量名 bug**：`"$work）"`（变量后跟全角括号）把 `）` 吞进变量名，报 `unbound variable`，eval runner 首轮直接崩在 T003。教训：**shell 脚本里变量一律 `${var}` 花括号**，尤其后跟 CJK 标点时。
4. **`node --test test/`（目录带尾斜杠）在此 Node 版本被当模块名解析**，报 `Cannot find module .../test`。统一改成显式文件路径。又一个"两可写法只有一个能跑"的案例。
5. **shell 本体死亡**（模型跑 `exit`、或超时被 SIGKILL）：必须落一条面向模型的错误并允许下次调用自动重启，否则后续所有调用挂死在 `stdin.write`。dsh 的"超时重置 shell"文案语义照搬。

**验证终端交互的姿势**：pty 里用 `script` 复现真实 TTY 行为，输入必须**延时**发送（`sleep N; printf 'y\n'`）——过早到达的输入会在 readline 切换终端模式（tcsetattr）时被冲掉，且 `script` 在 stdin EOF 后不向子进程转发 EOF，会让提问永久挂起。模拟输入的时序本身就是测试的一部分。

## 四、str_replace 错误消息的实测有效性

M1 spec 学习目标三的答案：**错误消息即接口文档，在真实回路里成立**。证据链（T001 干净基线 run，`traces/eval-20260819-211814-T001-*.jsonl`）：

```
[282] create ×3（format.js + 覆写 prices/invoice）→ [288/291] File already exists ×2
[327] view ×2（读了真实内容）              → 无错
[553] str_replace ×2（整文件替换）         → 成功
[577] node --test                         → 失败（require 缺 .js 后缀）
[601] sed -n 24,40p test/all.test.js      → 读测试找出断言的精确写法
[701] str_replace ×2（补 .js 后缀）        → 成功
[725] node --test                         → 全绿
```

三次错误（两条 already exists、一次测试红）**全部在 2~3 跳内自恢复，零人工**。逐条归因：

- `File already exists: … To change it, view it first and use str_replace.` → 模型下一步就是 view + str_replace，文案里的补救路径被精确执行；
- 测试失败后模型没有盲改产品代码，而是**先读测试源码**再修——「先看反馈、再最小修改」的行為来自工具结果的可见性，不来自任何 prompt 规定；
- view-before-edit 防呆在另一 run 里真实拦住过"没 view 就编辑"的投机（首轮 204429 run，错误后模型补 view 重试成功）。

## 五、prompt 约束力的边界：两次亲历

**边界一：系统提示词的"建议"敌不过习惯。** prompt v1 明写 "Do not use bash (cat/echo/sed) to read or write files"，T001 的第一步仍然是 `cat lib/prices.js lib/invoice.js`（seq 27）——对模型而言批量 cat 是最低成本探索。它后续写文件时确实用了 str_replace_editor（错误面更大的动作守住了，读取动作没守住）。启示：**约束要放在错误代价高的动作上；对低成本探索行为，容忍比对抗便宜**。Claude Code 把"禁止 bash 读文件"写进 Bash description（模型看工具卡时才生效），我们写进系统提示词，强度可能还更弱——M2 可做对照实验。

**边界二：格式约束任务的指令，示例是强先验、抽象是弱先验，两个都会错。** T004（定位实现文件、答案写 ANSWER.md 首行）的三轮演化：

| 版本 | 指令写法 | 模型行为 |
|---|---|---|
| v1 | 第一行 `` `路径: 一行解释` `` | 把「路径:」三个字当字面前缀写进答案 |
| v2 | 示例行 `src/some/file.js: …` | **明知**真实路径是 `lib/parse.js`，仍照示例前缀写成 `src/lib/parse.js`，还自我标注"这里笔误" |
| v3 | 无示例；抽象描述 + 显式警告"不要凭空添加 src/ 之类前缀" | 通过 |

三轮里模型三次都正确定位了实现文件，挂的全是输出格式——**任务本身没区分度，格式才是考点**。结论进 eval 纪律：格式类任务要么验收宽容（regex 多形态匹配），要么指令无示例且负向警告。这与《Writing tools for agents》"error messages are a prompt" 同源：**一切写给模型读的文字都是 prompt，包括验收标准**。

## 六、数字与事实汇总（基线，glm-5.3，--yes，0 干预）

- 5/5 通过；单任务 20–39s、4–19 次工具调用；总消耗 in=19319 / out=3824 tokens / 61 次调用
- 狗粮任务（args.ts 抽取重构）：11 跳、0 干预，产出 3 文件 139 行 + 11 测试，tsc/vitest 独立复跑绿，exit 码行为不变
- 61 个单测（SSE 解析 6 + 工具 17 + loop 8 + core 18 + args 11 + …），typecheck 严格模式零错
- loop 165 行（警示线 300 的 55%）；接缝层 ~1690 行，分布见 retro

## 七、留给 M2 的输入

1. **abort 半消息语义**：现在流中被 abort 的 assistant 消息直接丢弃不入日志；resume 要能区分"丢弃"与"截断落盘"——建议 M2 落一条 `assistant/message{partial:true}` 而非丢弃，配对守卫已经能兜住无结果的 tool_use。
2. **chunk 落盘的开关**：seq 空洞 + sourceEventSeqs 已就位，M2 加"落 chunk"是日志策略改动而非 schema 手术；token 级 replay 的价值在流式恢复场景（调研笔记里的 dsh 路线）。
3. **eval 区分度**：5/5 意味着考卷太简单。M2 补长会话任务（上下文增长可控是 M3 DoD，但数据要从 M2 开始攒）。
4. **对照实验素材已备**：系统提示词约束力的两处边界（§五）都是可 A/B 的单变量实验；M4 多 provider 后可加模型维度。
