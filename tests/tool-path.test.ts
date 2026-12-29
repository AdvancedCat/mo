import { describe, expect, it } from "vitest";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { displayToolPath, resolveToolPath } from "../src/tools/path.ts";

/** cwd 基准：所有解析/展示用例共用（平台差异交给 node:path） */
const CWD = join(tmpdir(), "mo-path-cwd");
/** cwd 之外的绝对目录基准 */
const OUTSIDE = join(tmpdir(), "mo-path-outside");

describe("resolveToolPath", () => {
  it("相对路径基于 cwd 解析", () => {
    expect(resolveToolPath(CWD, "src/core/a.ts")).toBe(join(CWD, "src/core/a.ts"));
    expect(resolveToolPath(CWD, ".")).toBe(CWD);
    expect(resolveToolPath(CWD, "..")).toBe(join(CWD, ".."));
  });

  it("绝对路径按原样规范化（不被拼到 cwd 下）", () => {
    const abs = join(OUTSIDE, "pkg", "a.ts");
    expect(resolveToolPath(CWD, abs)).toBe(abs);
    // 带 . / .. 的绝对路径被规范化，但仍锚在根上
    expect(resolveToolPath(CWD, `${OUTSIDE}/pkg/../pkg/./a.ts`)).toBe(abs);
  });

  it("cwd 本身是相对路径时先规范化再解析", () => {
    const relCwd = join("relative-dir", "workspace");
    const resolved = resolveToolPath(relCwd, "src/a.ts");
    expect(isAbsolute(resolved)).toBe(true);
    expect(resolved).toBe(resolve(relCwd, "src/a.ts"));
    expect(displayToolPath(relCwd, resolved)).toBe("src/a.ts");
  });
});

describe("displayToolPath", () => {
  it("cwd 内输出 cwd 相对路径（统一 `/` 分隔），无 `./` 前缀", () => {
    expect(displayToolPath(CWD, join(CWD, "src/core/a.ts"))).toBe("src/core/a.ts");
    expect(displayToolPath(CWD, CWD)).toBe(".");
  });

  it("cwd 外输出规范化后的绝对路径（上级目录也不例外）", () => {
    const outside = join(OUTSIDE, "pkg", "a.ts");
    expect(displayToolPath(CWD, outside)).toBe(outside);
    expect(displayToolPath(CWD, `${OUTSIDE}/pkg/../pkg/./a.ts`)).toBe(outside);
    expect(displayToolPath(CWD, join(CWD, "..", "sibling", "a.ts"))).toBe(join(tmpdir(), "sibling", "a.ts"));
  });

  it("形似 `..` 前缀的真实文件名不被误判为越界", () => {
    const weird = join(CWD, "..weird", "a.ts");
    expect(displayToolPath(CWD, weird)).toBe("..weird/a.ts");
  });

  it("与 resolveToolPath 往返一致", () => {
    for (const raw of ["src/a.ts", "docs/plan/roadmap.md"]) {
      expect(displayToolPath(CWD, resolveToolPath(CWD, raw))).toBe(raw);
    }
  });
});
