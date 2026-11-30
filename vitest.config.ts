import { defineConfig } from "vitest/config";

/**
 * Unit tests are pure and deterministic: guardrail logic, Zod trust boundary,
 * worker gating, and the Alpaca adapter with a fully injected fake SDK.
 *
 * We deliberately run them in ONE fork with file parallelism disabled. Vitest
 * writes transformed SSR modules to a shared `<tmpDir>/ssr/<sha1>` cache; on
 * sandboxed Windows filesystems concurrent writes to the same cache file can
 * fail with EPERM and silently drop a whole test file from the run. Serial
 * execution removes that race and costs nothing at this suite's size.
 */
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
    pool: "forks",
    poolOptions: {
      forks: { singleFork: true },
    },
    fileParallelism: false,
  },
});
