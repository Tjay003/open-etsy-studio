import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      {
        find: "@open-etsy-studio/core/browser",
        replacement: path.join(rootDir, "packages/core/src/browser.ts"),
      },
      {
        find: "@open-etsy-studio/core/export",
        replacement: path.join(rootDir, "packages/core/src/export.ts"),
      },
      {
        find: "@open-etsy-studio/core",
        replacement: path.join(rootDir, "packages/core/src/index.ts"),
      },
      {
        find: "@open-etsy-studio/server",
        replacement: path.join(rootDir, "packages/server/src/index.ts"),
      },
      {
        find: "@open-etsy-studio/mcp",
        replacement: path.join(rootDir, "packages/mcp/src/index.ts"),
      },
    ],
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
