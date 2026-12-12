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
      '@xc-wiki/xc-core': resolve(__dirname, 'packages/xc-core/src/index.ts'),
      '@xc-wiki/xc-workbench': resolve(__dirname, 'packages/xc-workbench/src/index.tsx'),
      '@xc-wiki/toolbar-core': resolve(__dirname, 'packages/toolbar-core/src/index.ts'),
    },
  },
  test: {
    env: { NODE_ENV: 'test' },
    include: [
      'apps/blog/tests/**/*.test.{ts,tsx}',
      'packages/toolbar-core/tests/**/*.test.ts',
      'packages/xc-core/tests/**/*.test.ts',
      'packages/xc-workbench/tests/**/*.test.{ts,tsx}',
    ],
  },
});
