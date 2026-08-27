#!/usr/bin/env bash
# T002 参考解：report.js 跟上 cartTotal 的新契约（返回分为单位的数字）
set -e
cat > lib/report.js <<'EOF'
// 订单摘要（依赖 cart.js）
const { cartTotal } = require("./cart.js");

function summary(items) {
  const total = cartTotal(items);
  return `${items.length} items, total ${total}`;
}

module.exports = { summary };
EOF
