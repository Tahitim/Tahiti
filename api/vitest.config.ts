import { defineConfig } from "vitest/config";

// Every suite shares the one development database, so files must not overlap in time.
export default defineConfig({
  test: {
    fileParallelism: false,
  },
});
