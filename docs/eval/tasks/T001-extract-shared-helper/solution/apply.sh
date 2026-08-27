#!/usr/bin/env bash
# T001 参考解：formatCents 抽到 lib/format.js，两处改引入并保留各自 re-export
set -e
mkdir -p lib
cat > lib/format.js <<'EOF'
// 金额格式化（共享）
function formatCents(cents) {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

module.exports = { formatCents };
EOF
cat > lib/prices.js <<'EOF'
// 价格相关工具
const { formatCents } = require("./format.js");

function priceLine(item) {
  return `${item.name}: ${formatCents(item.cents)}`;
}

module.exports = { priceLine, formatCents };
EOF
cat > lib/invoice.js <<'EOF'
// 账单相关工具
const { formatCents } = require("./format.js");

function invoiceTotal(lines) {
  const sum = lines.reduce((acc, line) => acc + line.cents, 0);
  return formatCents(sum);
}

module.exports = { invoiceTotal, formatCents };
EOF
