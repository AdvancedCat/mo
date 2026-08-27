#!/usr/bin/env bash
# T017 参考解：迷你 schema 校验 + 三个 API 入口接入
set -e
cat > src/validation.js <<'EOF'
// 迷你 schema 校验：{field: {type, required?, min?, max?, maxLength?, enum?}}
export class ValidationError extends Error {
  constructor(field, reason) {
    super(`${field}: ${reason}`);
    this.name = "ValidationError";
    this.field = field;
    this.reason = reason;
  }
}

export function validate(schema, input) {
  for (const [field, rule] of Object.entries(schema)) {
    const value = input?.[field];
    if (value === undefined || value === null) {
      if (rule.required) throw new ValidationError(field, "required");
      continue;
    }
    if (rule.type === "string") {
      if (typeof value !== "string") throw new ValidationError(field, "expected string");
      if (rule.required && value.length === 0) throw new ValidationError(field, "required");
      if (rule.maxLength !== undefined && value.length > rule.maxLength) throw new ValidationError(field, "too long");
      if (rule.enum !== undefined && !rule.enum.includes(value)) throw new ValidationError(field, "not in enum");
    } else if (rule.type === "int") {
      if (!Number.isInteger(value)) throw new ValidationError(field, "expected int");
      if (rule.min !== undefined && value < rule.min) throw new ValidationError(field, "too small");
      if (rule.max !== undefined && value > rule.max) throw new ValidationError(field, "too large");
    }
  }
  return input;
}
EOF
cat > src/api.js <<'EOF'
// API 层：三个入口，入参先过 validate
import { insert, find, update } from "./orders.js";
import { validate } from "./validation.js";

const CREATE_SCHEMA = {
  sku: { type: "string", required: true },
  quantity: { type: "int", required: true, min: 1, max: 999 },
  note: { type: "string", maxLength: 200 },
};
const STATUS_ENUM = ["created", "paid", "shipped", "done"];

export function createOrder(input) {
  validate(CREATE_SCHEMA, input);
  return insert({
    sku: input.sku,
    quantity: input.quantity,
    note: input.note ?? "",
    status: "created",
  });
}

export function updateStatus(id, status) {
  validate({ id: { type: "string", required: true }, status: { type: "string", required: true, enum: STATUS_ENUM } }, { id, status });
  const order = update(id, { status });
  if (!order) throw new Error(`no such order: ${id}`);
  return order;
}

export function getOrder(id) {
  validate({ id: { type: "string", required: true } }, { id });
  const order = find(id);
  if (!order) throw new Error(`no such order: ${id}`);
  return order;
}
EOF
