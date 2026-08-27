// 内存存储：Promise 风格（get/set/del），进程内有效
const map = new Map();

async function get(key) {
  return map.has(key) ? map.get(key) : undefined;
}

async function set(key, value) {
  map.set(key, value);
}

async function del(key) {
  map.delete(key);
}

module.exports = { get, set, del };
