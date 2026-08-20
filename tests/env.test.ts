import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseDotEnv, loadDotEnv } from "../src/env.ts";

describe("parseDotEnv", () => {
  it("基本 KEY=VALUE、注释与空行", () => {
    expect(
      parseDotEnv(`
# 注释
MO_API_KEY=abc123

MO_MODEL=glm-4.7
`),
    ).toEqual({ MO_API_KEY: "abc123", MO_MODEL: "glm-4.7" });
  });

  it("值两端的成对引号被剥掉", () => {
    expect(parseDotEnv('A="x y"\nB=\'z\'\nC=plain')).toEqual({ A: "x y", B: "z", C: "plain" });
  });

  it("畸形行（无 =、空 key）被跳过而非报错", () => {
    expect(parseDotEnv("BROKEN_LINE\n=x\nOK=1")).toEqual({ OK: "1" });
  });
});

describe("loadDotEnv", () => {
  it("注入未设置的变量；不覆盖已有环境变量；文件缺失静默", () => {
    const dir = mkdtempSync(join(tmpdir(), "mo-env-"));
    try {
      writeFileSync(join(dir, ".env"), "MO_TEST_A=from_file\nMO_TEST_B=from_file\n", "utf8");
      process.env.MO_TEST_A = "from_env";
      delete process.env.MO_TEST_B;
      loadDotEnv(join(dir, ".env"));
      expect(process.env.MO_TEST_A).toBe("from_env"); // 已有 env 优先
      expect(process.env.MO_TEST_B).toBe("from_file");
      delete process.env.MO_TEST_B;
      loadDotEnv(join(dir, "no-such.env")); // 不存在不抛
    } finally {
      delete process.env.MO_TEST_A;
      delete process.env.MO_TEST_B;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
