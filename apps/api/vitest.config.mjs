import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    exclude: [
      "**/node_modules/**",
      "**/dist/**",
      "**/.venv/**",
      "**/__pycache__/**",
      "**/.pytest_cache/**",
      "**/pytest-cache-files-*/**",
      "**/local-intel-test-*/**"
    ],
    pool: "threads",
    poolOptions: {
      threads: {
        singleThread: true
      }
    },
    fileParallelism: false
  }
});
