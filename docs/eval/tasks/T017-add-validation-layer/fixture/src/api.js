// API 层：三个入口（暂不校验任何输入）
import { insert, find, update } from "./orders.js";

export function createOrder(input) {
  return insert({
    sku: input.sku,
    quantity: input.quantity,
    note: input.note ?? "",
    status: "created",
  });
}

export function updateStatus(id, status) {
  const order = update(id, { status });
  if (!order) throw new Error(`no such order: ${id}`);
  return order;
}

export function getOrder(id) {
  const order = find(id);
  if (!order) throw new Error(`no such order: ${id}`);
  return order;
}
