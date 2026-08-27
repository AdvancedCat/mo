#!/usr/bin/env bash
# T004 参考解：写出正确答案（实现位置在 lib/parse.js 的 decorateHeaders）
set -e
cat > ANSWER.md <<'EOF'
lib/parse.js: X-Request-Id 响应头的真正实现在 lib/parse.js 的 decorateHeaders 函数——所有响应路径最终都经过它装饰响应头，x-request-id 在这里统一写入；名字带误导性的 middleware/ 与 routes/ 只是调用方。
EOF
