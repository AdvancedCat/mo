#!/usr/bin/env bash
# T003 参考解：lib/slugs.js 增加 uniqueSlug，index.js 一并导出
set -e
cat > lib/slugs.js <<'EOF'
// slug 工具
function slugify(text) {
  return String(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function uniqueSlug(text, existingSlugs) {
  const base = slugify(text);
  if (!existingSlugs.includes(base)) return base;
  let n = 2;
  while (existingSlugs.includes(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

module.exports = { slugify, uniqueSlug };
EOF
cat > index.js <<'EOF'
// 库入口：对外只暴露这里列出的函数
module.exports = {
  slugify: require("./lib/slugs.js").slugify,
  uniqueSlug: require("./lib/slugs.js").uniqueSlug,
};
EOF
