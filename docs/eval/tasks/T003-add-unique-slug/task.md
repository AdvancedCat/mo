给这个库新增一个函数 `uniqueSlug(text, existingSlugs)`：

- 先按 lib/slugs.js 里 slugify 的既有规则把 text 转成 slug；
- 如果该 slug 不在 existingSlugs 数组里，直接返回它；
- 如果冲突，依次尝试追加 `-2`、`-3`、`-4`…… 直到不冲突（注意：追加的数字从 2 开始，且要对「追加后仍然冲突」的情况继续递增）。

要求：
1. 实现放在 lib/slugs.js，与 slugify 同文件；
2. 在 index.js 里把 uniqueSlug 与 slugify 一起导出；
3. 让 test/unique.test.js 全部通过。不要修改 test/ 目录下的任何文件。
