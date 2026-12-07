import { defineConfig } from "vitest/config";

const excludedPaths = [
  "**/node_modules/**",
  "**/dist/**",
  "**/.venv/**",
  "**/__pycache__/**",
  "**/.pytest_cache/**",
  "**/pytest-cache-files-*/**",
  "**/local-intel-test-*/**"
];

export default defineConfig({
  test: {
    environment: "node",
    exclude: excludedPaths
  }
});
