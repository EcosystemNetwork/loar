import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    globals: true,
  },
  resolve: {
    alias: {
      '@loar/mcp-server': path.resolve(__dirname, '../mcp/src/index.ts'),
    },
  },
});
