#!/usr/bin/env bash
# 任务两端验收（M6）：每个任务的 verify.sh 必须「不恒真、也不过严」。
#
# 用法：bash scripts/lint-tasks.sh [任务目录名...]    # 无参数 = 全部任务
#
# 对每个 host 任务做三件事（不调 API、不跑 mo，秒级）：
#   1. task.json 元数据合法（tier/runner/added/difficulty）
#   2. 空解必须 FAIL：原样 fixture 上跑 verify.sh → 非零退出
#      （防恒真——verify 恒过的任务会静默抬高通过率，是评估数据里最危险的洞）
#   3. 参考解必须 PASS：fixture + solution/apply.sh 后跑 verify.sh → 零退出
#      （防验收过严或 fixture 损坏——agent 做对了也过不了的任务同样是坏考卷）
# docker 任务（M6 ③ 接入后）：本脚本跳过两端验证并提示（环境验证随 docker build smoke 走）。
#
# solution/apply.sh 约定：在「已复制 fixture 与 verify.sh 的工作目录」内以 bash 执行，
# 可任意修改该目录内文件，把仓库改到可通过 verify 的状态。
set -u

MO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TASKS_ROOT="$MO_ROOT/docs/eval/tasks"

if [ $# -gt 0 ]; then
  DIRS=(); for arg in "$@"; do DIRS+=("$TASKS_ROOT/$arg"); done
else
  DIRS=("$TASKS_ROOT"/T*/)   # T*/ 已覆盖 TB*/（TB 也是 T 开头），无需再列一遍
fi

PASS=0; FAIL=0
for d in "${DIRS[@]}"; do
  [ -d "$d" ] || continue
  id="$(basename "$d")"
  problems=""

  # 1) task.json 元数据
  meta="$(python3 - "$d/task.json" <<'PY'
import json, sys
try:
    j = json.load(open(sys.argv[1]))
except FileNotFoundError:
    print("缺少 task.json"); sys.exit(1)
except json.JSONDecodeError as e:
    print(f"task.json 不是合法 JSON：{e}"); sys.exit(1)
for k, vs in (("tier", {"fast","slow"}), ("runner", {"host","docker"}), ("difficulty", {"easy","medium","hard"})):
    if j.get(k) not in vs: print(f"task.json 字段 {k} 非法：{j.get(k)!r}（须 ∈ {sorted(vs)}）")
if not j.get("added"): print("task.json 缺 added（启用里程碑，只增不换纪律的档案）")
PY
)"
  [ -n "$meta" ] && problems="${problems}${meta//$'\n'/; };"

  runner="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("runner","host"))' "$d/task.json" 2>/dev/null || echo host)"

  if [ "$runner" = "docker" ]; then
    # docker 任务：结构与上游文件齐全性 + 容器内两端验收（run-eval-docker.sh verify；build+verify 较慢）
    [ -f "$d/task.md" ] || problems="$problems 缺 task.md; "
    [ -f "$d/docker/Dockerfile" ] || problems="$problems 缺 docker/Dockerfile; "
    [ -f "$d/docker/run-tests.sh" ] || problems="$problems 缺 docker/run-tests.sh; "
    [ -d "$d/docker/tests" ] || problems="$problems 缺 docker/tests/; "
    [ -f "$d/docker/solution.sh" ] || problems="$problems 缺 docker/solution.sh（上游参考解）; "
    if [ -z "$problems" ]; then
      dlog="$(mktemp -t mo-lint-docker)"
      # 空解必须 FAIL（防恒真）
      if bash "$MO_ROOT/scripts/run-eval-docker.sh" verify "$d" >"$dlog" 2>&1; then
        problems="$problems 空解竟然 PASS（verify 疑似恒真）; "
        tail -5 "$dlog" | sed 's/^/      docker│ /' >&2
      fi
      # 参考解必须 PASS（防验收过严 / 镜像环境损坏）
      if [ -z "$problems" ]; then
        if ! bash "$MO_ROOT/scripts/run-eval-docker.sh" verify "$d" --with-solution >"$dlog" 2>&1; then
          problems="$problems 参考解未通过 verify（镜像环境或验收问题，日志：${dlog}）; "
          tail -5 "$dlog" | sed 's/^/      docker│ /' >&2
        else
          rm -f "$dlog"
        fi
      else
        rm -f "$dlog"
      fi
    fi
  else
    [ -f "$d/task.md" ] || problems="$problems 缺 task.md; "
    [ -d "$d/fixture" ] || problems="$problems 缺 fixture/; "
    [ -f "$d/verify.sh" ] || problems="$problems 缺 verify.sh; "
    [ -f "$d/solution/apply.sh" ] || problems="$problems 缺 solution/apply.sh（参考解，两端验收必需）; "

    if [ -z "$problems" ]; then
      # 2) 空解必须 FAIL
      w1="$(mktemp -d "/tmp/mo-lint-${id}.empty.XXXX")"
      cp -R "$d/fixture/." "$w1/" && cp "$d/verify.sh" "$w1/"
      if bash "$w1/verify.sh" >"$w1/verify.log" 2>&1; then
        problems="$problems 空解竟然 PASS（verify 疑似恒真）; "
      fi
      rm -rf "$w1"

      # 3) 参考解必须 PASS（失败现场保留 $w2 供排查）
      w2="$(mktemp -d "/tmp/mo-lint-${id}.sol.XXXX")"
      cp -R "$d/fixture/." "$w2/" && cp "$d/verify.sh" "$w2/" && cp "$d/solution/apply.sh" "$w2/"
      if ( cd "$w2" && bash apply.sh >apply.log 2>&1 && bash verify.sh >verify.log 2>&1 ); then
        rm -rf "$w2"
      else
        tail -5 "$w2/verify.log" 2>/dev/null | sed 's/^/      verify│ /' >&2
        tail -5 "$w2/apply.log" 2>/dev/null | sed 's/^/      apply│ /' >&2
        problems="$problems 参考解未通过 verify（apply.sh 或验收过严，现场：${w2}）; "
      fi
    fi
  fi

  if [ -n "$problems" ]; then
    echo "✗ $id — $problems"
    FAIL=$((FAIL + 1))
  else
    echo "✓ $id"
    PASS=$((PASS + 1))
  fi
done

echo
echo "═══ lint：$PASS 通过 / $FAIL 失败 ═══"
[ "$FAIL" -eq 0 ]
