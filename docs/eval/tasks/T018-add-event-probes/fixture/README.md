# pipeline

串行步骤执行器：`run(steps, input)`。

```js
import { run } from "./src/pipeline.js";

const result = await run(
  [
    { name: "trim", fn: (s) => s.trim() },
    { name: "upper", fn: (s) => s.toUpperCase() },
  ],
  "  hello  ",
);
// → "HELLO"
```

步骤按顺序执行，前一步的输出是后一步的输入；任一步抛错则整个 run 拒绝（错误原样上抛）。
