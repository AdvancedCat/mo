// 请求日志中间件
function logLine(req, next) {
  const started = Date.now();
  const res = next(req);
  console.error(`[req] ${req.method} ${req.path} -> ${res.status} (${Date.now() - started}ms)`);
  return res;
}

module.exports = { logLine };
