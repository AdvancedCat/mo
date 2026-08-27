tasker 是一个任务清单小工具（数据模型 / 过滤 / 持久化 / CLI 四层）。现在要给它加**标签（tags）特性**，横跨全部四层：

1. `src/model.js`：`addTask(tasks, text, tags = [])` 支持可选 tags（字符串数组，默认空数组）；新增 `tagTask(tasks, id, tag)`——给指定 id 的任务追加一个标签（已存在则不重复添加），返回更新后的 tasks；
2. `src/filter.js`：新增 `byTag(tasks, tag)`——返回含该标签的任务（保持原顺序）；
3. `src/cli.js`：新增两个子命令——`tag <id> <tag>`（调用 tagTask 后持久化，输出 `tagged: #<id> <tag>`）；`list --tag=<tag>`（按标签过滤后走现有列表渲染）；其余命令行为不变；
4. `README.md`：补一段「标签」用法说明（含上面两个子命令的示例）。

新特性的验收测试已经写好（`test/tags.test.js` 当前是红的），请实现到它全绿，同时 `test/all.test.js`（原有行为）必须保持全绿。不要修改 test/ 目录下的任何文件。
