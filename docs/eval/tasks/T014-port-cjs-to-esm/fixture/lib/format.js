// 结果格式化：去掉多余的尾零
function formatResult(value, unit) {
  return `${Number(value.toFixed(4))} ${unit}`;
}

module.exports = { formatResult };
