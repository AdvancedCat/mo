// 报表：按页渲染清单（消费 pager.paginate）
const { paginate } = require("./pager.js");

function pageReport(items, page, size = 3) {
  const { items: slice, totalPages } = paginate(items, page, size);
  const body = slice.map((x, i) => `  ${(page - 1) * size + i + 1}. ${x}`).join("\n");
  return `第 ${page}/${totalPages} 页\n${body}`;
}

module.exports = { pageReport };
