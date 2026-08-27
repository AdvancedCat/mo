src/markdown.js 是一个已完成的 Markdown 极小子集渲染器，但它没有任何测试。请为它补一套**有效的**测试：

1. 阅读 SPEC.md 的行为清单（10 条），在 test/markdown.test.js 里为每条写至少一个断言（用 node:test，`node --test test/markdown.test.js` 运行）；
2. 测试针对当前实现必须全部通过；
3. 测试必须**抓得住坏实现**：verify 会把 src/markdown.js 依次换成三个各有 exactly 一个行为缺陷的版本跑你的测试——每个坏版本下你的测试至少要有一个失败。写得泛泛（比如只断言返回值是 string）过不了验收。

不要修改 src/ 目录与 SPEC.md。
