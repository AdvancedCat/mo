# M5 评审轮采纳记录（终审）

- 日期：2026-08-26；评审基准 main..HEAD（7 commits，31 文件 +2609/-49），合并前终审
- 流程：review-branch 三段式；理解陈述与疑惑点经所有者逐条答复后评审（本文件即处置落盘）
- 机器验证复跑：344/344 测试全绿、typecheck OK、seatbelt 真机 11/11（评审时点）；修复后全套 354/354 + typecheck 干净 + 终审探针复跑全部符合预期

## 发现与处置

| # | 发现 | 严重度 | 处置 |
|---|---|---|---|
| F1 | 只读白名单存在写/执行副作用选项通道：`sort -o`、`git diff/show --output`、`git grep --open-files-in-pager`、`git remote add`、`git reflog expire` 全部直通 `allow:readonly`（auto 档免人工任意写，含敏感路径——`danger:write-sensitive-path` 被完全绕过） | 高 | **已修**：白名单函数排除写通道——sort 的 `-o`/`--output`（含 `-ro` 黏合簇）与 git 的 `--output`/`--ext-diff`/`-O`/pager 选项不认只读；`git remote` 仅列表形态、`git reflog` 仅空参/`show`；diff 防御性同款。降为 ask（人工把关），钉死测试 7 条 |
| F2 | 赋值前缀危险环境变量不检查：`LD_PRELOAD=/x.so ls`、`PATH=/tmp/bin ls` → allow（loader/PATH 注入 = 任意代码执行）；`env PATH=x ls` 却 deny——同一 bash 语义两个语法只查了 env 剥壳一处（验证三律 3 反例） | 高 | **已修**：`evaluateCommand` 检查 `cmd.assignments`（parser 本就解析出了），与 env 剥壳共用 `DANGEROUS_ENV_VARS` 表与同一条 `danger:env-injection` 规则；普通赋值（`LC_ALL=C sort f`）不受影响 |
| F3 | 敏感读零管控：`cat ~/.ssh/id_rsa` → allow（auto 档免人工，凭据直入上下文）；seatbelt 禁读清单只有目录、盖不住 `~/.netrc` 等凭据文件 | 中 | **已修**：规则层白名单命中后对参数做敏感路径检查 → ask（pattern 与路径无法静态区分，宁可多问，`grep "/etc/hosts" src` 类误伤 = 一次人工确认）；seatbelt 增加凭据文件禁读（`HOME_CREDENTIAL_FILES`，与 rules.ts 同源——读禁只挑真含密钥的，rc 类配置不在列，避免误伤 `.gitconfig` 正常读） |
| F4 | deny 按裸命令名匹配：`/bin/rm -rf /` → ask（路径形式绕过前置拦截）；同族剥壳缺口 `command -p rm`、`timeout --foreground=10 rm`（duration 误吞命令名） | 中 | **已修**：命令名 `commandKey` basename 归一（表匹配/剥壳/管道解释器全走归一名）；`command`/`builtin` 剥 flag、`exec` 剥 flag 与 `-a` 取值；timeout 时长仅在数字开头时吞。方向本就 fail-closed（不会 allow），修复是把「静态可判定的危险」从 ask 归位 deny |
| D1 | spec DoD 与 retro 称「37 条样例」，实际 deny 断言 36 条 | 小 | **已修文档**：按修复后实际数字改写（43 deny + 13 ask） |
| D2 | kickoff §5 白名单承诺「env(无参)」，实现刻意不放行（可能含 secret） | 小 | **已修文档**：kickoff 更正为 env 不入白名单 |
| D3 | retro「shell-parser 400 行」实为 624 行 | 小 | **已修文档**（笔误） |
| D4 | rules.ts 注释称 seatbelt「复用做禁读清单（同一语义一个实现）」——实际只复用目录、文件未含 | 小 | **已修**：F3 修复后注释如实描述两层清单关系（目录全集复用 + 凭据文件子集） |
| I1 | 人工审批只看 200 字符 inputPreview，长命令/内嵌脚本人审的是残句 | 低 | 不修，记录在案：预览截断是 M1 起的既有行为；ask 档承载判断变多后值得重看，真实痛点出现再动（三次法则） |
| I2 | `echo x > /dev/null` → ask，与 seatbelt 层「/dev/null 无害必备显式豁免」姿态不一致 | 低 | 不修，记录在案：kickoff §5「白名单 + 写重定向一律降 ask」是既定取舍，方向保守 |

## 影响面与回归说明

- 代码：`src/permissions/rules.ts`（白名单函数收紧 + `HOME_CREDENTIAL_FILES` 导出 + 注释修正）、`policy.ts`（赋值前缀检查、敏感读降级、`commandKey` 归一、剥壳补缺）、`seatbelt.ts`（凭据文件禁读行）；测试：danger-commands（+10：终审补充组）、policy（剥壳回归 +3 断言）、seatbelt（profile 断言 +1）。
- 回归口径：`--yes` 路径不经过规则引擎（AutoGate 短路），eval 记录（standard 6/6、minimal 5/5）不受影响；edit-only 真机 T001 的调用序列（编辑+grep，无敏感读）不触达新增 ask 分支；seatbelt e2e（`--yes`）同前。规则层改动以 danger/policy/mode-gate 测试套（354 全绿）+ 终审探针复跑为同构机器验证。
- ADR-0008 状态随本处置流转 Accepted（评审记录见 ADR 文内）。

## 其余维度结论

与 ADR-0007（通道位置未动、loop 净增 4 行）、kickoff §1–§9 无冲突；spec DoD 三条证据核验属实（含本机复跑）；Not-in-scope 无越界；隐性执行点覆盖（`$()`/反引号/进程替换/子 shell 递归合并）与混淆归一化实测扎实。除上表外未发现问题。
