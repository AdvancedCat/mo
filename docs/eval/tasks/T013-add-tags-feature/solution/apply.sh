#!/usr/bin/env bash
# T013 参考解：tags 特性横跨 model / filter / cli / README 四层
set -e
python3 - <<'PY'
import pathlib

# model.js：addTask 支持 tags；新增 tagTask
p = pathlib.Path("src/model.js")
s = p.read_text()
s = s.replace(
    """function addTask(tasks, text) {
  const id = tasks.length === 0 ? 1 : Math.max(...tasks.map((t) => t.id)) + 1;
  const task = { id, text, done: false };
  return [...tasks, task];
}""",
    """function addTask(tasks, text, tags = []) {
  const id = tasks.length === 0 ? 1 : Math.max(...tasks.map((t) => t.id)) + 1;
  const task = { id, text, done: false, tags: [...tags] };
  return [...tasks, task];
}

function tagTask(tasks, id, tag) {
  const found = tasks.some((t) => t.id === id);
  if (!found) throw new Error(`no such task: ${id}`);
  return tasks.map((t) =>
    t.id === id && !t.tags.includes(tag) ? { ...t, tags: [...t.tags, tag] } : t,
  );
}""",
)
s = s.replace(
    "module.exports = { addTask, completeTask };",
    "module.exports = { addTask, completeTask, tagTask };",
)
p.write_text(s)

# filter.js：新增 byTag
p = pathlib.Path("src/filter.js")
s = p.read_text()
s += """
function byTag(tasks, tag) {
  return tasks.filter((t) => (t.tags ?? []).includes(tag));
}
"""
s = s.replace(
    "module.exports = { byStatus, byText };",
    "module.exports = { byStatus, byText, byTag };",
)
p.write_text(s)

# cli.js：tag 子命令 + list --tag 过滤
p = pathlib.Path("src/cli.js")
s = p.read_text()
s = s.replace(
    'const { addTask, completeTask } = require("./model.js");',
    'const { addTask, completeTask, tagTask } = require("./model.js");',
)
s = s.replace(
    'const { byStatus, byText } = require("./filter.js");',
    'const { byStatus, byText, byTag } = require("./filter.js");',
)
s = s.replace(
    """  if (cmd === "list") {
    return renderList(store.load());
  }""",
    """  if (cmd === "list") {
    const tagArg = rest.find((a) => a.startsWith("--tag="));
    const tasks = store.load();
    return renderList(tagArg ? byTag(tasks, tagArg.slice("--tag=".length)) : tasks);
  }
  if (cmd === "tag") {
    const tasks = store.load();
    const [id, tag] = rest;
    const updated = tagTask(tasks, Number(id), tag);
    store.save(updated);
    return `tagged: #${id} ${tag}`;
  }""",
)
p.write_text(s)
PY
# README：补标签段
cat >> README.md <<'EOF'

## 标签

```bash
node src/cli-run.js tag 1 urgent        # 给 #1 加标签 → tagged: #1 urgent
node src/cli-run.js list --tag=urgent   # 按标签过滤
```

标签在添加任务时也可直接带上（`addTask(tasks, text, tags)`，默认空数组）。
EOF
