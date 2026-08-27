# M6 ③ 变更：Terminal-Bench 接入从容器路线转为 host 翻译路线

- 日期：2026-08-27
- 问题：kickoff §2 定的「容器化跑 TB 子集」（mo-eval-base 镜像 + 任务容器）在本机环境是否可行；不可行时的接入形态。
- 结论：**容器路线挂起（环境不可行，代码保留），TB 子集以 host 翻译形态接入（4 个任务）**。

## 容器路线的调查结论（环境可行性实测）

- 本机 docker daemon 正常（28.4.0），但 **docker registry 与镜像源近断流**：实测 en0 接收速率 ~40 字节/10 秒（心跳级），`docker pull` 官方源与 daocloud 镜像源均挂起 10 分钟无进展。
- 同一时刻 **PyPI 全速（10.6 MB/s）、npm/GitHub 正常**——是 registry 通道单独不通，不是整机断网。
- 依此推算：TB 任务基础镜像（ghcr.io t-bench 系列，数百 MB）每任务 1 小时以上，且 run-tests.sh 每次验收还要 apt-get + uv 联网装包——容器路线在本环境不可行。
- spec 原文「按环境可行性挑选」——这个调查本身就是该条款的执行记录。

## host 翻译路线（已落地，TB001–TB004）

- 挑选：fibonacci-server（easy，服务实现）、multistep-definite-integral（easy，sympy）、grid-pattern-transform（medium，算法）、openssl-selfsigned-cert（medium，系统工具链）。nginx-request-logging 放弃（host 无 nginx；brew bottles 走 ghcr 同样断流）。
- **翻译规则**（每个任务的 SOURCE.md 逐条记录，考卷语义不变）：
  1. task.md 与 tests 中 `/app` 机械替换为 `.`（当前目录）；指令其余内容一字不改
  2. verify = 上游 run-tests.sh 的等价直跑（`python3 -m pytest tests/test_outputs.py`）
  3. solution = 上游 solution.sh 同款替换 + 剥离容器专用段（apt/uv/venv）
  4. 裸 `python` 调用替换为 `python3`（macOS 无裸 python）
  5. openssl 任务：CN 解析兼容 LibreSSL（`CN=x`）与 OpenSSL 3.x（`CN = x`）两种 `-subject` 输出
- 依赖预装（一次性，pip3 --user --break-system-packages，homebrew python 3.14 用户目录）：pytest、numpy、sympy、requests、flask。
- 两端验收照常：`lint-tasks.sh` 对 TB 任务同样跑「空解必 FAIL / 参考解必 PASS」，24/24 全绿。
- 已知边界：fibonacci-server 的服务可能跨轮残留（verify 只做后置清理；前置清理会误杀参考解刚起的服务——lint 踩过此坑后移除）。排查口：失败现场 workDir + trace。

## 容器代码的去留

**保留入库**：`scripts/run-eval-docker.sh`（full/verify 两模式）、`scripts/docker/mo-eval-base.Dockerfile`、lint 与 runner 的 docker 分支、task.json 的 `runner: docker` 语义。逻辑完整，环境允许时（公司网/代理/镜像直通）把任务 task.json 改回 docker + vendor 上游 docker/ 目录即可启用——三次法则：第一次写死，第二次抽接口。

## 抗污染口径（重申）

TB 是公开基准，答案可能已在模型记忆里：**TB 分数只与 mo 自己的历史比**（相对基线），不与官方榜单比。上游 canary 声明保留在 vendored 测试文件头部。

- 影响：TB001–TB004 四个任务目录（host 形态 + SOURCE.md）、scripts/（docker 脚本新增、lint/runner 的 glob 修复）、docs/eval/README.md（TB 口径段）。
- 备选：硬等 registry 恢复——不选，时间不可控且阻塞 M6 主线；TB 任务手写复刻成自建任务——不选，丢掉「真实基准任务」的对照价值；放弃 TB 接入——不选，host 翻译已证明可行且验收同口径。
