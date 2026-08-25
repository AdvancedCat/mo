import { describe, expect, it } from "vitest";
import { truncateMiddle } from "../src/tools/truncate.ts";

describe("truncateMiddle", () => {
  it("不超过上限原样返回", () => {
    expect(truncateMiddle("short", 100, "output", "hint")).toBe("short");
    expect(truncateMiddle("x".repeat(100), 100, "output", "hint")).toBe("x".repeat(100));
  });

  it("超限保留头尾各半并标注 omitted 中段", () => {
    const text = "a".repeat(4_000) + "b".repeat(2_000) + "c".repeat(4_000); // 10k：头 4k a、中 2k b、尾 4k c
    const out = truncateMiddle(text, 10_000 - 4_000, "output", "narrow it");
    // 上限 6k → 头 3k 尾 3k：头部全 a，尾部全 c，中段 4k（含全部 b）被省略
    expect(out).toContain("[output truncated: showing the FIRST 3000 and the LAST 3000 of 10000 characters. narrow it]");
    expect(out).toContain("…[4000 characters omitted]…");
    const parts = out.split("…[4000 characters omitted]…");
    expect(parts[0]?.includes("a".repeat(3_000))).toBe(true);
    expect(parts[1]?.includes("c".repeat(3_000))).toBe(true);
    expect(out).not.toContain("b");
  });

  it("奇数上限向下取半，总输出不超过 maxChars + 文案开销", () => {
    const text = "y".repeat(1_000);
    const out = truncateMiddle(text, 101, "result", "hint");
    expect(out).toContain("showing the FIRST 50 and the LAST 50 of 1000 characters");
    expect(out).toContain("…[899 characters omitted]…");
  });
});
