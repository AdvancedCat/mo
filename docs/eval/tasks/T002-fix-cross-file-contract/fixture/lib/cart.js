// 购物车合计（注意：返回值是「分」为单位的数字）
function cartTotal(items) {
  return items.reduce((sum, item) => sum + item.cents, 0);
}

module.exports = { cartTotal };
