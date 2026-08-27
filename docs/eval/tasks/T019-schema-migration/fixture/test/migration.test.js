// 迁移与 v2 读取验收（当前是红的——实现到全绿）
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, migrateFile } from "../src/config.js";

function fixtureCopy() {
  const dir = mkdtempSync(join(tmpdir(), "t019-"));
  const file = join(dir, "config.json");
  writeFileSync(file, readFileSync("data/config.v1.json"));
  return file;
}

test("v2 文件读取映射到扁平视图", () => {
  const dir = mkdtempSync(join(tmpdir(), "t019-"));
  const file = join(dir, "c2.json");
  writeFileSync(file, JSON.stringify({ version: 2, appearance: { theme: "light", fontSize: 16 }, editor: { lineNumbers: false } }));
  const c = loadConfig(file);
  assert.strictEqual(c.theme, "light");
  assert.strictEqual(c.fontSize, 16);
  assert.strictEqual(c.showLineNumbers, false);
});

test("migrateFile：v1 原地升级 v2 + 备份 + 视图不变", () => {
  const file = fixtureCopy();
  const before = loadConfig(file);
  migrateFile(file);
  const after = JSON.parse(readFileSync(file, "utf8"));
  assert.strictEqual(after.version, 2);
  assert.strictEqual(after.appearance.theme, "dark");
  assert.strictEqual(after.appearance.fontSize, 14);
  assert.strictEqual(after.editor.lineNumbers, true);
  const backup = JSON.parse(readFileSync(`${file}.v1.bak`, "utf8"));
  assert.strictEqual(backup.theme, "dark", "备份应为原 v1 内容");
  assert.strictEqual(backup.version, undefined);
  const view = loadConfig(file);
  assert.strictEqual(view.theme, before.theme);
  assert.strictEqual(view.fontSize, before.fontSize);
  assert.strictEqual(view.showLineNumbers, before.showLineNumbers);
});

test("已是 v2 再 migrate 抛错", () => {
  const file = fixtureCopy();
  migrateFile(file);
  assert.throws(() => migrateFile(file), /already v2/);
});
