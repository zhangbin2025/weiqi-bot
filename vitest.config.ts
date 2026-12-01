import { defineConfig } from 'vitest/config';
import { resolve } from 'path';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    projects: [
      {
        test: {
          name: 'node',
          environment: 'node',
          include: ['**/__tests__/**/*.test.ts', '**/__tests__/**/*.test.tsx', '**/*.test.ts', '**/*.test.tsx'],
          exclude: [
            '**/components/**/*.test.tsx',
            '**/pages/**/*.test.ts',
            '**/presentation/adapters/web/**/*.test.ts',
          ],
        },
      },
      {
        test: {
          name: 'dom',
          environment: 'jsdom',
          include: [
            '**/components/**/*.test.tsx',
            '**/pages/**/*.test.ts',
            '**/presentation/adapters/web/**/*.test.ts',
          ],
        },
      },
    ],
    setupFiles: ['./vitest.setup.ts'],
    exclude: ['**/node_modules/**', 'dist', 'app/**'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      exclude: [
        'node_modules',
        '**/__tests__/**',
        '**/*.test.ts',
        '**/index.ts',
      ],
    },
    typecheck: {
      enabled: true,
    },
  },
  resolve: {
    alias: {
      '@': resolve(import.meta.dirname, '.'),
      '@infrastructure': resolve(import.meta.dirname, 'infrastructure'),
      '@ui': resolve(import.meta.dirname, 'clients/web/shared/ui'),
      '@services': resolve(import.meta.dirname, 'services'),
      '@application': resolve(import.meta.dirname, 'application'),
      '@domain': resolve(import.meta.dirname, 'domain'),
      '@presentation': resolve(import.meta.dirname, 'presentation'),
      // Mock @weiqi/worker for tests
      '@weiqi/worker': resolve(import.meta.dirname, '__mocks__/@weiqi/worker.ts'),
    },
  },
});