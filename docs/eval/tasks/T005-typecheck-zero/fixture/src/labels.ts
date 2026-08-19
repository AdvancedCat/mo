// 标签生成
import { findById } from "./store.js";

export function labelFor(id: string): string {
  // findById 期待 number，这里传了 string
  const item = findById(id);
  return `#${item.id} ${item.name}`;
}
