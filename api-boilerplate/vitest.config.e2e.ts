import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

// End-to-end and integration tests run against the compiled app in dist/ (build first)
// and a real database chosen with E2E_DB=postgres|mysql|mssql (default postgres).
// E2E_DIST=dist-name runs them against another build directory, so a build made for the
// tests does not replace the one a running dev server uses.
const dist = process.env.E2E_DIST;

export default defineConfig({
  resolve: { alias: dist ? [{ find: /^(\.\.\/)+dist\//, replacement: `${resolve(import.meta.dirname, dist).replaceAll('\\', '/')}/` }] : [] },
  test: {
    globals: true,
    root: './',
    include: ['test/**/*.e2e-spec.ts'],
    globalSetup: ['test/global-setup.ts'],
    setupFiles: ['test/setup-env.ts'],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
});
