import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: {
    include: ['tests/unit/**/*.test.{ts,tsx,mjs}', 'tests/integration/**/*.test.ts'],
    maxWorkers: 2,
    environment: 'node',
    setupFiles: ['tests/setup.ts'],
    coverage: {
      provider: 'v8',
      include: [
        'src/domain/**/*.ts',
        'src/lib/env/schema.ts',
        'src/lib/auth/cookies.ts',
        'src/server/auth/policy.ts',
        'src/server/commands/result.ts',
        'src/server/pluggy/**/*.ts',
        'src/server/imports/**/*.ts',
      ],
      reporter: ['text', 'json-summary', 'html'],
      thresholds: {
        lines: 90,
        branches: 85,
        functions: 90,
        statements: 90,
        'src/domain/money/**': { lines: 100, branches: 100, functions: 100, statements: 100 },
        'src/domain/dates/**': { lines: 100, branches: 100, functions: 100, statements: 100 },
      },
    },
  },
});
