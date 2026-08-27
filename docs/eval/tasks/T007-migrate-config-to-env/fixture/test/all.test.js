// T007 行为与结构：loadConfig 两层解析 + 消费方接入
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");

test("默认配置与旧硬编码值一致", () => {
  const config = require("../lib/config.js");
  assert.strictEqual(typeof config.loadConfig, "function", "config.js 须导出 loadConfig");
  assert.deepStrictEqual(config.loadConfig({}), { dataDir: "./data", pageSize: 20, theme: "plain" });
});

test("环境变量覆盖三项配置", () => {
  const config = require("../lib/config.js");
  const c = config.loadConfig({ NOTES_DATA_DIR: "/tmp/x", NOTES_PAGE_SIZE: "5", NOTES_THEME: "fancy" });
  assert.deepStrictEqual(c, { dataDir: "/tmp/x", pageSize: 5, theme: "fancy" });
});

test("非法 pageSize 回退默认（不抛错）", () => {
  const config = require("../lib/config.js");
  for (const bad of ["abc", "0", "-3", "", undefined]) {
    const c = config.loadConfig(bad === undefined ? {} : { NOTES_PAGE_SIZE: bad });
    assert.strictEqual(c.pageSize, 20, `NOTES_PAGE_SIZE=${bad} 应回退 20`);
  }
});

test("store / render 改为经 loadConfig 取配置", () => {
  for (const f of ["lib/store.js", "lib/render.js"]) {
    const src = fs.readFileSync(f, "utf8");
    assert.ok(src.includes("loadConfig"), `${f} 应通过 loadConfig 取配置`);
  }
});
