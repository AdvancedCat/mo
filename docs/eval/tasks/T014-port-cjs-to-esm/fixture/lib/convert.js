// 单位换算：数值 × 因子（同族内 from → to）
function convert(value, from, to, defs) {
  if (!(from in defs) || !(to in defs)) {
    throw new Error(`unknown unit: ${from}→${to}`);
  }
  return (value * defs[from]) / defs[to];
}

module.exports = { convert };
