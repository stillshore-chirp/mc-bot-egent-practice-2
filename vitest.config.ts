import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    reporters: ["default", "./scripts/decision-report.ts"],
    include: ["tests/**/*.test.ts"],
    testTimeout: 10_000,
  },
});
