#!/usr/bin/env bash
# T012 参考解：写出精确的死导出集合（口径：index.js + lib/ 消费，test 与注释不算）
set -e
cat > ANSWER.md <<'EOF'
lib/format.js:padLeft
lib/format.js:stripAnsi
lib/paths.js:joinWithSlash
lib/store.js:saveOne
lib/table.js:transpose
lib/text.js:ellipsize
EOF
