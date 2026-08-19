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
  return items.find((item) => item.id === id);
}
