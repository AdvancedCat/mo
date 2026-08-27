# mo-eval-base：mo 在 linux 容器内的完整运行环境（TB 任务的 agent 层）
#
# 构建：docker build -t mo-eval-base:<lock-tag> -f scripts/docker/mo-eval-base.Dockerfile .
#   <lock-tag> = package-lock.json 的 sha1 前 8 位（依赖变了 tag 变，run-eval-docker.sh 自动管理）
# 任务镜像在其上叠加一层：FROM <tb-task-image> + COPY --from=mo-eval-base:<tag> /mo /mo
#
# 注意 node_modules 必须在容器内 npm ci（宿主是 darwin/arm64 二进制，直接挂载不可用）。
FROM node:22-bookworm-slim

WORKDIR /mo
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci
COPY src/ ./src/

# 一行入口：容器内任意目录可用 `mo ...` 跑 agent
RUN printf '#!/bin/bash\nexec node /mo/node_modules/.bin/tsx /mo/src/cli.ts "$@"\n' > /usr/local/bin/mo \
  && chmod +x /usr/local/bin/mo
