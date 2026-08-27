#!/usr/bin/env bash
# T015 参考解：map 出 promise 列表 + Promise.all 结算（事件顺序不变）
set -e
python3 - <<'PY'
import pathlib
p = pathlib.Path("lib/pool.js")
s = p.read_text()
s = s.replace(
    """    tasks.forEach(async (task) => {
      try {
        await sleep(task.sleepMs);
        summary.ok.push(task.id);
        this.emit("done", { id: task.id });
      } catch (err) {
        summary.failed.push(task.id);
        this.emit("fail", { id: task.id, error: String(err) });
      }
    });
    return summary;""",
    """    const runners = tasks.map(async (task) => {
      try {
        await sleep(task.sleepMs);
        summary.ok.push(task.id);
        this.emit("done", { id: task.id });
      } catch (err) {
        summary.failed.push(task.id);
        this.emit("fail", { id: task.id, error: String(err) });
      }
    });
    await Promise.all(runners);
    return summary;""",
)
s = s.replace(
    "  // sleep 可注入（测试用受控时钟）。当前实现：启动后立即结算 summary——没等任何任务\n",
    "  // sleep 可注入（测试用受控时钟）；全部任务终态后才结算 summary\n",
)
p.write_text(s)
PY
