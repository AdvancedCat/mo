这个小站生成器每次渲染都重新读磁盘解析 posts.json，太浪费。请给它加一层**带过期与失效的缓存**：

1. 新建 lib/cache.js，导出 `createCache({ ttlMs = 60_000, now = Date.now })`，返回 `{ get(key), set(key, value), invalidate(key), clear(), size() }`：
   - `set` 存值并记录写入时刻；`get` 命中且未过期返回值，过期或不存在返回 `undefined`（过期条目再次 `get` 时按不存在处理）；
   - `invalidate(key)` 精确删除一个条目；`clear()` 清空；`size()` 返回未过期条目数（过期条目不计）；
   - 时钟必须走注入的 `now`（测试会传假时钟，不得在实现里直接调用 Date.now）。
2. lib/posts.js 的 `loadPosts(cache)` 接受可选缓存：命中则不读磁盘；未命中读磁盘解析后写入缓存再返回；`refreshPosts(cache)` 读磁盘并更新缓存（旁路缓存）。不传 cache 时行为与现在完全一致。缓存 key 固定用 `"posts"`（调用方要能 invalidate 它）。

完成后运行 `node --test test/all.test.js`。不要修改 test/ 目录下的任何文件。
