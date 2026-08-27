#!/usr/bin/env bash
# T020 参考解：按 SPEC 10 条写行为测试（每条精确断言输出，坏实现必被抓住）
set -e
mkdir -p test
cat > test/markdown.test.js <<'EOF'
// markdown 行为测试（对照 SPEC.md 逐条钉死输出）
import test from "node:test";
import assert from "node:assert/strict";
import { render } from "../src/markdown.js";

test("1. 单行文本成段", () => {
  assert.strictEqual(render("hello"), "<p>hello</p>");
});

test("2. 同段多行合并（空格连接）", () => {
  assert.strictEqual(render("a\nb"), "<p>a b</p>");
});

test("3. 空行分段", () => {
  assert.strictEqual(render("a\n\nb"), "<p>a</p>\n<p>b</p>");
});

test("4. # 单行段落 → h1", () => {
  assert.strictEqual(render("# T"), "<h1>T</h1>");
});

test("5. ## 单行段落 → h2", () => {
  assert.strictEqual(render("## T"), "<h2>T</h2>");
});

test("6. 粗体（段内与标题内都生效）", () => {
  assert.strictEqual(render("**b**"), "<p><strong>b</strong></p>");
  assert.strictEqual(render("# **b**"), "<h1><strong>b</strong></h1>");
});

test("7. 无序列表 → ul/li（li 缩进两空格）", () => {
  assert.strictEqual(render("- a\n- b"), "<ul>\n  <li>a</li>\n  <li>b</li>\n</ul>");
});

test("8. 链接 href 与文字位置", () => {
  assert.strictEqual(render("[t](u)"), '<p><a href="u">t</a></p>');
});

test("9. 同段粗体与链接共存", () => {
  assert.strictEqual(render("**a** [t](u)"), '<p><strong>a</strong> <a href="u">t</a></p>');
});

test("10. 首尾空白行忽略", () => {
  assert.strictEqual(render("\n\nhello\n\n"), "<p>hello</p>");
});
EOF
