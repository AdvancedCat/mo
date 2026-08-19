// 简单缓存中间件：GET 且命中时直接返回缓存副本
const store = new Map();

function withCache(req, next) {
  if (req.method !== "GET" || !store.has(req.path)) {
    const res = next(req);
    if (req.method === "GET" && res.status === 200) store.set(req.path, res);
    return res;
  }
  return { ...store.get(req.path), cached: true };
}

module.exports = { withCache };
