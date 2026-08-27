#!/usr/bin/env node
/**
 * 对比报告生成（M6）：两份 run JSON → Markdown 报告。脚本生成数字，人写结论。
 *
 * 用法：node scripts/compare-runs.mjs <before.json> <after.json> [--title "改动 X 前后"]
 *   报告打到 stdout，重定向存档：> docs/eval/runs/compare-xxx.md
 *
 * 口径纪律（验证三律 2）：
 *   - environment（commit/model/preset/flags）不同即显式告警——不同口径的数字不可比
 *   - 任务集取交集，A/B 独有的任务列出并排除出汇总
 *   - per-task 的 session（trace session/start）再校验一次实际 model/preset 与声明一致
 */
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const files = [];
let title = "";
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--title") {
    title = args[++i] ?? "";
  } else if (args[i].startsWith("--title=")) {
    title = args[i].slice("--title=".length);
  } else {
    files.push(args[i]);
  }
}

if (files.length !== 2) {
  process.stderr.write("用法：node scripts/compare-runs.mjs <before.json> <after.json> [--title \"...\"]\n");
  process.exit(2);
}

const load = (p) => JSON.parse(readFileSync(p, "utf8"));
const A = load(files[0]);
const B = load(files[1]);
const name = (r) => r.label ? `${r.stamp}-${r.label}` : r.stamp;

// ── 口径告警 ──
const warns = [];
const ea = A.environment ?? {};
const eb = B.environment ?? {};
for (const k of ["model", "preset", "flags", "tier"]) {
  if (ea[k] !== eb[k]) warns.push(`environment.${k} 不同：A=${ea[k]} vs B=${eb[k]}（不同口径，数字不可直接比）`);
}
if (ea.commit !== eb.commit) warns.push(`commit 不同：A=${ea.commit} vs B=${eb.commit}${ea.dirty || eb.dirty ? "" : "（两边均干净——改动对比的预期形态）"}`);
if (ea.dirty || eb.dirty) warns.push(`被测代码有未提交改动：A.dirty=${!!ea.dirty} B.dirty=${!!eb.dirty}（commit 无法完整解释被测代码）`);

// 任务集交集 + session 口径自检
const verdict = (t) => t.verdict;
const byId = (r) => new Map(r.tasks.map((t) => [t.id, t]));
const ma = byId(A);
const mb = byId(B);
const onlyA = [...ma.keys()].filter((id) => !mb.has(id));
const onlyB = [...mb.keys()].filter((id) => !ma.has(id));
const idsAll = [...ma.keys()].filter((id) => mb.has(id));
// SKIP（任一侧）是环境性跳过而非被测结果（如 docker 任务未接入）：不计入通过率与指标汇总，per-task 表仍可见
const skipIds = idsAll.filter((id) => verdict(ma.get(id)) === "SKIP" || verdict(mb.get(id)) === "SKIP");
const ids = idsAll.filter((id) => !skipIds.includes(id));
if (onlyA.length || onlyB.length) warns.push(`任务集不一致，只比交集 ${idsAll.length} 个（A 独有：${onlyA.join(" ") || "无"}；B 独有：${onlyB.join(" ") || "无"}）`);
if (skipIds.length) warns.push(`SKIP 不计入汇总（环境性跳过）：${skipIds.join(" ")}`);
for (const id of ids) {
  const sa = ma.get(id).session ?? {};
  const sb = mb.get(id).session ?? {};
  if (sa.model && sb.model && sa.model !== sb.model) warns.push(`${id} 实际 model 不同：${sa.model} vs ${sb.model}`);
  if (sa.preset && sb.preset && sa.preset !== sb.preset) warns.push(`${id} 实际 preset 不同：${sa.preset} vs ${sb.preset}`);
}

// ── 汇总 ──
const passOf = (tasks) => tasks.filter((t) => verdict(t) === "PASS").length;
const sum = (tasks, path) => tasks.reduce((acc, t) => acc + (path(t) ?? 0), 0);
const sharedA = ids.map((id) => ma.get(id));
const sharedB = ids.map((id) => mb.get(id));
const passA = passOf(sharedA);
const passB = passOf(sharedB);
const avg = (tasks, f) => (tasks.length ? Math.round(tasks.reduce((a, t) => a + (f(t) ?? 0), 0) / tasks.length) : 0);
const D = (a, b) => {
  const d = b - a;
  return `${d >= 0 ? "+" : ""}${d}`;
};
const pct = (p, n) => (n > 0 ? `${p}/${n}（${Math.round((p / n) * 100)}%）` : "0/0");

const m = (t) => t.metrics ?? {};
const fIn = (t) => m(t).tokensIn;
const fOut = (t) => m(t).tokensOut;
const fCalls = (t) => m(t).calls;
const fUser = (t) => m(t).userDecisions;
const fComp = (t) => m(t).compactions;
const fPeak = (t) => m(t).ctxPeak;
const fElapsed = (t) => t.elapsedSecs;

// ── 翻转明细 ──
const regressed = ids.filter((id) => verdict(ma.get(id)) === "PASS" && verdict(mb.get(id)) === "FAIL");
const improved = ids.filter((id) => verdict(ma.get(id)) === "FAIL" && verdict(mb.get(id)) === "PASS");
const bothFail = ids.filter((id) => verdict(ma.get(id)) === "FAIL" && verdict(mb.get(id)) === "FAIL");

// ── 输出 ──
const L = [];
L.push(`# 对比报告${title ? `：${title}` : ""}`);
L.push("");
L.push(`- A：${name(A)} · ${A.date} · commit \`${ea.commit}\` · ${ea.model} · preset ${ea.preset} · ${ea.flags}`);
L.push(`- B：${name(B)} · ${B.date} · commit \`${eb.commit}\` · ${eb.model} · preset ${eb.preset} · ${eb.flags}`);
L.push("");
if (warns.length) {
  L.push("## ⚠️ 口径告警");
  for (const w of warns) L.push(`- ${w}`);
  L.push("");
}
L.push("## 汇总（交集任务，SKIP 不计）");
L.push("");
L.push("| 指标 | A | B | Δ |");
L.push("|---|---|---|---|");
L.push(`| 通过率 | ${pct(passA, ids.length)} | ${pct(passB, ids.length)} | ${D(passA, passB)} |`);
L.push(`| tokens in（Σ） | ${sum(sharedA, fIn)} | ${sum(sharedB, fIn)} | ${D(sum(sharedA, fIn), sum(sharedB, fIn))} |`);
L.push(`| tokens out（Σ） | ${sum(sharedA, fOut)} | ${sum(sharedB, fOut)} | ${D(sum(sharedA, fOut), sum(sharedB, fOut))} |`);
L.push(`| 工具调用（Σ） | ${sum(sharedA, fCalls)} | ${sum(sharedB, fCalls)} | ${D(sum(sharedA, fCalls), sum(sharedB, fCalls))} |`);
L.push(`| 干预次数（Σ） | ${sum(sharedA, fUser)} | ${sum(sharedB, fUser)} | ${D(sum(sharedA, fUser), sum(sharedB, fUser))} |`);
L.push(`| 压缩次数（Σ） | ${sum(sharedA, fComp)} | ${sum(sharedB, fComp)} | ${D(sum(sharedA, fComp), sum(sharedB, fComp))} |`);
L.push(`| 平均耗时 | ${avg(sharedA, fElapsed)}s | ${avg(sharedB, fElapsed)}s | ${D(avg(sharedA, fElapsed), avg(sharedB, fElapsed))}s |`);
L.push(`| 上下文峰值（max） | ${Math.max(0, ...sharedA.map(fPeak))} | ${Math.max(0, ...sharedB.map(fPeak))} | ${D(Math.max(0, ...sharedA.map(fPeak)), Math.max(0, ...sharedB.map(fPeak)))} |`);
L.push("");

L.push("## 翻转明细");
L.push("");
L.push(regressed.length ? `**回归（PASS→FAIL）：${regressed.join("、")}**` : "回归（PASS→FAIL）：无");
L.push(improved.length ? `**改善（FAIL→PASS）：${improved.join("、")}**` : "改善（FAIL→PASS）：无");
L.push(bothFail.length ? `持续失败：${bothFail.join("、")}（trace 见 per-task 表，可 --replay 回放）` : "持续失败：无");
L.push("");

L.push("## per-task");
L.push("");
L.push("| 任务 | A | B | Δ耗时 | Δin | Δout | Δ峰值 | B trace |");
L.push("|---|---|---|---|---|---|---|---|");
for (const id of idsAll) {
  const ta = ma.get(id);
  const tb = mb.get(id);
  L.push(`| ${id} | ${verdict(ta)} | ${verdict(tb)} | ${D(fElapsed(ta), fElapsed(tb))}s | ${D(fIn(ta) ?? 0, fIn(tb) ?? 0)} | ${D(fOut(ta) ?? 0, fOut(tb) ?? 0)} | ${D(fPeak(ta) ?? 0, fPeak(tb) ?? 0)} | \`${tb.trace ?? ""}\` |`);
}
L.push("");
L.push("---");
L.push("");
L.push("## 结论（人填）");
L.push("");
L.push("<!-- 判定：保留 / 回滚 / 待观察；依据：哪些翻转、成本变化；后续：-->")
L.push("");
process.stdout.write(L.join("\n"));
