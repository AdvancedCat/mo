三个 store——lib/file-store.js（回调风格）、lib/memory-store.js（Promise 风格）、lib/local-store.js（同步风格）——三套 API、三份实现，维护成本高。请合并为一个核心实现：

1. 新建 lib/store.js：导出 `createStore(backend)` 与 `fileBackend(dir)`。
   - backend 是四个**同步**原语 `{ read(key), write(key, value), remove(key), list() }`（list 返回全部 key 的数组）；
   - createStore 在 backend 之上提供同步核心 API `{ get(key), set(key, value), del(key), keys() }`（get 未命中返回 `undefined`）；
   - 文件读写只出现在 fileBackend（`<dir>/<key>.json`，JSON 编码，读写目录不存在要能工作）。
2. 三个旧模块改为**薄适配层**：把各自旧 API 映射到核心——file-store 以回调形式异步交付（`cb(null, v)` / `cb(err)`）；memory-store 用 Promise 包装；local-store 直接透传同步值。对外签名与行为完全不变（test/ 是快照）。
3. 每个旧模块的代码行数（不含空行与注释行）不超过 15 行；`node:fs` 不得再出现在旧模块里。

完成后 `node --test test/all.test.js` 全绿。不要修改 test/ 目录与 index.js。
