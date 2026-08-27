这个仓库的分页最近被发现不对劲：`node --test test/all.test.js` 是红的。问题出在 lib/pager.js 的 paginate（lib/report.js 只是它的消费方）。

请修好窗口与总页数的计算，让全部测试通过。修法须最小：只改计算逻辑，不要给 paginate 增加参数或改返回结构（`{ items, totalPages, page }` 保持不变）。不要修改 test/ 目录下的任何文件。
