const { decorateHeaders } = require("../lib/parse.js");

function ordersRouter(req) {
  const base = { status: 200, body: JSON.stringify({ orders: [] }) };
  return decorateHeaders(base, req);
}

module.exports = { ordersRouter };
