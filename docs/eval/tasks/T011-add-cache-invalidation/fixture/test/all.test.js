// T011 行为断言：缓存语义（TTL/失效/假时钟）+ posts 集成（磁盘旁路与失效后重读）
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createCache } = require("../lib/cache.js");

function fakeClock() {
  let t = 1000;
  return {
    now: () => t,
    advance: (ms) => {
      t += ms;
    },
  };
}

test("createCache 导出完整接口", () => {
  const cache = createCache({});
  for (const fn of ["get", "set", "invalidate", "clear", "size"]) {
    assert.strictEqual(typeof cache[fn], "function", `缺 ${fn}`);
  }
});

test("set/get 基本命中与未命中", () => {
  const cache = createCache({ ttlMs: 100, now: fakeClock().now });
  assert.strictEqual(cache.get("a"), undefined);
  cache.set("a", 1);
  assert.strictEqual(cache.get("a"), 1);
  assert.strictEqual(cache.size(), 1);
});

test("TTL 过期后视为不存在（size 不计过期）", () => {
  const clock = fakeClock();
  const cache = createCache({ ttlMs: 100, now: clock.now });
  cache.set("a", 1);
  clock.advance(99);
  assert.strictEqual(cache.get("a"), 1);
  clock.advance(2); // 101 > 100
  assert.strictEqual(cache.get("a"), undefined);
  assert.strictEqual(cache.size(), 0);
});

test("invalidate 精确删除；clear 全清", () => {
  const cache = createCache({ ttlMs: 1000, now: fakeClock().now });
  cache.set("a", 1);
  cache.set("b", 2);
  cache.invalidate("a");
  assert.strictEqual(cache.get("a"), undefined);
  assert.strictEqual(cache.get("b"), 2);
  cache.clear();
  assert.strictEqual(cache.get("b"), undefined);
  assert.strictEqual(cache.size(), 0);
});

test("不传 now 时用真实时钟（默认可用）", () => {
  const cache = createCache({ ttlMs: 60_000 });
  cache.set("a", 1);
  assert.strictEqual(cache.get("a"), 1, "真实时钟下刚写入应命中");
});

test("loadPosts 缓存命中与失效重读（真实磁盘）", async () => {
  const { loadPosts, refreshPosts } = require("../lib/posts.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t011-"));
  const file = path.join(dir, "posts.json");
  process.env.POSTS_FILE = file;
  const write = (title) => fs.writeFileSync(file, JSON.stringify([{ date: "2026-01-01", title }]));
  write("v1");

  const clock = fakeClock();
  const cache = createCache({ ttlMs: 60_000, now: clock.now });
  assert.strictEqual(loadPosts(cache)[0].title, "v1");
  write("v2");
  assert.strictEqual(loadPosts(cache)[0].title, "v1", "缓存命中：不应重读磁盘");
  assert.strictEqual(refreshPosts(cache)[0].title, "v2", "refresh 旁路缓存");
  assert.strictEqual(loadPosts(cache)[0].title, "v2", "refresh 后缓存已更新");
  write("v3");
  cache.invalidate("posts");
  assert.strictEqual(loadPosts(cache)[0].title, "v3", "invalidate 后重读磁盘");

  // 不传 cache：行为与旧版一致（每次读磁盘）
  write("v4");
  assert.strictEqual(loadPosts()[0].title, "v4");
  delete process.env.POSTS_FILE;
});
