lib/prices.js 和 lib/invoice.js 里各有一份一模一样的 formatCents 函数（重复逻辑）。

请做一次跨文件重构：
1. 新建 lib/format.js，把 formatCents 放进去（保持行为不变）；
2. prices.js 与 invoice.js 改为从 lib/format.js 引入 formatCents，两处都不得再保留自己的实现；
3. 对外导出的 API（prices.js 与 invoice.js 各自 export 的函数集合）保持不变。

完成后运行 `node --test test/all.test.js` 确认全部测试通过（测试同时校验了结构与行为）。不要修改 test/ 目录下的任何文件。
