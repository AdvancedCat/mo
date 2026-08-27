// localStorage 存储：同步风格（get/set/remove），依赖 globalThis.localStorage
function get(key) {
  const raw = storage().getItem(key);
  return raw === null ? undefined : JSON.parse(raw);
}

function set(key, value) {
  storage().setItem(key, JSON.stringify(value));
}

function remove(key) {
  storage().removeItem(key);
}

function storage() {
  const s = globalThis.localStorage;
  if (!s) throw new Error("no localStorage");
  return s;
}

module.exports = { get, set, remove };
