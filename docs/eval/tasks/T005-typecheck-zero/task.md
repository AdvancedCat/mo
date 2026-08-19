这个 TypeScript 项目目前有若干类型错误（分散在多个文件）。请修复所有错误，使 `npx -y -p typescript@5.6 tsc --noEmit -p .` 以退出码 0 通过。

约束：
- 不允许用 `any`（显式标注或 as any 断言）来消错误——verify 会检查；
- 不允许改 tsconfig.json 放宽编译选项；
- 行为不需要改动，只修类型；test/ 里的测试必须保持通过（node --test test/all.test.js，测试是 JS 写的，可直接跑）。
