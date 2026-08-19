// 订单摘要（依赖 cart.js）
const { cartTotal } = require("./cart.js");

function summary(items) {
  const { total, count } = cartTotal(items);
  return `${count} items, total ${total}`;
}

module.exports = { summary };
