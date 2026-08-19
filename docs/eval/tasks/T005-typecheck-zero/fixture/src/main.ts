// 汇总入口
import { findById } from "./store.js";
import { labelFor } from "./labels.js";

export function restockReport(id: number, add: number): string {
  const item = findById(id);
  const total: string = item.stock + add;
  return `${labelFor(String(id))} -> 新库存 ${total}`;
}
