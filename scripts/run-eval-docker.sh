#!/usr/bin/env bash
# Terminal-Bench 子集的 docker runner（M6 ③）：任务容器内跑 mo + 容器内 verify。
#
# 用法：
#   run-eval-docker.sh full   <task_dir> <trace_abs_path> <timeout_secs>   # eval runner：mo 跑任务 + verify
#   run-eval-docker.sh verify <task_dir> [--with-solution]                 # lint：只 build + verify（空解/参考解两端）
# 退出码：0 = verify 通过；非 0 = 失败（3=构建失败 4=参考解执行失败）；stdout/stderr 由调用方重定向。
#
# 任务目录结构（vendor 自 terminal-bench，来源见任务目录 SOURCE.md）：
#   docker/          Dockerfile + tests/ + run-tests.sh + solution.sh（build context；后三者由叠加层 COPY 进镜像）
#   task.md          指令原文（task.yaml instruction，一字不改）
#
# 镜像策略：mo-eval-base:<lock-tag>（node22 + mo 依赖与源码，scripts/docker/）。
#   任务镜像原样 build（上游 Dockerfile 不动）→ 叠加层 COPY --from=base /mo + tests/run-tests.sh/solution.sh。
# 运行形态：后台容器 sleep infinity（保环境状态）→ docker exec 跑 mo（/shared 交换 trace）→
#   docker exec 跑 /run-tests.sh（TEST_DIR=/tests，TB 约定）→ 退出码即结果 → 容器销毁。
set -u

MO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MODE="${1:?用法：run-eval-docker.sh full|verify ...}"
TASK_DIR="${2:?缺任务目录}"
shift 2

TASK_ID="$(basename "$TASK_DIR")"
LOCK_TAG="$(shasum "$MO_ROOT/package-lock.json" | cut -c1-8)"
BASE_IMAGE="mo-eval-base:$LOCK_TAG"
TASK_IMAGE="mo-eval-task:$TASK_ID"

# ── 1) mo-eval-base（依赖锁 tag，自动按需构建）──
if ! docker image inspect "$BASE_IMAGE" >/dev/null 2>&1; then
  echo "[docker] 构建 ${BASE_IMAGE}（首次或依赖已变）"
  docker build -t "$BASE_IMAGE" -f "$MO_ROOT/scripts/docker/mo-eval-base.Dockerfile" "$MO_ROOT" || { echo "mo-eval-base 构建失败"; exit 3; }
fi

# ── 2) 任务镜像：上游 Dockerfile 原样 build → 叠加 mo 层与测试文件 ──
docker build -t "$TASK_IMAGE" "$TASK_DIR/docker" || { echo "任务镜像构建失败：$TASK_ID"; exit 3; }
OVERLAY="$(mktemp)"
cat > "$OVERLAY" <<EOF
FROM $TASK_IMAGE
COPY --from=$BASE_IMAGE /mo /mo
COPY --from=$BASE_IMAGE /usr/local/bin/mo /usr/local/bin/mo
COPY run-tests.sh solution.sh /
COPY tests /tests
EOF
docker build -t "$TASK_IMAGE-mo" -f "$OVERLAY" "$TASK_DIR/docker" || { rm -f "$OVERLAY"; echo "叠加层构建失败：$TASK_ID"; exit 3; }
rm -f "$OVERLAY"

CONTAINER="mo-eval-${TASK_ID}-$$"
SHARE="$(mktemp -d "/tmp/mo-eval-${TASK_ID}.share.XXXX")"
cp "$TASK_DIR/task.md" "$SHARE/task.md"
docker run -d --name "$CONTAINER" -v "$SHARE:/shared" "$TASK_IMAGE-mo" sleep infinity >/dev/null || { echo "容器启动失败"; rm -rf "$SHARE"; exit 3; }
cleanup() { docker rm -f "$CONTAINER" >/dev/null 2>&1; rm -rf "$SHARE"; }
trap cleanup EXIT

if [ "$MODE" = "verify" ]; then
  # lint 两端验收：--with-solution 先执行上游参考解
  if [ "${1:-}" = "--with-solution" ]; then
    docker exec "$CONTAINER" bash -c 'cd /app && bash /solution.sh' || { echo "solution.sh 执行失败"; exit 4; }
  fi
  docker exec "$CONTAINER" bash -c 'cd /app && TEST_DIR=/tests bash /run-tests.sh'
  exit $?
fi

# ── full 模式：容器内跑 mo agent ──
TRACE_OUT="${3:?缺 trace 输出路径}"
TIMEOUT_SECS="${4:-900}"

# API key 显式注入（容器内没有仓库 .env）
API_KEY="${MO_API_KEY:?需要 MO_API_KEY}"
BASE_URL="${MO_BASE_URL:-https://open.bigmodel.cn/api/anthropic}"
MODEL="${MO_MODEL:-glm-5.3}"

docker exec -e MO_API_KEY="$API_KEY" -e MO_BASE_URL="$BASE_URL" -e MO_MODEL="$MODEL" \
  -e MO_PRESET="${MO_PRESET:-}" \
  "$CONTAINER" bash -c 'cd /app && mo --yes ${MO_PRESET:+--preset "$MO_PRESET"} --trace /shared/trace.jsonl -p "$(cat /shared/task.md)"' &
mo_pid=$!
( sleep "$TIMEOUT_SECS" && kill -INT "$mo_pid" 2>/dev/null && sleep 5 && kill -9 "$mo_pid" 2>/dev/null ) &
watchdog=$!
wait "$mo_pid"
{ kill "$watchdog" 2>/dev/null && wait "$watchdog" 2>/dev/null; }

# trace 从共享卷取回宿主目标路径（容器内固定写 /shared/trace.jsonl）
[ -f "$SHARE/trace.jsonl" ] && cp "$SHARE/trace.jsonl" "$TRACE_OUT"

# verify（容器内，TB 约定 TEST_DIR=/tests）；退出码即任务判定
docker exec "$CONTAINER" bash -c 'cd /app && TEST_DIR=/tests bash /run-tests.sh'
exit $?
