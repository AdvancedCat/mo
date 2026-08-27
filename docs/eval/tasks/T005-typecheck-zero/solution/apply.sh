#!/usr/bin/env bash
# T005 参考解：五处类型错误逐一修复（不用 any、不改 tsconfig、不改运行时行为）
set -e
# 1) labels.ts：findById 期待 number，labelFor 的 string id 语义是数字字符串
cat > src/labels.ts <<'EOF'
// 标签生成
import { findById } from "./store.js";

export function labelFor(id: string): string {
  const item = findById(Number(id));
  return `#${item.id} ${item.name}`;
}
EOF
# 2) main.ts：stock + add 是 number，标注写反了
cat > src/main.ts <<'EOF'
// 汇总入口
import { findById } from "./store.js";
import { labelFor } from "./labels.js";

export function restockReport(id: number, add: number): string {
  const item = findById(id);
  const total: number = item.stock + add;
  return `${labelFor(String(id))} -> 新库存 ${total}`;
}
EOF
# 3) ratio.ts：whole 为 0 时返回 null，返回类型如实声明
cat > src/ratio.ts <<'EOF'
// 库存占比
export function stockRatio(part: number, whole: number): number | null {
  if (whole === 0) {
    return null;
  }
  return part / whole;
}
EOF
# 4) reports.ts：toFixed 返回 string；ratio 为 null 时 ??:0 与原 JS 语义一致（null*100 === 0）
cat > src/reports.ts <<'EOF'
// 报表
import { stockRatio } from "./ratio.js";

export function percentLine(part: number, whole: number): string {
  const ratio = stockRatio(part, whole);
  const percentText: string = ((ratio ?? 0) * 100).toFixed(1);
  return `占比 ${percentText}%`;
}
EOF
# 5) store.ts：find 可能返回 undefined，而契约是「必须存在」（找不到时原行为就是当场炸），
#    非空断言保持运行时行为逐位一致（undefined 仍会在解构处抛 TypeError）
cat > src/store.ts <<'EOF'
// 库存存取
export interface Item {
  id: number;
  name: string;
  stock: number;
}

const items: Item[] = [
  { id: 1, name: "screwdriver", stock: 12 },
  { id: 2, name: "wrench", stock: 4 },
];

export function findById(id: number): Item {
  return items.find((item) => item.id === id)!;
}
EOF
