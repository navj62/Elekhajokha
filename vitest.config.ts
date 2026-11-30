import { defineConfig } from "vitest/config";
import path from "path";

// Minimal Vitest setup for pure-function unit tests (no React/DOM needed).
// The `@` alias mirrors tsconfig's `@/*` -> repo root so tests can import
// `@/lib/...` exactly like the app does.
export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "."),
      // `import "server-only"` throws outside a React Server build. Tests run
      // server modules in plain Node, so they get the package's no-op build.
      "server-only": path.resolve(__dirname, "node_modules/server-only/empty.js"),
    },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
  },
});
