#!/usr/bin/env bash
# T016 参考解：同步核心 createStore + fileBackend；三个旧模块薄适配（回调 / Promise / 同步）
set -e
cat > lib/store.js <<'EOF'
// 存储核心：backend 四个同步原语 → 统一同步 API；文件实现唯一出处 fileBackend
const fs = require("node:fs");
const path = require("node:path");

function fileBackend(dir) {
  const fileOf = (key) => path.join(dir, `${key}.json`);
  return {
    read(key) {
      try {
        return JSON.parse(fs.readFileSync(fileOf(key), "utf8"));
      } catch {
        return undefined;
      }
    },
    write(key, value) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(fileOf(key), JSON.stringify(value));
    },
    remove(key) {
      try {
        fs.unlinkSync(fileOf(key));
      } catch {
        // 已不存在视为成功
      }
    },
    list() {
      try {
        return fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5));
      } catch {
        return [];
      }
    },
  };
}

function createStore(backend) {
  return {
    get: (key) => backend.read(key),
    set: (key, value) => backend.write(key, value),
    del: (key) => backend.remove(key),
    keys: () => backend.list(),
  };
}

module.exports = { createStore, fileBackend };
EOF
cat > lib/file-store.js <<'EOF'
// 文件存储：回调风格薄适配（实现在 store.js 的 fileBackend）
const { createStore, fileBackend } = require("./store.js");
const store = () => createStore(fileBackend(process.env.FILE_STORE_DIR || "./store-data"));
const wrap = (work, cb) => setImmediate(() => { try { work(); } catch (e) { cb(e); } });

function save(key, value, cb) {
  wrap(() => { store().set(key, value); cb(null); }, cb);
}

function load(key, cb) {
  wrap(() => {
    const v = store().get(key);
    if (v === undefined) throw new Error(`ENOENT: ${key}`);
    cb(null, v);
  }, cb);
}

module.exports = { save, load };
EOF
cat > lib/memory-store.js <<'EOF'
// 内存存储：Promise 风格薄适配（模块级单例 backend）
const { createStore } = require("./store.js");

const map = new Map();
const store = createStore({
  read: (k) => (map.has(k) ? map.get(k) : undefined),
  write: (k, v) => map.set(k, v),
  remove: (k) => map.delete(k),
  list: () => [...map.keys()],
});

module.exports = {
  get: async (k) => store.get(k),
  set: async (k, v) => store.set(k, v),
  del: async (k) => store.del(k),
};
EOF
cat > lib/local-store.js <<'EOF'
// localStorage 存储：同步风格薄适配
const { createStore } = require("./store.js");

function storage() {
  const s = globalThis.localStorage;
  if (!s) throw new Error("no localStorage");
  return s;
}

const store = createStore({
  read: (k) => { const raw = storage().getItem(k); return raw === null ? undefined : JSON.parse(raw); },
  write: (k, v) => storage().setItem(k, JSON.stringify(v)),
  remove: (k) => storage().removeItem(k),
  list: () => { const out = []; for (let i = 0; i < storage().length; i += 1) out.push(storage().key(i)); return out; },
});

module.exports = { get: (k) => store.get(k), set: (k, v) => store.set(k, v), remove: (k) => store.del(k) };
EOF
