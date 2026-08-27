#!/usr/bin/env bash
# T018 参考解：可选探针 + 注入时钟（缺省真实高精度计时；不传 opts 行为不变）
set -e
cat > src/pipeline.js <<'EOF'
// pipeline：串行执行命名步骤（前一步输出是后一步输入）；可选探针观测
const defaultClock = () => {
  const t0 = process.hrtime.bigint();
  return () => Number(process.hrtime.bigint() - t0) / 1e6; // 相对毫秒
};

export async function run(steps, input, opts = {}) {
  const probes = opts.probes ?? {};
  const clock = opts.clock ?? defaultClock();
  const t0 = clock();
  let value = input;
  for (const step of steps) {
    probes.onStepStart?.(step.name, value);
    try {
      const stepStart = clock();
      value = await step.fn(value);
      probes.onStepEnd?.(step.name, value, clock() - stepStart);
    } catch (err) {
      probes.onPipelineEnd?.(clock() - t0);
      throw err;
    }
  }
  probes.onPipelineEnd?.(clock() - t0);
  return value;
}
EOF
cat >> README.md <<'EOF'

## 观测（探针）

`run` 的第三个参数可注入探针与时钟：

```js
await run(steps, input, {
  clock: () => performance.now(),          // 可选，缺省用真实高精度计时
  probes: {
    onStepStart: (name, stepInput) => {},   // 每步开始
    onStepEnd: (name, output, elapsedMs) => {}, // 每步结束（含耗时）
    onPipelineEnd: (totalMs) => {},         // 全程结束（步骤抛错时也会发出）
  },
});
```

探针全部可选；不传第三个参数时行为与无探针版完全一致。步骤抛错时该步的 `onStepEnd` 不发，错误原样上抛。
EOF
