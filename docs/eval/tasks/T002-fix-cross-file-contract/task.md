这个仓库的测试当前是红的：`node --test test/all.test.js` 会失败。

背景：lib/cart.js 的 cartTotal 之前返回 `{ total, count }` 对象，最近被改成了直接返回数字（分）；但依赖它的 lib/report.js 没有跟上这次改动，运行 summary() 会直接抛错。

请修复这个跨文件不一致，使全部测试通过。正确的契约以 test/ 里的断言为准（cartTotal 返回数字、summary 输出固定格式）。不要修改 test/ 目录下的任何文件。
