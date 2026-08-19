import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    // bash 持久 shell 等集成测试偏慢，放宽单测超时
    testTimeout: 30_000,
  },
});
