import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// `npm run refs:report`: the reference sizing report (scripts/refs-report.test.ts),
// kept out of `npm test`. Same `@/` alias as vitest.config.ts.
export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("../src", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["scripts/refs-report.test.ts"],
    testTimeout: 30_000,
    reporters: ["dot"],
  },
});
