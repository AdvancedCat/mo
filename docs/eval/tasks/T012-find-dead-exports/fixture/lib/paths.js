// 路径工具
function normalize(p) {
  return p.replace(/\/+/g, "/");
}

function joinWithSlash(a, b) {
  return `${a.replace(/\/$/, "")}/${b.replace(/^\//, "")}`;
}

module.exports = { normalize, joinWithSlash };
