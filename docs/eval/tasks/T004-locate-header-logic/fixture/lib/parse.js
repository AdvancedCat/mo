// 解析与响应装饰工具（名字低调，其实藏着全站响应行为）
const { randomHex } = require("./rand.js");

/** 给任意响应对象补齐标准响应头：每个请求一个 X-Request-Id，副本（如缓存命中）会复用原 id */
function decorateHeaders(res, req) {
  const headers = { ...(res.headers ?? {}) };
  headers["x-request-id"] = req.__requestId ?? randomHex(8);
  return { ...res, headers };
}

module.exports = { decorateHeaders };
