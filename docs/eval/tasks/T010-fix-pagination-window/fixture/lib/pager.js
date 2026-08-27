// 分页工具
// paginate：返回第 page 页（1 起）的窗口切片与总页数
function paginate(items, page, size) {
  const totalPages = Math.floor(items.length / size);
  const start = page * size;
  return {
    items: items.slice(start, start + size),
    totalPages,
    page,
  };
}

module.exports = { paginate };
