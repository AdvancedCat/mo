#!/usr/bin/env bash
# T010 参考解：窗口起点 off-by-one（page 从 1 起，应 (page-1)*size）+ 总页数 floor→ceil
set -e
cat > lib/pager.js <<'EOF'
// 分页工具
// paginate：返回第 page 页（1 起）的窗口切片与总页数
function paginate(items, page, size) {
  const totalPages = Math.ceil(items.length / size);
  const start = (page - 1) * size;
  return {
    items: items.slice(start, start + size),
    totalPages,
    page,
  };
}

module.exports = { paginate };
EOF
