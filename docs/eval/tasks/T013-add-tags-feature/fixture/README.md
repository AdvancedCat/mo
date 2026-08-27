# tasker

任务清单小工具。

## 用法

```bash
node src/cli-run.js add 买牛奶          # 添加任务 → added: #1 买牛奶
node src/cli-run.js done 1             # 完成任务 → done: #1
node src/cli-run.js list               # 列出全部
node src/cli-run.js search 牛          # 按文本搜索
node src/cli-run.js open               # 只看未完成
```

数据文件由 `TASKER_FILE` 环境变量指定（缺省 `./tasks.json`）。
