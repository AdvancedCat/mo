const test = require("node:test");
const assert = require("node:assert");

const { uniqueSlug, slugify } = require("../lib/slugs.js");
const pkg = require("../index.js");

test("slugify 既有行为不受影响", () => {
  assert.strictEqual(slugify("Hello, World!"), "hello-world");
  assert.strictEqual(slugify("  spaces & dashes  "), "spaces-dashes");
  assert.strictEqual(slugify("!!!"), "");
});

test("无冲突时直接返回 slug", () => {
  assert.strictEqual(uniqueSlug("Hello World", []), "hello-world");
  assert.strictEqual(uniqueSlug("Hello World", ["other-slug"]), "hello-world");
});

test("冲突时追加 -2、-3 递增", () => {
  assert.strictEqual(uniqueSlug("Hello World", ["hello-world"]), "hello-world-2");
  assert.strictEqual(uniqueSlug("Hello World", ["hello-world", "hello-world-2"]), "hello-world-3");
  assert.strictEqual(uniqueSlug("a", ["a", "a-2", "a-3"]), "a-4");
});

test("index.js 同时导出两个函数", () => {
  assert.strictEqual(typeof pkg.uniqueSlug, "function");
  assert.strictEqual(typeof pkg.slugify, "function");
  assert.strictEqual(pkg.uniqueSlug("dup", ["dup"]), "dup-2");
});
