// 文本工具
function truncate(s, n) {
  return s.length <= n ? s : s.slice(0, n);
}

function ellipsize(s, n) {
  return s.length <= n ? s : `${s.slice(0, Math.max(0, n - 1))}…`;
}

module.exports = { truncate, ellipsize };
