这个 todo CLI 的四个命令（add / list / done / rm）目前全部内联在 index.js 的 if/else 分发链里。请做一次结构重构：

1. 新建 `commands/` 目录，四个命令各一个模块：`commands/add.js`、`commands/list.js`、`commands/done.js`、`commands/rm.js`，各自导出 `run(args)`（返回输出字符串，不做 console.log）；
2. 新建 `commands/registry.js`：导出「命令名 → 命令模块」的注册表对象；
3. index.js 只保留装配与分发（查注册表，无此命令时输出 unknown），不得再包含任何命令实现细节（输出文案、编号逻辑等）；
4. 对外行为完全不变：CLI 输出一字不差——`test/all.test.js` 是端到端快照，必须保持全绿。

完成后运行 `node --test test/all.test.js`。不要修改 test/ 与 lib/ 目录下的任何文件。
