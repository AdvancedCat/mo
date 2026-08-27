这个小工具 notes 的配置目前硬编码在 lib/config.js（dataDir / pageSize / theme）。请把配置改造为「默认值 + 环境变量覆盖」的两层解析：

1. lib/config.js 导出 `loadConfig(env = process.env)`：返回 `{ dataDir, pageSize, theme }`；环境变量 `NOTES_DATA_DIR` / `NOTES_PAGE_SIZE` / `NOTES_THEME` 分别覆盖三项（默认值保持现在的 `./data`、`20`、`plain`）；
2. `NOTES_PAGE_SIZE` 非法（不是正整数）时该项回退默认值，不抛错；
3. store.js / render.js / index.js 全部改为通过 `loadConfig()` 取配置，不再 require 硬编码对象；对外行为不变（不设环境变量时与现在完全一致）。

完成后运行 `node --test test/all.test.js` 确认全部通过。不要修改 test/ 目录下的任何文件。
