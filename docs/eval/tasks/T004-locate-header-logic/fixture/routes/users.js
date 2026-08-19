const { decorateHeaders } = require("../lib/parse.js");

const USERS = [{ id: 1, name: "ada" }, { id: 2, name: "linus" }];

function usersRouter(req) {
  const base = { status: 200, body: JSON.stringify(USERS) };
  // 出口统一在这里装饰响应头
  return decorateHeaders(base, req);
}

module.exports = { usersRouter };
