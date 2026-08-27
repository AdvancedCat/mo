// 订单存储：内存 Map（id 自动分配）
const orders = new Map();
let seq = 1000;

export function insert(order) {
  const id = `O-${seq++}`;
  orders.set(id, { ...order, id, createdAt: "2026-01-01" });
  return orders.get(id);
}

export function find(id) {
  return orders.get(id);
}

export function update(id, patch) {
  const o = orders.get(id);
  if (!o) return undefined;
  Object.assign(o, patch);
  return o;
}
