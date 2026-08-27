// 存储：内存固定数据（只读演示仓库）
const ALL = [
  { name: "docs", path: "/var//docs", size: 2048 },
  { name: "media", path: "/var/media/", size: 1048576 },
];

function loadAll() {
  return ALL;
}

function saveOne() {
  throw new Error("not supported");
}

module.exports = { loadAll, saveOne };
