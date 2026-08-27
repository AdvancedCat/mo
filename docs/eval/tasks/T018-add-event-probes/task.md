这个 pipeline 库（src/pipeline.js 的 `run(steps, input)` 串行执行步骤）目前没有任何观测手段，出了问题只能瞎猜。请加一层**可选事件探针**：

1. `run(steps, input, opts)` 增加第三个可选参数 `opts`：
   - `opts.probes`：三个可选回调——`onStepStart(stepName, stepInput)`、`onStepEnd(stepName, stepOutput, elapsedMs)`、`onPipelineEnd(totalMs)`；
   - `opts.clock`：时钟函数（缺省用真实高精度计时）；elapsedMs / totalMs 都从它推导（首末两次调用之差）。测试会注入假时钟，不得在实现里直接用 Date.now / performance.now；
2. 不传 opts（或 probes 为空）时行为与现在**完全一致**（现有测试是快照）；
3. 步骤抛错时探针行为：该步的 onStepStart 已发、onStepEnd 不发，错误原样抛出（不吞不改），onPipelineEnd 仍要发出（totalMs 照算）；
4. README.md 补一节「观测」说明三个探针的用法。

新行为验收测试在 test/probes.test.js（当前是红的）。不要修改 test/ 目录下的任何文件。
