import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    // Release scripts use Node's test runner and are executed explicitly in CI.
    exclude: [...configDefaults.exclude, 'scripts/*.test.mjs'],
    setupFiles: ['./tests/setup.ts'],
    // The database tests share one PostgreSQL. Run in parallel, two files regularly deadlock each other
    // (40P01) and fail unrelated tests on main, which stops the deploy. Serial files are the fix; the
    // plain unit run (no RUN_DB_TESTS) stays parallel.
    fileParallelism: process.env.RUN_DB_TESTS !== 'true',
    restoreMocks: true,
    clearMocks: true,
  },
});
