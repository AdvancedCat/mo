# 来源与 host 适配

- 上游任务：`openssl-selfsigned-cert`（terminal-bench dataset，Apache-2.0；canary GUID 见 tests/test_outputs.py 头部注释）
- 仓库：https://github.com/laude-institute/terminal-bench · vendored at 2026-08-27（M6 ③）
- **host 翻译规则**（容器路线在本机网络对 registry 断流不可行，见 docs/decisions/2026-08-27-m6-tb-host-adaptation.md）：
  1. task.md 与 tests 中 `/app` 机械替换为 `.`（当前目录）；指令其余内容一字不改
  2. verify = 上游 run-tests.sh 的等价直跑（`python3 -m pytest tests/test_outputs.py`；apt/uv 安装段省略）
  3. solution/apply.sh = 上游 solution.sh 同款替换 + 剥离容器专用段（apt/uv/venv；依赖改 pip --user 预装：pytest numpy sympy requests flask）
  4. 测试与参考解内的裸 `python` 调用替换为 `python3`（macOS 无裸 python）
  5. check_cert.py 的 CN 解析兼容两种 `-subject` 输出格式（Linux OpenSSL 3.x 的 `CN = x` 与 macOS LibreSSL 的 `CN=x`）
- 抗污染口径：TB 为公开基准，分数只与 mo 自己的历史比。
