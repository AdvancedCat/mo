// 价格相关工具
function formatCents(cents) {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

function priceLine(item) {
  return `${item.name}: ${formatCents(item.cents)}`;
}

module.exports = { priceLine, formatCents };
