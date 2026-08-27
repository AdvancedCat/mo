// pipeline：串行执行命名步骤（前一步输出是后一步输入）
export async function run(steps, input) {
  let value = input;
  for (const step of steps) {
    value = await step.fn(value);
  }
  return value;
}
