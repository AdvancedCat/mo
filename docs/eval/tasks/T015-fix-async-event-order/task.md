lib/pool.js 的 runAll 有一个并发结算 bug：它启动全部任务后不等任何任务完成就返回了 summary（测试是红的——summary 拿不到结果、失败被吞）。请修复：

1. runAll 返回的 promise 在**全部任务终态（成功或失败）之后**才 resolve，`summary.ok` / `summary.failed` 完整且准确；
2. `done` / `fail` 事件仍按各任务真实完成的时刻发出（测试用受控 sleep 验证，这部分现在是对的，保持住）；
3. 单个任务失败不中断其它任务；
4. 对外接口不变（`on` / `emit` / `runAll` 签名与 sleep 注入方式不动），不引入新依赖。

测试在 `test/all.test.js`，修到全绿。不要修改 test/ 目录下的任何文件。
