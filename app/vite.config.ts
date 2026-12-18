/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The app is served from draggle.app/next/ and talks to the PHP API at the
// site root. In development, PHP runs on 127.0.0.1:8099 (php -S) and Vite
// proxies the API and backgrounds to it.
const php = 'http://127.0.0.1:8099';

export default defineConfig({
  base: '/next/',
  plugins: [react()],
  server: {
    proxy: {
      '/sync.php': php,
      '/auth.php': php,
      '/board.php': php,
      '/backgrounds.php': php,
      '/Backgrounds': php,
    },
  },
  build: { outDir: 'dist', sourcemap: false },
  test: { environment: 'jsdom', include: ['src/**/*.test.ts'] },
});
