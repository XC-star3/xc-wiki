import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  resolve: {
    dedupe: ['react', 'react-dom'],
    alias: {
      '@': resolve(__dirname, 'apps/blog/src'),
      react: resolve(__dirname, 'apps/blog/node_modules/react'),
      'react-dom': resolve(__dirname, 'apps/blog/node_modules/react-dom'),
      '@xc-wiki/toolbar-core': resolve(__dirname, 'packages/toolbar-core/src/index.ts'),
    },
  },
  test: {
    env: { NODE_ENV: 'test' },
    include: [
      'apps/blog/tests/**/*.test.{ts,tsx}',
      'packages/toolbar-core/tests/**/*.test.ts',
    ],
  },
});
