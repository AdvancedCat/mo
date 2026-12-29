# 文件工具路径契约：单一解析入口 + cwd 视角的输出路径

- 日期：2026-12-17
- 问题：glob / grep 用 `join(cwd, path)` 解析搜索根，绝对路径被拼成 `<cwd>/<abs>` 而恒报「Search path does not exist or is not readable」；两者又把遍历的「相对搜索根」路径原样回喂模型，`path: "src"` 时输出 `core/a.ts:1:…` 这种既非 cwd 相对也非绝对的中间形态，模型拿它去 `str_replace_editor view` 必然找不到文件。三个文件工具各有一套路径解析，违反「同一语义只有一个实现」。
- 结论：
  - 新增 `src/tools/path.ts` 作为文件工具路径的唯一入口：`resolveToolPath(cwd, raw)`（绝对路径按原样 `resolve` 规范化，相对路径基于 cwd）与 `displayToolPath(cwd, abs)`（cwd 内输出 cwd 相对路径、统一 `/` 分隔且无 `./` 前缀；cwd 外含上级目录输出规范化后的绝对路径）。纯路径计算，不做可读性/存在性判断（那是各工具自己的错误分类）。
  - glob / grep / str_replace_editor 与权限规则层（`policy.ts` 对文件工具 `path` 的判定）全部复用该入口，editor 的私有 `resolvePath` 删除；editor 内部文件操作与 `viewedFiles` 保持绝对路径，面向模型的成功/错误文案路径同样统一走 `displayToolPath`。`src/tools/` 中不再出现 `join(this.cwd, …)` 式散落解析。
  - **匹配口径与输出口径分离**：glob 的 pattern、grep 的 `glob` 过滤仍按「相对搜索根」匹配（这是模型的直觉语义；grep 单文件目标调用方已指名文件，显式跳过 `glob` 过滤），回喂路径则统一按 `displayToolPath`（单次搜索跨越 `cwd` 上级目录时，按每个命中文件是否落在 `cwd` 内各自决定相对或绝对）。两者各自只有一个实现点。
  - glob 用 `readdirSync(root)` 按错误码分类：`ENOTDIR` 报「Search path is not a directory」，其余（`ENOENT` / `EACCES` 等）报「Search path does not exist or is not readable」——既区分普通文件与缺失/无权限目录，又不因 `statSync` 只检父目录执行权而漏掉 `chmod 000` 目录。
  - **权限对齐（M5 F3 / 写敏感路径）**：开放 `glob` / `grep` 绝对路径后，`policy.ts` 对文件工具的 `input.path` 复用 `resolveToolPath` + `isSensitivePath` / `containsSensitivePath`——敏感路径或其祖先目录（如 `$HOME`、`/`、`~/Library`、`~/.config` 等递归遍历会进入敏感区的搜索根）读降为 `ask:sensitive-read`，`str_replace_editor` 写敏感路径（`create` / `str_replace`）直接 `danger:write-sensitive-path`；`rules.ts` 路径比较统一 `/` 分隔并在大小写不敏感平台（macOS / Windows）做大小写归一，避免 `.SSH` / `/ETC` 变体绕过。Seatbelt 仍仅包裹长驻 bash 子进程（架构不变）。
  - **已知边界（显式符号链接）**：`policy.ts` / `rules.ts` 保持纯函数无 IO（与 M5 静态层「不解析符号链接」边界一致）。若工作区内存在指向工作区外敏感目录的符号链接且被显式作为 `path` 根或其父目录传入，词法路径检查无法识别其真实目标（`walk.ts` 仅跳过遍历子项里的符号链接）；该边界记录在案，留待后续权限门禁 IO 层 / 凭证保护里程碑统一收口。
  - 搜索语义不变：`.gitignore` 未涉及（沿用忽略目录集合）、symlink 不跟进、`MAX_VISITED`、head_limit 与截断文案均不动。
- 影响：新增 `src/tools/path.ts`、`tests/tool-path.test.ts`；改 `src/tools/glob.ts`、`grep.ts`、`str-replace-editor.ts`、`src/permissions/rules.ts`、`src/permissions/policy.ts` 与两个搜索工具的 description/schema；`tests/glob.test.ts` 子目录输出基准由 `index.ts` 改为 `src/index.ts` 并补普通文件/无权限目录/绝对路径/上级目录混合输出用例；`tests/grep.test.ts` 新增绝对目录/绝对文件（含带 `glob`）/子目录+斜杠 `glob`/cwd 外/子目录基准；`tests/str-replace-editor.test.ts` 补回显路径契约断言；`tests/policy.test.ts` 补文件工具敏感路径、祖先目录、Windows 分隔符与大小写变体断言。`src/core/` 零改动（ADR-0005 不受影响）。
- 备选：
  - 让 `walkFiles` 直接返回 cwd 相对路径——不选：遍历层的 relPath 是 pattern/glob 的匹配口径，混入展示口径会让两个语义再次纠缠；展示职责留在工具层、由共享函数承担更干净。
  - cwd 外也输出 `../..` 相对路径——不选：越深越脆弱，且模型复制到下一个工具调用时依赖同一 cwd 假设；绝对路径无歧义。
  - 保持 `path: "src"` 的旧输出并只在 description 里提醒模型补前缀——不选：输出本身就是「给下一个工具的输入」，让它不可用等于把成本转嫁给模型回合。
