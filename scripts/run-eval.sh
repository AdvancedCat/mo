#!/usr/bin/env bash
# mini-eval runner：跑 docs/eval/tasks/ 下的任务集，产出通过率与 trace 索引。
#
# 用法：
#   MO_API_KEY=... bash scripts/run-eval.sh            # 跑全部任务（standard，默认）
#   MO_API_KEY=... MO_PRESET=minimal bash scripts/run-eval.sh T001-*/  T005-*/  # 指定 preset 跑指定任务
#
# 每个任务的流程：复制 fixture 到临时工作目录 → 在其中以 --yes 模式跑 mo
# （task.md 原文作为指令，wall-clock 超时 10 分钟）→ 在工作目录跑 verify.sh。
# trace 落在 <repo>/traces/eval-<日期>-<任务id>.jsonl（gitignored，索引进 docs/eval/runs/）。
# MO_PRESET 透传为 --preset（M4：形态是评估的自变量之一，须显式记录在 runs 笔记里）。
set -u

MO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TASKS_ROOT="$MO_ROOT/docs/eval/tasks"
TRACES_DIR="$MO_ROOT/traces"
TASK_TIMEOUT_SECS="${MO_EVAL_TIMEOUT_SECS:-600}"
# MO_API_KEY 缺省时从仓库根 .env 读取（与 cli 的 loadDotEnv 同源同格式）
if [ -z "${MO_API_KEY:-}" ] && [ -f "$MO_ROOT/.env" ]; then
  set -a; . "$MO_ROOT/.env"; set +a
fi
: "${MO_API_KEY:?需要设置 MO_API_KEY（环境变量，或在仓库根 .env 写入 MO_API_KEY=...）}"

mkdir -p "$TRACES_DIR"
STAMP="$(date +%Y%m%d-%H%M%S)"

if [ $# -gt 0 ]; then
  TASK_DIRS=()
  for arg in "$@"; do TASK_DIRS+=("$TASKS_ROOT/$arg"); done
else
  TASK_DIRS=("$TASKS_ROOT"/T*/)
fi

declare -a SUMMARY
PASS=0; FAIL=0

for task_dir in "${TASK_DIRS[@]}"; do
  task_id="$(basename "$task_dir")"
  work="$(mktemp -d "/tmp/mo-eval-${task_id}.XXXX")"
  cp -R "$task_dir/fixture/." "$work/"
  cp "$task_dir/verify.sh" "$work/"
  trace="$TRACES_DIR/eval-${STAMP}-${task_id}.jsonl"

  echo "── $task_id ─ $(date +%H:%M:%S)"
  start=$(date +%s)
  (
    cd "$work" &&
    exec npx tsx "$MO_ROOT/src/cli.ts" --yes ${MO_PRESET:+--preset "$MO_PRESET"} \
      --trace "$trace" \
      -p "$(cat "$task_dir/task.md")"
  ) >"$work/mo-run.log" 2>&1 &
  mo_pid=$!
  ( sleep "$TASK_TIMEOUT_SECS" && kill -INT "$mo_pid" 2>/dev/null && sleep 5 && kill -9 "$mo_pid" 2>/dev/null ) &
  watchdog=$!
  wait "$mo_pid" 2>/dev/null
  { kill "$watchdog" 2>/dev/null && wait "$watchdog" 2>/dev/null; }
  elapsed=$(( $(date +%s) - start ))

  if bash "$work/verify.sh" >"$work/verify.log" 2>&1; then
    verdict="PASS"; PASS=$((PASS + 1))
  else
    verdict="FAIL"; FAIL=$((FAIL + 1))
  fi

  # 从 trace 提取 token 消耗与工具调用数（trace 缺失时给 0）
  stats="$(python3 - "$trace" <<'PY'
import json, sys
inp = outp = calls = 0
try:
    for line in open(sys.argv[1]):
        ev = json.loads(line)
        if ev["type"] == "assistant/message":
            u = ev["data"].get("usage", {})
            inp += u.get("inputTokens", 0); outp += u.get("outputTokens", 0)
        elif ev["type"] == "tool/result":
            calls += 1
except FileNotFoundError:
    pass
print(f"{inp}\t{outp}\t{calls}")
PY
)"
  IFS=$'\t' read -r tin tout tcall <<<"$stats"
  tail -3 "$work/mo-run.log" | sed 's/^/    │ /'
  SUMMARY+=("$task_id|$verdict|${elapsed}s|in=${tin} out=${tout} calls=${tcall}|$trace")
  echo "    └─ $verdict (${elapsed}s, in=${tin} out=${tout} calls=${tcall})"
  # 保留失败任务的现场便于排查；成功的不留（trace 已存档）
  if [ "$verdict" = "FAIL" ]; then
    echo "    （现场保留：${work}）"
  else
    rm -rf "$work"
  fi
done

echo
echo "═══ 结果：$PASS/$((PASS + FAIL)) 通过 ═══"
echo "任务 | 结果 | 耗时 | tokens | trace"
for row in "${SUMMARY[@]}"; do
  echo "${row//|/ | }"
done
