import { defineConfig } from "vitest/config";

// Tests are plain Node — the scoring library and the data/geometry coverage
// checks have no DOM dependency, so no jsdom environment is needed. `json` files
// are imported directly (the country data set, the world geometry), which Vite
// resolves natively.
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
  },
});
