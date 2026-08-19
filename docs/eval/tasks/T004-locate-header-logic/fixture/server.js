// 入口：组装中间件链与路由
const { compose } = require("./lib/chain.js");
const { logLine } = require("./middleware/logger.js");
const { withCache } = require("./middleware/cache.js");
const { usersRouter } = require("./routes/users.js");
const { ordersRouter } = require("./routes/orders.js");

function createServer() {
  const pipeline = compose([logLine, withCache]);
  const routes = { "/users": usersRouter, "/orders": ordersRouter };
  return {
    handle(req) {
      const handler = routes[req.path] ?? notFound;
      return pipeline(req, handler);
    },
  };
}

function notFound(req) {
  return { status: 404, body: "not found" };
}

module.exports = { createServer };
