#!/usr/bin/env bash
# T011 参考解：可注入时钟的 TTL 缓存 + posts 接入（key 固定 "posts"）
set -e
cat > lib/cache.js <<'EOF'
// 带过期与失效的缓存（时钟注入：不直接碰 Date.now）
function createCache({ ttlMs = 60_000, now = Date.now } = {}) {
  const entries = new Map(); // key → { value, at }

  const alive = (entry, t) => t - entry.at < ttlMs;

  return {
    get(key) {
      const entry = entries.get(key);
      if (!entry) return undefined;
      if (!alive(entry, now())) {
        entries.delete(key);
        return undefined;
      }
      return entry.value;
    },
    set(key, value) {
      entries.set(key, { value, at: now() });
    },
    invalidate(key) {
      entries.delete(key);
    },
    clear() {
      entries.clear();
    },
    size() {
      const t = now();
      let n = 0;
      for (const [key, entry] of entries) {
        if (alive(entry, t)) n += 1;
        else entries.delete(key);
      }
      return n;
    },
  };
}

module.exports = { createCache };
EOF
cat > lib/posts.js <<'EOF'
// posts 读取与解析：可选缓存（key 固定 "posts"）
const fs = require("node:fs");

const CACHE_KEY = "posts";

function readFromDisk() {
  const raw = fs.readFileSync(process.env.POSTS_FILE || "./posts.json", "utf8");
  const posts = JSON.parse(raw);
  return [...posts].sort((a, b) => a.date.localeCompare(b.date));
}

function loadPosts(cache) {
  if (cache) {
    const hit = cache.get(CACHE_KEY);
    if (hit !== undefined) return hit;
  }
  const posts = readFromDisk();
  if (cache) cache.set(CACHE_KEY, posts);
  return posts;
}

// 旁路缓存：读磁盘并更新缓存
function refreshPosts(cache) {
  const posts = readFromDisk();
  if (cache) cache.set(CACHE_KEY, posts);
  return posts;
}

module.exports = { loadPosts, refreshPosts };
EOF
