#!/usr/bin/env bash
# eval runner v2（M6）：跑 docs/eval/tasks/ 下的任务集，产出通过率 + 结构化 run JSON。
#
# 用法：
#   MO_API_KEY=... bash scripts/run-eval.sh                          # full 全集，串行
#   MO_API_KEY=... bash scripts/run-eval.sh -t fast -j 4 --label before   # fast 子集 4 并行（30 分钟对比口径）
#   MO_API_KEY=... MO_PRESET=minimal bash scripts/run-eval.sh T001-extract-shared-helper  # 指定任务（传完整目录名——zsh 下 glob 传参不展开，见 M5 run 记录）
#
# 产出：
#   docs/eval/runs/<stamp>-<label>.json   结构化结果（compare-runs.mjs 的输入；traces 不进 git，路径以仓库相对路径记在 JSON——开源口径，不落本机绝对路径）
#   控制台汇总表；失败任务保留 /tmp 现场（路径在 JSON 与汇总里）
#
# 任务元数据 task.json（M6，可选，缺省 fast/host）：
#   tier: fast|slow（-t fast 只跑 fast——30 分钟对比口径；-t full 全集）
#   runner: host|docker（docker 走 run-eval-docker.sh，容器内跑 mo + run-tests.sh）
# 指标提取单一实现：scripts/eval-metrics.py（本脚本与 compare 共用，验证三律 3）。
# bash 3.2 兼容（无 wait -n/关联数组）：并行用 jobs 计数轮询限流。
set -u

MO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TASKS_ROOT="$MO_ROOT/docs/eval/tasks"
RUNS_DIR="$MO_ROOT/docs/eval/runs"
TRACES_DIR="$MO_ROOT/traces"
TASK_TIMEOUT_SECS="${MO_EVAL_TIMEOUT_SECS:-600}"
TIER="full"
JOBS=1
LABEL=""

# ── 参数解析：-t fast|full / -j N / --label xxx；位置参数 = 任务目录名 ──
POS=()
while [ $# -gt 0 ]; do
  case "$1" in
    -t) TIER="$2"; shift 2 ;;
    -j) JOBS="$2"; shift 2 ;;
    --label) LABEL="$2"; shift 2 ;;
    -*) echo "未知参数：$1" >&2; exit 2 ;;
    *) POS+=("$1"); shift ;;
  esac
done
case "$TIER" in fast|full) ;; *) echo "-t 需要 fast|full" >&2; exit 2 ;; esac
case "$JOBS" in ''|*[!0-9]*|0) echo "-j 需要正整数" >&2; exit 2 ;; esac

# MO_API_KEY 缺省时从仓库根 .env 读取（与 cli 的 loadDotEnv 同源同格式）
if [ -z "${MO_API_KEY:-}" ] && [ -f "$MO_ROOT/.env" ]; then
  set -a; . "$MO_ROOT/.env"; set +a
fi
: "${MO_API_KEY:?需要设置 MO_API_KEY（环境变量，或在仓库根 .env 写入 MO_API_KEY=...）}"

mkdir -p "$TRACES_DIR" "$RUNS_DIR"
STAMP="$(date +%Y%m%d-%H%M%S)"

# ── 任务选择：位置参数（显式）> tier 过滤 ──
# 注意 task.json 缺失 = fast/host（老任务与最简任务的缺省口径）
TASK_DIRS=()
if [ "${#POS[@]}" -gt 0 ]; then
  for arg in "${POS[@]}"; do
    [ -d "$TASKS_ROOT/$arg" ] || { echo "任务目录不存在：$arg" >&2; exit 2; }
    TASK_DIRS+=("$TASKS_ROOT/$arg")
  done
else
  for d in "$TASKS_ROOT"/T*/; do   # T*/ 已覆盖 TB*/（TB 也是 T 开头）
    [ -d "$d" ] || continue
    [ "$TIER" = "full" ] && { TASK_DIRS+=("$d"); continue; }
    tier="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("tier","fast"))' "$d/task.json" 2>/dev/null || echo fast)"
    [ "$tier" = "fast" ] && TASK_DIRS+=("$d")
  done
fi
[ "${#TASK_DIRS[@]}" -gt 0 ] || { echo "没有匹配的任务（tier=${TIER}）" >&2; exit 2; }

echo "mo eval · tier=$TIER · 任务数=${#TASK_DIRS[@]} · 并行=$JOBS · preset=${MO_PRESET:-standard}"

# ── 单任务执行（在调用方 fork 的子 shell 里跑；结果追加写 TSV：id \t verdict \t elapsed \t metrics \t session \t trace \t work）──
RESULTS_TSV="$(mktemp -t mo-eval-results)"
trap 'rm -f "$RESULTS_TSV"' EXIT

run_one_task() {
  local task_dir="$1"
  local task_id runner timeout
  task_id="$(basename "$task_dir")"
  runner="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("runner","host"))' "$task_dir/task.json" 2>/dev/null || echo host)"
  # docker 任务默认给更长的墙钟（容器内装依赖 + 跑测试）；可用 MO_EVAL_TIMEOUT_SECS_DOCKER 覆盖
  timeout="$TASK_TIMEOUT_SECS"
  [ "$runner" = "docker" ] && timeout="${MO_EVAL_TIMEOUT_SECS_DOCKER:-900}"
  local trace="$TRACES_DIR/eval-${STAMP}-${task_id}.jsonl"
  local start elapsed verdict work stats metrics session
  start=$(date +%s)
  work="$(mktemp -d "/tmp/mo-eval-${task_id}.XXXX")"

  if [ "$runner" = "docker" ]; then
    if [ -f "$MO_ROOT/scripts/run-eval-docker.sh" ]; then
      # docker 任务：容器内跑 mo + verify；脚本退出码写入 verify.exit（verdict 判定读它）
      if bash "$MO_ROOT/scripts/run-eval-docker.sh" full "$task_dir" "$trace" "$timeout" >"$work/mo-run.log" 2>&1; then
        echo 0 >"$work/verify.exit"
      else
        echo 1 >"$work/verify.exit"
      fi
    else
      echo "run-eval-docker.sh 未接入（M6 ③），跳过 $task_id" >"$work/mo-run.log"
    fi
  else
    # host 任务：fixture 复制到临时目录 → 其中以 --yes 跑 mo（task.md 原文为指令）→ verify
    cp -R "$task_dir/fixture/." "$work/"
    cp "$task_dir/verify.sh" "$work/"
    (
      cd "$work" &&
      exec npx tsx "$MO_ROOT/src/cli.ts" --yes ${MO_PRESET:+--preset "$MO_PRESET"} \
        --trace "$trace" \
        -p "$(cat "$task_dir/task.md")"
    ) >"$work/mo-run.log" 2>&1 &
    local mo_pid=$!
    ( sleep "$timeout" && kill -INT "$mo_pid" 2>/dev/null && sleep 5 && kill -9 "$mo_pid" 2>/dev/null ) &
    local watchdog=$!
    wait "$mo_pid" 2>/dev/null
    { kill "$watchdog" 2>/dev/null && wait "$watchdog" 2>/dev/null; }
  fi
  elapsed=$(( $(date +%s) - start ))

  # 验收器必须用任务目录的洁净副本执行：verify.sh 位于 agent 可写的工作区内，
  # 会话期间被改写（有意绕过或幻觉性破坏）不应影响验收——与 lint 两端验收的语义对齐
  if [ "$runner" != "docker" ]; then
    cp "$task_dir/verify.sh" "$work/verify.sh"
  fi

  if [ "$runner" = "docker" ]; then
    if [ ! -f "$MO_ROOT/scripts/run-eval-docker.sh" ]; then
      verdict="SKIP"
    elif [ -f "$work/verify.exit" ] && [ "$(cat "$work/verify.exit")" = "0" ]; then
      verdict="PASS"
    else
      verdict="FAIL"
    fi
  elif bash "$work/verify.sh" >"$work/verify.log" 2>&1; then
    verdict="PASS"
  else
    verdict="FAIL"
  fi

  # 指标提取（单一实现）；trace 缺失/半行 → 0（eval-metrics.py 内部容错）
  stats="$(python3 "$MO_ROOT/scripts/eval-metrics.py" "$trace" 2>/dev/null || echo '{}')"
  metrics="$(printf '%s' "$stats" | python3 -c 'import json,sys; print(json.dumps(json.load(sys.stdin).get("metrics",{})))' 2>/dev/null || echo '{}')"
  session="$(printf '%s' "$stats" | python3 -c 'import json,sys; print(json.dumps(json.load(sys.stdin).get("session",{})))' 2>/dev/null || echo '{}')"

  # 失败保留现场（trace 已存档；PASS/SKIP 不留）
  local keep=""
  if [ "$verdict" = "FAIL" ]; then
    keep="$work"
    echo "[$task_id] FAIL 现场保留：${work}（mo-run.log / verify.log）"
  else
    rm -rf "$work"
  fi

  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$task_id" "$verdict" "$elapsed" "$metrics" "$session" "$trace" "$keep" >>"$RESULTS_TSV"
  echo "[$(date +%H:%M:%S)] $task_id ─ $verdict (${elapsed}s)"
}

# ── 调度：-j 1 串行；>1 用 jobs 计数轮询限流（bash 3.2 无 wait -n）──
RUN_START=$(date +%s)
for task_dir in "${TASK_DIRS[@]}"; do
  if [ "$JOBS" -gt 1 ]; then
    while [ "$(jobs -p | wc -l | tr -d ' ')" -ge "$JOBS" ]; do sleep 1; done
    run_one_task "$task_dir" &
  else
    run_one_task "$task_dir"
  fi
done
wait
WALL=$(( $(date +%s) - RUN_START ))

# ── run JSON 落盘（结构化事实源；runs/*.md 仍是人写结论）──
RUN_JSON="$RUNS_DIR/${STAMP}${LABEL:+-$LABEL}.json"
python3 - "$RESULTS_TSV" "$RUN_JSON" "$STAMP" "$TIER" "$LABEL" "$WALL" "$JOBS" \
  "${MO_PRESET:-standard}" "${MO_MODEL:-glm-5.3}" "$MO_ROOT" <<'PY'
import json, os, subprocess, sys, datetime

tsv_path, out_path, stamp, tier, label, wall, jobs, preset, model, mo_root = sys.argv[1:11]
env = {
    "commit": subprocess.run(["git", "rev-parse", "--short", "HEAD"], capture_output=True, text=True).stdout.strip(),
    "branch": subprocess.run(["git", "rev-parse", "--abbrev-ref", "HEAD"], capture_output=True, text=True).stdout.strip(),
    "dirty": bool(subprocess.run(["git", "status", "--porcelain"], capture_output=True).stdout.strip()),
    "node": subprocess.run(["node", "--version"], capture_output=True, text=True).stdout.strip(),
    "model": model,       # 启动口径；实际值以 per-task session（trace 的 session/start）为准
    "preset": preset,
    "flags": "--yes",
}
totals = {"pass": 0, "fail": 0, "skip": 0, "tokensIn": 0, "tokensOut": 0, "calls": 0, "userDecisions": 0, "compactions": 0}
tasks = []
for line in open(tsv_path, encoding="utf-8"):
    parts = line.rstrip("\n").split("\t")
    if len(parts) != 7:
        continue
    tid, verdict, elapsed, metrics_s, session_s, trace, keep = parts
    metrics = json.loads(metrics_s or "{}")
    session = json.loads(session_s or "{}")
    tasks.append({
        "id": tid, "verdict": verdict, "elapsedSecs": int(elapsed),
        "metrics": metrics, "session": session,
        "trace": os.path.relpath(trace, mo_root), "workDir": keep or None,
    })
    key = verdict.lower()
    totals[key if key in ("pass", "fail", "skip") else "fail"] += 1
    for k in ("tokensIn", "tokensOut", "calls", "userDecisions", "compactions"):
        totals[k] += metrics.get(k, 0)

run = {
    "schema": "mo-eval-run/1",
    "stamp": stamp,
    "date": datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
    "label": label or None,
    "environment": {**env, "tier": tier, "jobs": int(jobs)},
    "totals": {**totals, "total": len(tasks), "wallSecs": int(wall)},
    "tasks": tasks,
}
with open(out_path, "w", encoding="utf-8") as f:
    json.dump(run, f, ensure_ascii=False, indent=2)
print(out_path)
PY

# ── 控制台汇总（人读；机器读 run JSON）──
P=$(grep -c $'\tPASS\t' "$RESULTS_TSV" || true); F=$(grep -c $'\tFAIL\t' "$RESULTS_TSV" || true); S=$(grep -c $'\tSKIP\t' "$RESULTS_TSV" || true)
echo
echo "═══ 结果：$P/$((P + F)) 通过（SKIP ${S}）· 墙钟 ${WALL}s ═══"
awk -F'\t' '{printf "%-36s %-5s %6ss  %s\n", $1, $2, $3, $6}' "$RESULTS_TSV"
echo "run JSON：${RUN_JSON}（compare：node scripts/compare-runs.mjs <a.json> <b.json>）"
