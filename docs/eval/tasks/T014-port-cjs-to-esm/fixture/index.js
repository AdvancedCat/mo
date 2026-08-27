// units 库入口（CommonJS）
const { loadDefs } = require("./lib/registry.js");
const { convert } = require("./lib/convert.js");
const { formatResult } = require("./lib/format.js");

function convertUnit(value, from, to) {
  const defs = loadDefs();
  for (const family of Object.values(defs)) {
    if (from in family && to in family) {
      const converted = convert(value, from, to, family);
      return { value: converted, text: formatResult(converted, to) };
    }
  }
  throw new Error(`unknown unit pair: ${from}→${to}`);
}

module.exports = { convertUnit, loadDefs };
