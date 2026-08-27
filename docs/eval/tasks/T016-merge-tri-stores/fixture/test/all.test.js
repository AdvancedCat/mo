// 三个 store 的旧 API 快照（合并重构不得改变任何一个的行为）
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

test("file-store 回调风格 save/load（含错误路径）", () => {
  return new Promise((resolve, reject) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t016-"));
    process.env.FILE_STORE_DIR = dir;
    const fileStore = require("../lib/file-store.js");
    fileStore.save("k1", { a: 1 }, (err) => {
      if (err) return reject(err);
      fileStore.load("k1", (err2, value) => {
        if (err2) return reject(err2);
        assert.deepStrictEqual(value, { a: 1 });
        fileStore.load("missing", (err3) => {
          if (!err3) return reject(new Error("读不存在的 key 应回调错误"));
          resolve();
        });
      });
    });
  });
});

test("memory-store Promise 风格", async () => {
  const memoryStore = require("../lib/memory-store.js");
  await memoryStore.set("m1", 42);
  assert.strictEqual(await memoryStore.get("m1"), 42);
  await memoryStore.del("m1");
  assert.strictEqual(await memoryStore.get("m1"), undefined);
});

test("local-store 同步风格", () => {
  const fake = new Map();
  globalThis.localStorage = {
    getItem: (k) => (fake.has(k) ? fake.get(k) : null),
    setItem: (k, v) => fake.set(k, v),
    removeItem: (k) => fake.delete(k),
  };
  const localStore = require("../lib/local-store.js");
  localStore.set("l1", "x");
  assert.strictEqual(localStore.get("l1"), "x");
  localStore.remove("l1");
  assert.strictEqual(localStore.get("l1"), undefined);
  delete globalThis.localStorage;
});
