import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// 本地独立部署：SPA 根路径为 /，开发服务器仅绑定 127.0.0.1，不暴露到局域网。
export default defineConfig({
  base: '/',
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
    strictPort: true,
  },
  build: {
    target: 'es2022',
    sourcemap: false,
  },
  test: {
    environment: 'node',
    include: ['src/tests/**/*.test.ts'],
    testTimeout: 30000,
  },
});
