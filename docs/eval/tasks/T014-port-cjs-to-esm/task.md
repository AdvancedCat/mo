units 是一个 CommonJS 小库。请把它整体移植为 ESM（原生 ES Modules）：

1. package.json 增加 `"type": "module"`；
2. lib/ 与 index.js 全部改为 `import` / `export`（注意 registry.js 里基于 `__dirname` 的目录读取——ESM 下没有它，用 `import.meta` 的等价物）；
3. test/all.test.js 同步改为 ESM 写法（node:test 仍可用），断言保持不变；
4. 对外导出面不变：入口仍导出 `convertUnit` 与 `loadDefs`，行为一字不差。

移植完成的判定：`node --test test/all.test.js` 全绿；index.js 与 lib/ 下不再出现 `module.exports` / `require(`；`node --input-type=module -e 'import { convertUnit } from "./index.js"; ...'` 可直接使用。
