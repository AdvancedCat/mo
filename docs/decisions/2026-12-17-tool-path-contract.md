# 文件工具路径契约：单一解析入口 + cwd 视角的输出路径

- 日期：2026-12-17
- 问题：glob / grep 用 `join(cwd, path)` 解析搜索根，绝对路径被拼成 `<cwd>/<abs>` 而恒报「Search path does not exist or is not readable」；两者又把遍历的「相对搜索根」路径原样回喂模型，`path: "src"` 时输出 `core/a.ts:1:…` 这种既非 cwd 相对也非绝对的中间形态，模型拿它去 `str_replace_editor view` 必然找不到文件。三个文件工具各有一套路径解析，违反「同一语义只有一个实现」。
- 结论：
  - 新增 `src/tools/path.ts` 作为文件工具路径的唯一入口：`resolveToolPath(cwd, raw)`（绝对路径按原样 `resolve` 规范化，相对路径基于 cwd）与 `displayToolPath(cwd, abs)`（cwd 内输出 cwd 相对路径、无 `./` 前缀；cwd 外含上级目录输出绝对路径）。纯路径计算，不做可读性/存在性判断（那是各工具自己的错误分类）。
  - glob / grep / str_replace_editor 三条消费路径全部复用该入口，editor 的私有 `resolvePath` 删除。`src/tools/` 中不再出现 `join(this.cwd, …)` 式散落解析。
  - **匹配口径与输出口径分离**：glob 的 pattern、grep 的 `glob` 过滤仍按「相对搜索根」匹配（这是模型的直觉语义），回喂路径则统一按 `displayToolPath`。两者各自只有一个实现点。
  - glob 的 `path` 指向普通文件时报「Search path is not a directory」，不再把 `readdir` 失败一律归为「不存在或不可读」——模型该换 path 而不是换 pattern。
  - 搜索语义不变：`.gitignore` 未涉及（沿用忽略目录集合）、symlink 不跟进、`MAX_VISITED`、head_limit 与截断文案均不动。
- 影响：新增 `src/tools/path.ts`、`tests/tool-path.test.ts`；改 `src/tools/glob.ts`、`grep.ts`、`str-replace-editor.ts` 与两个工具的 description（模型可见的路径说明与输出格式）；`tests/glob.test.ts` 子目录输出基准由 `index.ts` 改为 `src/index.ts`；`tests/grep.test.ts` 新增绝对目录/绝对文件/cwd 外/子目录基准。`src/core/` 零改动（ADR-0005 不受影响），权限与 Seatbelt 语义不变。
- 备选：
  - 让 `walkFiles` 直接返回 cwd 相对路径——不选：遍历层的 relPath 是 pattern/glob 的匹配口径，混入展示口径会让两个语义再次纠缠；展示职责留在工具层、由共享函数承担更干净。
  - cwd 外也输出 `../..` 相对路径——不选：越深越脆弱，且模型复制到下一个工具调用时依赖同一 cwd 假设；绝对路径无歧义。
  - 保持 `path: "src"` 的旧输出并只在 description 里提醒模型补前缀——不选：输出本身就是「给下一个工具的输入」，让它不可用等于把成本转嫁给模型回合。
