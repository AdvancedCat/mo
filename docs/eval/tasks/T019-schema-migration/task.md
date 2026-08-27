配置文件正在从 v1（扁平 `{ theme, fontSize, showLineNumbers }`，无 version 字段）升级到 v2（嵌套 `{ version: 2, appearance: { theme, fontSize }, editor: { lineNumbers } }`）。请完成数据兼容层：

1. `loadConfig(file)` 同时支持两种格式，对外**统一返回扁平视图**（含 theme / fontSize / showLineNumbers 三个字段——v2 文件的 `editor.lineNumbers` 映射到 `showLineNumbers`；可附加 `version` 字段标明来源格式）。v1 文件的行为保持现状（现有测试是快照）；
2. 新增 `migrateFile(file)`：把 v1 文件原地改写为 v2 格式（嵌套 + `version: 2`），改写前把原内容备份到 `<file>.v1.bak`；文件已是 v2 时抛 `Error("already v2")`；
3. migrateFile 之后 loadConfig 读同一文件返回的扁平视图与迁移前一致（三个字段值不变）。

新行为验收测试在 test/migration.test.js（当前是红的）。不要修改 test/ 目录与 data/ 目录下的任何文件。
