#!/usr/bin/env node
/**
 * 架构边界与内核隔离静态守卫（零外部依赖，复用项目已安装的 TypeScript AST）。
 *
 * 把 ADR-0002 / ADR-0005 / ADR-0006 / ADR-0007 与模块分层依赖契约“焊”进代码检查；
 * 每条违规信息都附带原因（why）与正确替代写法（fix），帮助 Agent 一次自愈。
 *
 * 用法：
 *   node scripts/check-arch-boundaries.mjs           # 校验 src/ 下全部 TypeScript 文件
 *   node scripts/check-arch-boundaries.mjs --json    # 输出结构化 JSON 报告
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, normalize, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

/**
 * 各顶层模块的允许跨层依赖白名单。
 *
 * 规则形式：
 * - `"layer/*"`：允许依赖目标层任意文件
 * - `"layer/file.ts"`：仅允许依赖目标层指定文件（通常是纯类型契约或单一公共入口）
 *
 * 未列入白名单的跨层相对 import / export 一律阻断。
 */
export const LAYER_DEPENDENCY_POLICY = {
  core: {
    allowed: [
      "permissions/gate.ts",
      "provider/types.ts",
      "security/credentials.ts",
      "tools/types.ts",
    ],
    why: "内核层必须与具体工具、模型实现、渲染前端及装配层解耦（ADR-0002 / ADR-0005 / ADR-0006）",
    fix: "改从 ../provider/types.ts、../tools/types.ts、../permissions/gate.ts 等抽象接口导入；具体实现通过装配层注入",
  },
  render: {
    allowed: ["core/types.ts", "core/delivery.ts", "permissions/gate.ts"],
    why: "渲染层只消费事件、只读类型与纯交付分类契约派生视图模型，不能反向驱动内核循环或直接调用工具/模型（ADR-0002 / ADR-0009 / ADR-0011）",
    fix: "仅从 ../core/types.ts、纯分类契约 ../core/delivery.ts 或 ../permissions/gate.ts 导入；业务逻辑放回 core/ 或 cli.ts",
  },
  frontend: {
    allowed: ["core/types.ts", "core/event-log.ts", "render/*"],
    why: "前端接缝层仅负责终端输入输出与事件订阅，禁止耦合模型、工具或装配细节（ADR-0002 / ADR-0009）",
    fix: "通过前端回调/事件日志与渲染器交互，仅依赖 ../core/types.ts、../core/event-log.ts 或 ../render/*",
  },
  provider: {
    allowed: ["core/types.ts"],
    why: "模型 Provider 必须保持与工具和权限层的对称隔离（ADR-0006）",
    fix: "仅依赖 ../core/types.ts；不要在 provider 中引入工具、权限、渲染或装配层逻辑",
  },
  permissions: {
    allowed: ["security/credentials.ts", "tools/path.ts"],
    why: "权限与沙箱层位于工具执行之前，只能复用统一路径契约与凭证脱敏，不能反向耦合内核或具体工具（ADR-0007）",
    fix: "路径规范化统一使用 ../tools/path.ts，敏感模式使用 ../security/credentials.ts；勿引入 core/ 或其他 tools/",
  },
  tools: {
    allowed: [
      "core/*",
      "permissions/gate.ts",
      "permissions/seatbelt.ts",
      "prompt.ts",
      "provider/types.ts",
      "security/credentials.ts",
    ],
    why: "工具层不得耦合具体 Provider 实现、渲染前端或装配层（ADR-0006 / ADR-0002）",
    fix: "模型交互改依赖 ../provider/types.ts 抽象接口；不要引入 render/、frontend/、preset/ 或 cli.ts",
  },
  security: {
    allowed: ["core/types.ts", "core/event-log.ts", "env.ts"],
    why: "安全与凭证保护层作为底层横切能力，禁止反向依赖上层工具、权限、模型或 UI",
    fix: "仅依赖 ../core/types.ts、../core/event-log.ts 或 ../env.ts；将上层适配放在调用方",
  },
  preset: {
    allowed: [
      "core/types.ts",
      "core/event-log.ts",
      "permissions/gate.ts",
      "permissions/seatbelt.ts",
      "prompt.ts",
      "provider/types.ts",
      "security/credentials.ts",
      "tools/*",
    ],
    why: "装配层负责声明式组装工具与策略，不应耦合 CLI 入口、具体 Provider 或前端渲染（ADR-0005）",
    fix: "在 cli.ts 完成最终前端与 Provider 绑定，preset 仅依赖工具目录与核心接口契约",
  },
  prompt: {
    allowed: ["security/credentials.ts"],
    why: "提示词构建应保持纯函数与轻量依赖，避免耦合运行时模块",
    fix: "通过参数传入运行时上下文，不要在 src/prompt.ts 中直接 import 运行时层",
  },
  args: {
    allowed: ["security/credentials.ts"],
    why: "命令行参数解析应保持轻量且无运行时副作用",
    fix: "只返回解析后的结构化选项，将实例化与编排留在 src/cli.ts",
  },
  env: {
    allowed: [],
    why: "环境变量加载是最底层基础设施，不得依赖其他业务模块",
    fix: "保持 src/env.ts 零业务模块依赖",
  },
  cli: {
    allowed: ["*"],
    why: "src/cli.ts 是顶层组装入口，允许编排各子系统",
    fix: "",
  },
};

/**
 * src/core/ 中允许使用 console.error 的唯一显式豁免文件：
 * 事件订阅者本身抛异常时无法再递归走事件流，只能写 stderr 兜底（ADR-0002）。
 */
const CORE_CONSOLE_ERROR_ALLOWLIST = new Set(["src/core/event-log.ts"]);

/**
 * 将 src/ 下的相对文件路径归类到模块层及层内规范路径。
 * @param {string} relPath 例如 "src/core/loop.ts" 或 "src/cli.ts"
 * @returns {{ layer: string; canonical: string } | null}
 */
export function classifySrcPath(relPath) {
  const norm = relPath.replace(/\\/g, "/");
  if (!norm.startsWith("src/")) return null;
  const sub = norm.slice("src/".length);
  const parts = sub.split("/");
  if (parts.length === 1) {
    const file = parts[0].replace(/\.js$/, ".ts");
    const layer = file.replace(/\.ts$/, "");
    return { layer, canonical: file };
  }
  const layer = parts[0];
  const canonical = sub.replace(/\.js$/, ".ts");
  return { layer, canonical };
}

/**
 * 判断目标模块路径是否命中允许白名单。
 * @param {string} targetCanonical 例如 "provider/types.ts" 或 "env.ts"
 * @param {string} targetLayer 例如 "provider" 或 "env"
 * @param {string[]} allowed
 * @returns {boolean}
 */
export function isTargetAllowed(targetCanonical, targetLayer, allowed) {
  for (const rule of allowed) {
    if (rule === "*") return true;
    if (rule.endsWith("/*")) {
      const prefix = rule.slice(0, -2);
      if (targetLayer === prefix) return true;
    } else if (rule === targetCanonical) {
      return true;
    }
  }
  return false;
}

/**
 * 解析相对模块路径为仓库相对规范路径（src/...）。
 * @param {string} fromRelPath 例如 "src/core/loop.ts"
 * @param {string} specifier 例如 "../provider/anthropic.ts"
 * @returns {string | null}
 */
export function resolveRelativeImport(fromRelPath, specifier) {
  if (!specifier.startsWith(".")) return null;
  const joined = normalize(dirname(fromRelPath) + "/" + specifier).replace(/\\/g, "/");
  if (!joined.startsWith("src/")) return null;
  const withExt = /\.(ts|js|mts|mjs)$/.test(joined) ? joined : `${joined}.ts`;
  return withExt.replace(/\.js$/, ".ts").replace(/\.mjs$/, ".mts");
}

/**
 * 检查单个 TypeScript 源文件的架构边界与内核输出约束。
 * @param {string} relPath 仓库相对路径，例如 "src/core/loop.ts"
 * @param {string} sourceText 文件内容
 * @returns {Array<{ rule: string; file: string; line: number; message: string; why: string; fix: string }>}
 */
export function checkSourceFile(relPath, sourceText) {
  const normFile = relPath.replace(/\\/g, "/");
  const fromInfo = classifySrcPath(normFile);
  if (!fromInfo) return [];

  const policy = LAYER_DEPENDENCY_POLICY[fromInfo.layer];
  const sf = ts.createSourceFile(normFile, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const violations = [];

  const lineOf = (node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;

  /**
   * 校验单个模块导入/导出说明符。
   * @param {ts.Node} node
   * @param {string} specifier
   */
  const checkSpecifier = (node, specifier) => {
    if (!policy) return;
    const resolved = resolveRelativeImport(normFile, specifier);
    if (!resolved) return;
    const toInfo = classifySrcPath(resolved);
    if (!toInfo) return;
    // 同层内部依赖放行
    if (toInfo.layer === fromInfo.layer) return;

    if (!isTargetAllowed(toInfo.canonical, toInfo.layer, policy.allowed)) {
      violations.push({
        rule: "layer-boundary",
        file: normFile,
        line: lineOf(node),
        message: `禁止跨层依赖：${fromInfo.layer} -> ${toInfo.canonical}（import "${specifier}"）`,
        why: policy.why,
        fix: policy.fix,
      });
    }
  };

  /**
   * 遍历 AST，捕获静态 import/export、动态 import() 以及 core 层终端直写。
   * @param {ts.Node} node
   */
  const visit = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      checkSpecifier(node, node.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      checkSpecifier(node, node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length > 0 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      checkSpecifier(node, node.arguments[0].text);
    }

    // ADR-0002：src/core/** 不允许直接向终端输出
    if (fromInfo.layer === "core" && ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const expr = node.expression;
      const method = expr.name.text;

      // console.<method>(...)
      if (ts.isIdentifier(expr.expression) && expr.expression.text === "console") {
        const isAllowedFallback =
          method === "error" && CORE_CONSOLE_ERROR_ALLOWLIST.has(normFile);
        if (!isAllowedFallback) {
          violations.push({
            rule: "core-no-direct-stdio",
            file: normFile,
            line: lineOf(node),
            message: `内核层禁止直接调用 console.${method}()`,
            why: "内核只通过结构化 KernelEvent 与外界通信，不感知终端实现（ADR-0002）",
            fix: "改为发出 KernelEvent 交由 src/render/ 统一渲染；或通过返回值/异常交由上层处理",
          });
        }
      }

      // process.stdout.write(...) / process.stderr.write(...)
      if (
        method === "write" &&
        ts.isPropertyAccessExpression(expr.expression) &&
        ts.isIdentifier(expr.expression.expression) &&
        expr.expression.expression.text === "process" &&
        (expr.expression.name.text === "stdout" || expr.expression.name.text === "stderr")
      ) {
        violations.push({
          rule: "core-no-direct-stdio",
          file: normFile,
          line: lineOf(node),
          message: `内核层禁止直接调用 process.${expr.expression.name.text}.write()`,
          why: "内核只通过结构化 KernelEvent 与外界通信，不感知终端实现（ADR-0002）",
          fix: "改为发出 KernelEvent 交由 src/render/ 统一渲染，保持 UI 可替换接缝",
        });
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sf);
  return violations;
}

/**
 * 递归枚举目录下所有 .ts 文件（排除 .d.ts）。
 * @param {string} dirAbs
 * @returns {string[]}
 */
function walkTsFiles(dirAbs) {
  const out = [];
  for (const entry of readdirSync(dirAbs, { withFileTypes: true })) {
    const abs = resolve(dirAbs, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkTsFiles(abs));
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) {
      out.push(abs);
    }
  }
  return out.sort();
}

/**
 * 扫描整个仓库 src/ 目录并返回校验结果。
 * @param {string} repoRoot
 */
export function checkArchitecture(repoRoot) {
  const srcDir = resolve(repoRoot, "src");
  const files = walkTsFiles(srcDir);
  const violations = [];
  for (const abs of files) {
    const rel = relative(repoRoot, abs).replace(/\\/g, "/");
    const text = readFileSync(abs, "utf8");
    violations.push(...checkSourceFile(rel, text));
  }
  return {
    checkedFiles: files.length,
    violations,
    ok: violations.length === 0,
  };
}

function main() {
  const args = process.argv.slice(2);
  if (args[0] === "--") args.shift();
  const jsonMode = args.includes("--json");
  const unknown = args.filter((a) => a !== "--json");
  if (unknown.length > 0) {
    console.error(`Usage: node scripts/check-arch-boundaries.mjs [--json]`);
    process.exit(2);
  }

  const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
  const result = checkArchitecture(repoRoot);

  if (jsonMode) {
    console.log(JSON.stringify(result, null, 2));
    process.exit(result.ok ? 0 : 1);
  }

  if (!result.ok) {
    console.error(`✗ Architecture boundary check failed (${result.violations.length} violation(s)):\n`);
    for (const v of result.violations) {
      console.error(`  [${v.rule}] ${v.file}:${v.line}`);
      console.error(`    错误: ${v.message}`);
      console.error(`    原因: ${v.why}`);
      console.error(`    替代: ${v.fix}\n`);
    }
    process.exit(1);
  }

  console.log(`✓ Architecture boundary check passed (${result.checkedFiles} files verified)`);
}

const isMain =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  main();
}
