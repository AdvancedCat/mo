// 账单相关工具
function formatCents(cents) {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

function invoiceTotal(lines) {
  const sum = lines.reduce((acc, line) => acc + line.cents, 0);
  return formatCents(sum);
}

module.exports = { invoiceTotal, formatCents };
